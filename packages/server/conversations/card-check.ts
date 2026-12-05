import { aborts } from "core/abort";
import { Duration, type Timer } from "core/time";
import type { JudgeFor, Noul } from "../autopick";
import {
	CARD_CHECK,
	leadingDirectives,
	shapeBounce,
	stretches,
} from "../plans";
import { textOf } from "./messages";
import { type ConversationState, type Message, SERVER_TOLD } from "./state";

/** An outgoing card eligible for a one-shot quality check. */
export type CardCandidate =
	| {
			kind: "plan";
			openingAsk: string;
			card: string;
	  }
	| {
			kind: "questions";
			openingAsk: string;
			card: string;
			hasImage: boolean;
	  };

/**
 * Extracts an eligible Plan or standalone Question card from the agent's last
 * message, or returns null when the turn should pause without checking (not a
 * Plan/Question card, system/permission/review/steps/eval-report card, or
 * already bounced once since the last real user message).
 */
export function cardCandidateOf(
	state: ConversationState,
): CardCandidate | null {
	const last = state.messages.at(-1);
	if (
		last?.role !== "agent" ||
		last.interrupted !== undefined ||
		last.stopped !== undefined
	) {
		return null;
	}
	if (alreadyBounced(state.messages)) {
		return null;
	}
	const text = last.parts
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
	if (text.trim() === "" || EVAL_REPORT_FENCE.test(text)) {
		return null;
	}
	const found = stretches(text);
	if (
		found.some(
			(each) =>
				each.type === "report" ||
				each.type === "review" ||
				each.type === "permission" ||
				each.type === "steps",
		)
	) {
		return null;
	}
	const openingAsk = openingAskOf(state.messages);
	if (found.some((each) => each.type === "plan")) {
		return {
			kind: "plan",
			openingAsk,
			card: clip(text.trim()),
		};
	}
	if (found.some((each) => each.type === "questions")) {
		return {
			kind: "questions",
			openingAsk,
			card: clip(text.trim()),
			hasImage: hasAttachedImage(last, text),
		};
	}
	return null;
}

/**
 * The `[SPLATES CARD CHECK]` bounce for card Markdown in the agent's last
 * message that will not draw as a card, or null when it all draws, the turn
 * was cut short, or a check already went back since the person last spoke.
 * Plain code, so it needs no judge and runs before the judged check.
 */
export function shapeBounceOf(state: ConversationState): string | null {
	const last = state.messages.at(-1);
	if (
		last?.role !== "agent" ||
		last.interrupted !== undefined ||
		last.stopped !== undefined ||
		alreadyBounced(state.messages)
	) {
		return null;
	}
	const text = last.parts
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
	if (text.trim() === "" || EVAL_REPORT_FENCE.test(text)) {
		return null;
	}
	return shapeBounce(text, CARD_CHECK);
}

/**
 * Checks an eligible outgoing card with `judgeFor`, returning a one-shot
 * `[SPLATES CARD CHECK]` bounce prompt on a clear quality defect, or null when
 * the card passes, no judge is configured, or the check times out / fails.
 */
export async function checkCardCandidate(
	candidate: CardCandidate,
	state: ConversationState,
	judgeFor: JudgeFor,
	opts: CardCheckOptions,
): Promise<string | null> {
	const timeout = opts.timeout ?? CARD_CHECK_TIMEOUT;
	const timerAbort = new AbortController();
	const timer = opts.timer.setTimeout(() => timerAbort.abort(), timeout);
	const signal =
		opts.signal === undefined
			? timerAbort.signal
			: AbortSignal.any([timerAbort.signal, opts.signal]);
	try {
		const judge = await aborts.race(
			signal,
			judgeFor({
				task: state.task,
				conversation: state.id,
				purpose: CARD_CHECK_PURPOSE,
			}),
		);
		if (judge === null || signal.aborted) {
			return null;
		}
		if (candidate.kind === "questions") {
			const verdict = await aborts.race(
				signal,
				judge.judge(
					{
						state: {
							opening_ask: candidate.openingAsk,
							card: candidate.card,
							has_attached_image: candidate.hasImage,
						},
						questions: QUESTION_NOULS,
					},
					{ signal },
				),
			);
			const visualOrTaste = verdict.answers.get("visual_or_taste") ?? 0.5;
			const genuineTradeoff = verdict.answers.get("genuine_tradeoff") ?? 0.5;
			if (
				!candidate.hasImage &&
				visualOrTaste >= VISUAL_MISSING_IMAGE_THRESHOLD
			) {
				return [
					CARD_CHECK,
					"",
					"Your question card asks for a visual/UI call without an attached screenshot or mockup. Capture or build a mockup and attach it with `![caption](/abs/path.png)` before pausing for the user.",
				].join("\n");
			}
			if (
				genuineTradeoff < RUBBER_STAMP_TRADEOFF_THRESHOLD &&
				visualOrTaste < RUBBER_STAMP_VISUAL_THRESHOLD
			) {
				return [
					CARD_CHECK,
					"",
					"Your non-visual question card looks like a rubber-stamp or routine default rather than a genuine trade-off. If the `(chosen)` pick is a cheap local default, record it in `SPLATES.md` and carry on without asking; only re-ask if there is a real decision whose answer would change direction.",
				].join("\n");
			}
			return null;
		}
		const verdict = await aborts.race(
			signal,
			judge.judge(
				{
					state: {
						opening_ask: candidate.openingAsk,
						plan: candidate.card,
					},
					questions: PLAN_NOULS,
				},
				{ signal },
			),
		);
		const overcomplicated = verdict.answers.get("overcomplicated") ?? 0.5;
		if (overcomplicated >= OVERCOMPLICATED_PLAN_THRESHOLD) {
			return [
				CARD_CHECK,
				"",
				"Your plan looks overcomplicated relative to the opening ask. Simplify the proposed mechanism, or add a clearly simpler option alongside it, then re-post the Plan card cleanly.",
			].join("\n");
		}
		return null;
	} catch {
		return null;
	} finally {
		timer.dispose();
	}
}

/** Options controlling timeout and cancellation for `checkCardCandidate`. */
interface CardCheckOptions {
	timer: Timer;
	timeout?: Duration;
	signal?: AbortSignal;
}

/** Spend attribution purpose for outgoing card quality checks. */
const CARD_CHECK_PURPOSE = "card-check";

/** How long a card check may wait on the judge before skipping silently. */
const CARD_CHECK_TIMEOUT = Duration.secs(5);

/** Probability thresholds validated on local splates card history. */
const VISUAL_MISSING_IMAGE_THRESHOLD = 0.7;
const RUBBER_STAMP_TRADEOFF_THRESHOLD = 0.2;
const RUBBER_STAMP_VISUAL_THRESHOLD = 0.3;
const OVERCOMPLICATED_PLAN_THRESHOLD = 0.7;

/** Maximum characters sent to the judge for the opening ask or card body. */
const MAX_JUDGE_CHARS = 4_000;

const QUESTION_NOULS: Record<"visual_or_taste" | "genuine_tradeoff", Noul> = {
	visual_or_taste: {
		type: "noul",
		instructions:
			"Does `card` ask the user to judge visual appearance, UI layout, styling, colors, spacing, icons, or visual taste where seeing a screenshot or mockup matters?",
		criteria: {
			true: "Questions about how a screen, card, dialog, chart, spacing, layout, icon, or rendered output looks or feels visually.",
			false:
				"Backend logic, API shape, CLI flags, data model, scope, or pure functional behavior with no visual judgment.",
		},
	},
	genuine_tradeoff: {
		type: "noul",
		instructions:
			"Does `card` present a genuine product, behavior, or architecture trade-off where the user's answer meaningfully changes direction, rather than rubber-stamping an obvious default or asking permission for routine triage?",
		criteria: {
			true: "Real competing options with meaningful user-facing or architectural consequences, or an unresolved requirement the user must choose.",
			false:
				"Permission-seeking triage, confirming an obvious default, minor local implementation details (timeouts, retry counts, naming), or asking whether to proceed with the clear next step.",
		},
	},
};

const PLAN_NOULS: Record<"overcomplicated", Noul> = {
	overcomplicated: {
		type: "noul",
		instructions:
			"Comparing `plan` against `opening_ask`, is the proposed mechanism noticeably overcomplicated: introducing unnecessary abstractions, extra layers, speculative flexibility, or heavyweight machinery when a much simpler direct approach would satisfy `opening_ask`?",
		criteria: {
			true: "Proposes new frameworks, registries, multi-layer abstractions, extra persistence/config, or broad refactors far beyond what the ask requires.",
			false:
				"Proportional to the ask, or complexity is genuinely required by explicit constraints in `opening_ask`.",
		},
	},
};

const EVAL_REPORT_FENCE = /^[ \t]*(?:```|~~~)eval-report\b/m;
const FENCE = /^[ \t]*(?:```|~~~)/;
const INLINE_IMAGE = /!\[[^\]]*\]\([^)]+\)/;

/**
 * Whether a `[SPLATES CARD CHECK]` bounce has already been sent since the last
 * real user message (`told === undefined`), capping bounces at 1 per round.
 */
function alreadyBounced(messages: readonly Message[]): boolean {
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const message = messages[i];
		if (message === undefined || message.role !== "user" || message.queued) {
			continue;
		}
		if (
			message.told === SERVER_TOLD &&
			leadingDirectives(textOf(message)).directives.includes(CARD_CHECK)
		) {
			return true;
		}
		if (message.told === undefined) {
			return false;
		}
	}
	return false;
}

/** Whether `message` attaches an image part or an inline Markdown image outside code fences. */
function hasAttachedImage(message: Message, text: string): boolean {
	if (message.parts.some((part) => part.type === "image")) {
		return true;
	}
	let fenced = false;
	for (const line of text.split("\n")) {
		if (FENCE.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (!fenced && INLINE_IMAGE.test(line)) {
			return true;
		}
	}
	return false;
}

/** The opening ask (and latest real user message if different), clipped for the judge. */
function openingAskOf(messages: readonly Message[]): string {
	const first = messages.find((each) => each.role === "user" && !each.queued);
	const latest = messages.findLast(
		(each) => each.role === "user" && !each.queued && each.told === undefined,
	);
	const firstText = first === undefined ? "" : textOf(first).trim();
	const latestText = latest === undefined ? "" : textOf(latest).trim();
	if (latestText !== "" && latestText !== firstText) {
		return clip(`${firstText}\n\nLatest user message:\n${latestText}`);
	}
	return clip(firstText || latestText);
}

function clip(text: string): string {
	return text.length <= MAX_JUDGE_CHARS ? text : text.slice(0, MAX_JUDGE_CHARS);
}
