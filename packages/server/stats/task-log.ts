import type * as acp from "@agentclientprotocol/sdk";
import { agentTurn, fold, tally } from "../agents";
import type { AutopickSet, Entry, LiftReason, Pairing } from "../conversations";
import {
	afterDecision,
	blank,
	type ConversationState,
	type Message,
	planDecision,
	runOn,
	type Usage,
} from "../conversations";
import { modelValue } from "../models";
import {
	type Answer,
	APPROVE,
	answerIn,
	besides,
	CARD_CHECK,
	type Decision,
	isEmpty,
	isUpdate,
	MERGE,
	overruleMatches,
	PLAN_FILE,
	type Question,
	stretches,
} from "../plans";
import { type Catalog, catalogKey, priced, type TurnTokens } from "../prices";
import type { Log } from "../storage";

/**
 * What the conversation logged in `log` did for a task from `since` to
 * `until`, since a conversation can outlive the task or come to it already
 * under way; null when there is no such log. Turns of an agent that says no
 * API cost of its own are priced from `opts.catalog`.
 */
export async function taskLog(
	log: Log<Entry>,
	since: string,
	until: string,
	opts: TaskLogOptions = {},
): Promise<TaskLog | null> {
	const entries = await log.replay();
	const start = entries[0];
	if (start?.kind !== "start") {
		return null;
	}
	const state = blank(start.id, start.agent, start.task, start.createdAt);
	// The usage the conversation had run up as the task began. Usage lines
	// say no time, so each falls on the last time a line said.
	let before: Usage | null = null;
	// The task's turns, each with the model it ran on, for pricing.
	const turns: { model: string | null; tokens: TurnTokens }[] = [];
	let requested: string | null = null;
	const overrides: TaskLog["overrides"] = [];
	const lifts: TaskLog["lifts"] = [];
	let picked: AutopickSet | null = null;
	for (const entry of entries) {
		const at = "at" in entry && typeof entry.at === "string" ? entry.at : null;
		if (at !== null && at > until) {
			break;
		}
		if (before === null && at !== null && at >= since) {
			before = structuredClone(state.usage);
		}
		if (entry.kind === "update") {
			fold(state, entry.update, at);
		} else if (entry.kind === "usage") {
			tally(state, entry.usage);
			// OpenCode's turns are priced as observed, each once, below.
			if (before !== null && state.agent !== "opencode") {
				turns.push({
					model: turnModel(state, requested),
					tokens: turnTokens(entry.usage, state),
				});
			}
		} else if (entry.kind === "settings") {
			state.settings = entry.settings;
		} else if (entry.kind === "override") {
			if (entry.at >= since) {
				overrides.push({
					aspect: entry.aspect,
					value: entry.value,
					at: entry.at,
					...(entry.from === undefined ? {} : { from: entry.from }),
					...(entry.result === undefined ? {} : { result: entry.result }),
				});
			}
		} else if (entry.kind === "auto-pick") {
			if (entry.lifted === true && entry.at >= since) {
				lifts.push({
					from: picked,
					to: entry.pick,
					...(entry.why === undefined ? {} : { why: entry.why }),
					at: entry.at,
				});
			}
			picked = entry.pick;
		} else if (entry.kind === "model-request") {
			requested = entry.model;
		} else if (entry.kind === "observed-turn") {
			state.usage.opencode?.turns.push(entry.turn);
		} else if (entry.kind === "agent") {
			// Auto's pick moves a conversation off the agent it started on.
			runOn(state, entry.agent);
		} else if (entry.kind === "stopped") {
			agentTurn(state, entry.at).stopped = entry.at;
		} else if (entry.kind === "interrupted") {
			agentTurn(state, entry.at).interrupted = entry.at;
		} else if (entry.kind === "prompt") {
			state.messages.push({
				role: "user",
				parts: entry.text === "" ? [] : [{ type: "text", text: entry.text }],
				plan: null,
				at,
				until: at,
				...(entry.queued ? { queued: true } : {}),
				...(entry.told === undefined ? {} : { told: entry.told }),
			});
		} else if (entry.kind === "sent") {
			let left = entry.count ?? Number.POSITIVE_INFINITY;
			for (const message of state.messages) {
				if (left <= 0) {
					break;
				}
				if (message.role === "user" && message.queued) {
					delete message.queued;
					if (at !== null) {
						message.at = at;
						message.until = at;
					}
					left -= 1;
				}
			}
		} else if (entry.kind === "unqueue") {
			let seen = 0;
			const idx = state.messages.findIndex((message) => {
				if (message.role !== "user" || !message.queued) {
					return false;
				}
				return seen++ === entry.index;
			});
			if (idx !== -1) {
				state.messages.splice(idx, 1);
			}
		}
	}
	turns.push(...observedTurns(state, since, until));
	const result = summed(state, before ?? state.usage, since, until, {
		turns,
		catalog:
			LISTED.includes(state.agent) && opts.catalog !== undefined
				? await opts.catalog()
				: null,
	});
	result.overrides = overrides;
	result.lifts = lifts;
	return result;
}

interface TaskLogOptions {
	/**
	 * The API list prices to price an agent's turns at when it says no cost
	 * of its own, asked for only then; none prices nothing.
	 */
	catalog?: () => Promise<Catalog | null>;
}

/** What a task's turns used, apart from the rest of its conversation's. */
export interface TaskUsage {
	/** Tokens read, those from cache among them. */
	input: number;
	cached: number;
	output: number;
	/**
	 * What it cost at the API's list price: as Claude says, or for Antigravity,
	 * Codex, Kimi and OpenCode, which say none or their plan's, its tokens at the model's
	 * public price. Null when neither is known.
	 */
	cost: {
		amount: number;
		currency: string;
		/** True when splates priced its tokens, rather than the agent saying. */
		listPrice?: boolean;
	} | null;
}

/** What a task's stretch of its conversation shows of how the work went. */
export interface TaskLog {
	/** What the task's turns used, when its agent reported any. */
	usage: TaskUsage | undefined;
	/** Each agent turn's span, start to last move, summed. */
	workedMs: number;
	/** The agent turns that ran in it, the one it ended in among them. */
	turns: number;
	/** When the person stopped the agent's turn, each time. */
	stopped: string[];
	/** When a lost connection cut the agent's turn short, each time. */
	interrupted: string[];
	/** How many times each command failed. */
	failedCommands: Record<string, number>;
	/** Lines the agent's edits took out and put in, its plan's aside. */
	editedLines: number;
	/** Turns that ended asking the person questions. */
	questionRounds: number;
	/** Turns that ended asking the person to review the work. */
	reviewRounds: number;
	/** Questions asked in conversation cards during this task. */
	questionsAsked: number;
	/** Questions skipped via non-blocking Decided cards during this task. */
	decisionsSkipped: number;
	/** Of `decisionsSkipped`, those overruled by a subsequent `Overrule:` reply. */
	decisionsOverruled: number;
	/** Of those, questions offering a `(chosen)` pick that received an answer. */
	picksAsked: number;
	/** Of `picksAsked`, those answered with another choice or custom text. */
	picksOverturned: number;
	/** Of `picksAsked`, those answered with the `(chosen)` pick plus extra words. */
	picksAmended: number;
	/** Each question asked in conversation cards during this task, in order. */
	decisions: Decision[];
	/**
	 * Whether the task's first Plan card was approved cleanly without changes,
	 * notes, or overturned/amended picks; absent when no Plan card was answered.
	 */
	planApprovedFirstTry?: boolean;
	/**
	 * Whether the task's first Ready to merge card was approved cleanly without
	 * requested changes; absent when no Ready to merge card was answered.
	 */
	reviewApprovedFirstTry?: boolean;
	/**
	 * How long those turns waited on the person, each until the next thing
	 * they said, or the task's end.
	 */
	waitedMs: number;
	/** What the person set the model or effort to after Autopick, in order. */
	overrides: {
		aspect: "model" | "effort";
		value: string;
		at: string;
		from?: Pairing;
		result?: Pairing;
	}[];
	/**
	 * Each time Autopick moved the conversation after it started, with the
	 * pick it was on before (null when the log kept none) and why; `why` is
	 * absent on lifts logged before it was kept.
	 */
	lifts: {
		from: AutopickSet | null;
		to: AutopickSet;
		why?: LiftReason;
		at: string;
	}[];
}

/** Agents that say no API cost of their own, so splates prices their tokens. */
const LISTED = ["antigravity", "codex", "kimi", "opencode"];

/**
 * OpenCode's turns from `since` to `until` that said their tokens, as it
 * observed them: once each, however many times its usage was logged, and
 * its parent session's alone.
 */
function observedTurns(
	state: ConversationState,
	since: string,
	until: string,
): Pricing["turns"] {
	return (state.usage.opencode?.turns ?? []).flatMap((turn) =>
		turn.tokens === null || turn.at < since || turn.at > until
			? []
			: [
					{
						model: turn.confirmed ?? turn.requested,
						tokens: {
							input: turn.tokens.input ?? 0,
							cachedRead: turn.tokens.cachedRead ?? 0,
							cachedWrite: turn.tokens.cachedWrite ?? 0,
							output: turn.tokens.output ?? 0,
							context: null,
						},
					},
				],
	);
}

/** The model Codex's or Kimi's turn ran on: the one its settings show, else the one asked for. */
function turnModel(
	state: ConversationState,
	requested: string | null,
): string | null {
	return modelValue(state.settings) ?? requested;
}

function turnTokens(usage: acp.Usage, state: ConversationState): TurnTokens {
	return {
		input: usage.inputTokens,
		cachedRead: usage.cachedReadTokens ?? 0,
		cachedWrite: usage.cachedWriteTokens ?? 0,
		output: usage.outputTokens,
		context: state.usage.context?.used ?? null,
	};
}

/**
 * What the task's turns used: as the agent tallied them, or for one that
 * says no API cost, as its turns priced at `catalog` add up to, null when a
 * turn's model has no price there.
 */
function used(
	state: ConversationState,
	before: Usage,
	{ turns, catalog }: Pricing,
): TaskUsage | undefined {
	const after = state.usage;
	const keys = turns.map((turn) => catalogKey(state.agent, turn.model));
	const listed = LISTED.includes(state.agent)
		? keys.map((key) => (key === null ? undefined : catalog?.[key]))
		: null;
	if (listed === null) {
		return {
			input: after.input - before.input,
			cached: after.cached - before.cached,
			output: after.output - before.output,
			cost:
				after.cost === null
					? null
					: {
							amount: after.cost.amount - (before.cost?.amount ?? 0),
							currency: after.cost.currency,
						},
		};
	}
	let amount = 0;
	for (const [at, turn] of turns.entries()) {
		const price = listed[at];
		amount =
			price === undefined ? Number.NaN : amount + priced(price, turn.tokens);
	}
	const sum = (pick: (tokens: TurnTokens) => number) =>
		turns.reduce((total, turn) => total + pick(turn.tokens), 0);
	return {
		input: sum((each) => each.input + each.cachedRead + each.cachedWrite),
		cached: sum((each) => each.cachedRead),
		output: sum((each) => each.output),
		cost: Number.isNaN(amount)
			? null
			: { amount, currency: "USD", listPrice: true },
	};
}

interface Pricing {
	turns: { model: string | null; tokens: TurnTokens }[];
	catalog: Catalog | null;
}

function summed(
	state: ConversationState,
	before: Usage,
	since: string,
	until: string,
	pricing: Pricing,
): TaskLog {
	const result: TaskLog = {
		usage: used(state, before, pricing),
		workedMs: 0,
		turns: 0,
		stopped: [],
		interrupted: [],
		failedCommands: {},
		editedLines: 0,
		questionRounds: 0,
		reviewRounds: 0,
		questionsAsked: 0,
		decisionsSkipped: 0,
		decisionsOverruled: 0,
		picksAsked: 0,
		picksOverturned: 0,
		picksAmended: 0,
		decisions: [],
		waitedMs: 0,
		overrides: [],
		lifts: [],
	};
	for (const [at, message] of state.messages.entries()) {
		if (message.stopped !== undefined && message.stopped >= since) {
			result.stopped.push(message.stopped);
		}
		if (message.interrupted !== undefined && message.interrupted >= since) {
			result.interrupted.push(message.interrupted);
		}
		if (message.role !== "agent" || message.at === null) {
			continue;
		}
		if (message.until !== null && message.until > since) {
			result.turns += 1;
			result.workedMs += Math.max(
				0,
				Date.parse(message.until) -
					Date.parse(message.at < since ? since : message.at),
			);
			asked(result, message, state.messages.slice(at + 1), until);
		}
		for (const part of message.parts) {
			if (part.type !== "tool" || part.at === null || part.at < since) {
				continue;
			}
			if (part.status === "failed" && part.command !== null) {
				result.failedCommands[part.command] =
					(result.failedCommands[part.command] ?? 0) + 1;
			}
			for (const edit of part.edits) {
				if (![PLAN_FILE].some((name) => edit.path.endsWith(`/${name}`))) {
					result.editedLines += changedLines(edit.old, edit.new);
				}
			}
		}
	}
	return result;
}

/**
 * Counts `turn` into `result`'s rounds when it ended asking the person
 * something, with how long it waited on them: until the first of `after`
 * they said, or `until`.
 */
function asked(
	result: TaskLog,
	turn: Message,
	after: Message[],
	until: string,
): void {
	const text = turn.parts
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
	const found = stretches(text);
	const decidedCards = found.flatMap((stretch) =>
		stretch.type === "decided" ? [stretch.decided] : [],
	);
	const questions = found.flatMap((stretch) =>
		stretch.type === "questions" ? stretch.questions : [],
	);
	const hasPlan = found.some((stretch) => stretch.type === "plan");
	const hasReview = found.some((stretch) => stretch.type === "review");
	if (
		decidedCards.length === 0 &&
		questions.length === 0 &&
		!hasPlan &&
		!hasReview
	) {
		return;
	}
	const nextUser = after.find((each) => each.role === "user" && !each.queued);
	// A bounced turn's cards are re-posted by the next turn, so skip counting it.
	if (nextUser !== undefined && userText(nextUser).startsWith(CARD_CHECK)) {
		return;
	}
	if (decidedCards.length > 0) {
		const laterUserTexts = after
			.filter(
				(each) =>
					each.role === "user" && !each.queued && each.told === undefined,
			)
			.map(userText)
			.filter((said) => said !== "" && !isUpdate(said));
		for (const card of decidedCards) {
			const count = Math.max(1, card.questions.length);
			result.decisionsSkipped += count;
			if (laterUserTexts.some((said) => overruleMatches(card, said))) {
				result.decisionsOverruled += count;
			}
		}
	}
	if (questions.length === 0 && !hasPlan && !hasReview) {
		return;
	}
	const replies = personRepliesBeforeNextTurn(after);
	const replyText = replies.map(userText).join("\n\n").trim();

	if (questions.length > 0) {
		result.questionRounds += 1;
	} else if (hasReview) {
		result.reviewRounds += 1;
	}
	if (questions.length > 0 || hasReview) {
		const answered =
			after.find(
				(each) => each.role === "user" && !each.queued && each.at !== null,
			)?.at ?? until;
		result.waitedMs += Math.max(
			0,
			Date.parse(answered) - Date.parse(turn.until ?? until),
		);
	}

	const turnDecisions: Decision[] = [];
	for (const item of questions) {
		const answer =
			replyText === "" ? null : answerFor(replyText, item, questions.length);
		const ended = classifyPick(item, answer);
		turnDecisions.push({
			number: item.number,
			text: item.text,
			size: item.size,
			ended,
		});
		result.questionsAsked += 1;
		if (ended !== null) {
			result.picksAsked += 1;
			if (ended === "overturned") {
				result.picksOverturned += 1;
			} else if (ended === "amended") {
				result.picksAmended += 1;
			}
		}
	}
	result.decisions.push(...turnDecisions);

	if (
		hasPlan &&
		result.planApprovedFirstTry === undefined &&
		replyText !== ""
	) {
		result.planApprovedFirstTry = isCleanPlanApproval(
			replyText,
			questions,
			turnDecisions,
		);
	}
	if (
		hasReview &&
		result.reviewApprovedFirstTry === undefined &&
		replyText !== ""
	) {
		result.reviewApprovedFirstTry = isCleanReviewApproval(replyText);
	}
}

/** Person-authored user messages before the next agent turn (skipping queued, told, and system updates). */
function personRepliesBeforeNextTurn(after: Message[]): Message[] {
	const replies: Message[] = [];
	for (const message of after) {
		if (message.role === "agent") {
			break;
		}
		if (message.queued || message.told !== undefined) {
			continue;
		}
		const text = userText(message);
		if (text === "" || isUpdate(text) || text.startsWith(CARD_CHECK)) {
			continue;
		}
		replies.push(message);
	}
	return replies;
}

function userText(message: Message): string {
	return message.parts
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("\n")
		.replace(/\r\n/g, "\n")
		.trim();
}

/**
 * Extracts the user's answer to `asked` from `replyText`, handling quote-and-reply,
 * numbered hand-typed replies, and bare single-question replies (such as `a` or `(a)`).
 */
function answerFor(
	replyText: string,
	asked: Question,
	cardCount: number,
): Answer | null {
	const parsed = answerIn(replyText, asked);
	if (parsed !== null) {
		return parsed;
	}
	if (cardCount !== 1) {
		return null;
	}
	const body = (afterDecision(replyText) ?? replyText).trim();
	if (
		body === "" ||
		body.startsWith("> **") ||
		body.startsWith("[SPLATES ") ||
		planDecision(replyText) !== null
	) {
		return null;
	}
	if (asked.choices.length > 0) {
		const match = /^(?:- )?(?:\(([a-z])\)|([a-z])(?=[.,:\s]|$))(.*)$/is.exec(
			body,
		);
		const key = (match?.[1] ?? match?.[2])?.toLowerCase();
		if (
			key !== undefined &&
			asked.choices.some((choice) => choice.key === key)
		) {
			const words = (match?.[3] ?? "").replace(/^[:,.\s]+/, "").trim();
			return { picks: [key], words };
		}
	}
	return { picks: [], words: body };
}

/**
 * Classifies how the user met the agent's `(chosen)` pick on `asked`:
 * exact match (`kept`), match with extra note (`amended`), different choice
 * or custom text (`overturned`), or `null` when no `(chosen)` pick applied.
 */
function classifyPick(
	asked: Question,
	answer: Answer | null,
): Decision["ended"] {
	const chosen = asked.choices.find((choice) => choice.chosen);
	if (
		chosen === undefined ||
		asked.pick !== "one" ||
		answer === null ||
		isEmpty(answer)
	) {
		return null;
	}
	if (answer.picks.length === 0) {
		return "overturned";
	}
	if (
		answer.picks.length > 1 ||
		answer.picks[0]?.toLowerCase() !== chosen.key
	) {
		return "overturned";
	}
	return answer.words.trim() === "" ? "kept" : "amended";
}

const BARE_PLAN_APPROVAL =
	/^(?:approve|approved|lgtm|looks good|yes|go ahead|ship it)[.!]?$/i;
const BARE_REVIEW_APPROVAL =
	/^(?:merge|lgtm|looks good|approve|approved|yes|ship it)[.!]?$/i;

/**
 * True when the user approved a Plan card on the first try without requesting
 * changes, adding extra freeform notes, or overturning/amending any pick.
 */
function isCleanPlanApproval(
	replyText: string,
	questions: Question[],
	turnDecisions: Decision[],
): boolean {
	if (
		turnDecisions.some(
			(each) => each.ended === "overturned" || each.ended === "amended",
		)
	) {
		return false;
	}
	const decision = planDecision(replyText);
	if (decision !== null) {
		if (decision.action === "revise") {
			return false;
		}
		const rest = afterDecision(replyText) ?? "";
		return besides(rest, questions) === "";
	}
	if (replyText === APPROVE) {
		return true;
	}
	return BARE_PLAN_APPROVAL.test(replyText);
}

/**
 * True when the user approved a Ready to merge card cleanly without requesting
 * changes or adding extra conditions.
 */
function isCleanReviewApproval(replyText: string): boolean {
	return replyText === MERGE || BARE_REVIEW_APPROVAL.test(replyText);
}

/**
 * Counts lines removed and added between `oldText` and `newText`, ignoring
 * unchanged surrounding or interior lines so full-file edit payloads (such as
 * antigravity's `edit_file`) measure actual diff size rather than file length.
 */
function changedLines(oldText: string | null, newText: string): number {
	if (oldText === null || oldText === "") {
		return lines(newText);
	}
	if (newText === "") {
		return lines(oldText);
	}
	if (oldText === newText) {
		return 0;
	}
	const before = oldText.split("\n");
	const after = newText.split("\n");
	let start = 0;
	while (
		start < before.length &&
		start < after.length &&
		before[start] === after[start]
	) {
		start += 1;
	}
	let beforeEnd = before.length - 1;
	let afterEnd = after.length - 1;
	while (
		beforeEnd >= start &&
		afterEnd >= start &&
		before[beforeEnd] === after[afterEnd]
	) {
		beforeEnd -= 1;
		afterEnd -= 1;
	}
	const beforeSlice = before.slice(start, beforeEnd + 1);
	const afterSlice = after.slice(start, afterEnd + 1);
	if (beforeSlice.length === 0 || afterSlice.length === 0) {
		return beforeSlice.length + afterSlice.length;
	}
	const common = lcsLength(beforeSlice, afterSlice);
	return beforeSlice.length - common + (afterSlice.length - common);
}

/** Longest common subsequence length for two line slices, with an O(M+N) fallback for very large slices. */
function lcsLength(left: string[], right: string[]): number {
	if (left.length * right.length > 250_000) {
		const counts = new Map<string, number>();
		for (const line of left) {
			counts.set(line, (counts.get(line) ?? 0) + 1);
		}
		let overlap = 0;
		for (const line of right) {
			const remaining = counts.get(line) ?? 0;
			if (remaining > 0) {
				overlap += 1;
				counts.set(line, remaining - 1);
			}
		}
		return overlap;
	}
	const [short, long] =
		left.length <= right.length ? [left, right] : [right, left];
	let prev = new Uint32Array(short.length + 1);
	let curr = new Uint32Array(short.length + 1);
	for (let i = 0; i < long.length; i += 1) {
		const line = long[i];
		for (let j = 0; j < short.length; j += 1) {
			curr[j + 1] =
				line === short[j]
					? (prev[j] as number) + 1
					: Math.max(prev[j + 1] as number, curr[j] as number);
		}
		[prev, curr] = [curr, prev];
		curr.fill(0);
	}
	return prev[short.length] as number;
}

function lines(text: string | null): number {
	return text === null || text === "" ? 0 : text.split("\n").length;
}
