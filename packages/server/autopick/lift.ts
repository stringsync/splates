import { SystemWallClock } from "core/time";
import type {
	ConversationHost,
	Conversations,
	Lift,
	Setting,
} from "../conversations";
import {
	type AgentPick,
	effortSettings,
	modelOption,
	thinkingOf,
} from "../models";
import type { Project } from "../server/shared";
import { type Classification, classify } from "./classify";
import {
	type AutopickDecision,
	type DecideContext,
	decide,
	decideDeeper,
	headline,
} from "./decide";
import { askedBack, wordsSoFar, wordsToJudge } from "./follow-up";
import type { Attribution } from "./jev";
import { type JudgeFor, projectJudge } from "./judge";
import { autopicked } from "./judged";
import { classificationKey } from "./key";
import { higher, pickOf } from "./rank";
import { contextOf, journalPick, setOf } from "./start";

const wallClock = new SystemWallClock();

/**
 * Builds the hook that, on each message the person sends to a conversation
 * Autopick started, has the judge read what they have said and moves the
 * conversation to a stronger model or higher thinking level on the same
 * agent when the rules give one, logged with an Undo. Leaves alone a model
 * or effort the person set since the last turn ended, for this turn, the
 * judge still running or not. An answer to the agent's first reply that
 * ended on a bare question moves it to the rules' pick one depth deeper.
 */
export function lifting(
	project: Project,
	conversations: Conversations,
	{
		slug = async () => null,
		judge = (who) => projectJudge(project, slug, who),
		now = () => new Date(wallClock.now()),
	}: {
		/** The judge to ask; the one the project's creds give by default. */
		judge?: JudgeFor;
		/** The project's slug, to name it in the spend ledger; none when not given. */
		slug?: () => Promise<string | null>;
		now?: () => Date;
	} = {},
): Lift {
	return async (conversation, said) => {
		const { state } = conversation;
		const on = state.autoPick;
		if (
			on === null ||
			on.overridden ||
			on.agent !== state.agent ||
			conversation.personChose
		) {
			return;
		}
		if (on.rejudge) {
			await rejudging(conversation, {
				project,
				conversations,
				judge,
				now: now(),
			});
			return;
		}
		const words = wordsToJudge(state.messages);
		const asked = askedBack(state.messages, said);
		if (words === null && !asked) {
			return;
		}
		// Its agent runs on: only the model and effort can move.
		const context = {
			...(await contextOf(project, conversations, now())),
			runnable: [state.agent],
		};
		const judged = await rejudged(words, context, judge, {
			task: state.task,
			conversation: state.id,
		});
		const decision =
			judged !== null && higher(context.agents, on, judged.decision.pick)
				? judged.decision
				: asked
					? decideDeeper(context, on, ASKED_BACK)
					: null;
		const agent = context.agents.find((each) => each.id === on.agent);
		if (
			decision === null ||
			agent === undefined ||
			!higher(context.agents, on, decision.pick) ||
			conversation.personChose
		) {
			return;
		}
		// A model the person chose stands: only the effort moves.
		const settings = settingsFor(
			state.settings,
			on.keepModel ? { ...decision.pick, model: undefined } : decision.pick,
		);
		if (Object.keys(settings).length === 0) {
			return;
		}
		const undo = Object.fromEntries(
			Object.keys(settings).flatMap((id) => {
				const current = state.settings.find((each) => each.id === id)?.current;
				return current === undefined ? [] : [[id, current]];
			}),
		);
		await conversation.lift(
			settings,
			setOf(decision),
			decision === judged?.decision ? "judged" : "asked-back",
		);
		await journalPick(
			project.journal.in(state.id),
			state.task,
			autopicked(
				{
					decision,
					classification:
						decision === judged?.decision ? judged.classification : null,
					judged: true,
				},
				judged?.key ?? "",
				now(),
			),
			{ from: headline(pickOf(on), agent), undo },
		).catch((error: unknown) => project.log.error(String(error)));
	};
}

/**
 * Autopick's first look at a conversation the person switched it on for:
 * the judge reads all they have said, and the conversation moves to the
 * rules' pick for it on the agent it runs, up or down, logged with an Undo,
 * or, already there, stays with a line that says so. A judge that says
 * nothing leaves it to look again at the next message.
 */
async function rejudging(
	conversation: ConversationHost,
	{
		project,
		conversations,
		judge,
		now,
	}: {
		project: Project;
		conversations: Conversations;
		judge: JudgeFor;
		now: Date;
	},
): Promise<void> {
	const { state } = conversation;
	const words = wordsSoFar(state.messages);
	const context = await contextOf(project, conversations, now);
	const judged = await rejudged(
		words,
		// Its agent runs on: only the model and effort can move.
		{ ...context, runnable: [state.agent] },
		judge,
		{ task: state.task, conversation: state.id },
	);
	if (
		judged === null ||
		judged.decision.pick.agent !== state.agent ||
		conversation.personChose
	) {
		return;
	}
	const { decision } = judged;
	const settings = settingsFor(
		state.settings,
		// A model the person chose when starting stands: only the effort moves.
		conversation.state.autoPick?.keepModel
			? { ...decision.pick, model: undefined }
			: decision.pick,
	);
	const undo = Object.fromEntries(
		Object.keys(settings).flatMap((id) => {
			const current = state.settings.find((each) => each.id === id)?.current;
			return current === undefined ? [] : [[id, current]];
		}),
	);
	const from = heldOn(state.settings);
	await conversation.lift(settings, setOf(decision), "switched");
	await journalPick(
		project.journal.in(state.id),
		state.task,
		autopicked(
			{ decision, classification: judged.classification, judged: true },
			judged.key,
			now,
		),
		Object.keys(settings).length === 0
			? undefined
			: { from, undo, switched: true },
	).catch((error: unknown) => project.log.error(String(error)));
}

/** The model and thinking level `settings` are on, in words: `Opus 5.5, high effort`. */
function heldOn(settings: Setting[]): string {
	const named = (setting: Setting | undefined): string | null =>
		setting?.options.find((each) => each.value === setting.current)?.name ??
		setting?.current ??
		null;
	const model = named(
		settings.find((each) => each.category === "model" || each.id === "model"),
	);
	const effort = named(
		settings.find((each) => each.category === "thought_level"),
	);
	const said = model ?? "its default model";
	return effort === null ? said : `${said}, ${effort.toLowerCase()} effort`;
}

/** Why a first answer ending on a bare question moves the conversation up. */
const ASKED_BACK = "its first answer asked back";

/**
 * What the rules give for `words`, as the judge reads them, with the key
 * they are kept under; null for no words, or a judge that said nothing.
 */
async function rejudged(
	words: { subject: string; detail: string } | null,
	context: DecideContext,
	judge: JudgeFor,
	who: Partial<Attribution>,
): Promise<{
	decision: AutopickDecision;
	classification: Classification;
	key: string;
} | null> {
	if (words === null) {
		return null;
	}
	const classified = await classify({ ...words, judge: await judge(who) });
	if (!classified.ok) {
		return null;
	}
	return {
		decision: decide({
			...context,
			classification: classified.classification,
		}),
		classification: classified.classification,
		key: classificationKey(words.subject, words.detail, []),
	};
}

/**
 * The settings, by id, that put a session offering `settings` on `pick`:
 * those it is not on already, and offers.
 */
function settingsFor(
	settings: Setting[],
	pick: AgentPick,
): Record<string, string> {
	const model =
		pick.model === undefined ? null : modelOption(settings, pick.model);
	const effort = effortSettings(pick.effort, settings);
	const levels = thinkingOf(settings).map((each) => each.value);
	const wanted: Record<string, string> = {
		...(model === null ? {} : { [model.setting]: model.value }),
		...Object.fromEntries(
			Object.entries(effort).filter(([, value]) => levels.includes(value)),
		),
	};
	return Object.fromEntries(
		Object.entries(wanted).filter(
			([id, value]) =>
				settings.find((each) => each.id === id)?.current !== value,
		),
	);
}
