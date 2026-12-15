import type { Question } from "./plans";
import { type Answer, answerIn, isEmpty, replyOf } from "./reply";

/**
 * A non-blocking card emitted when an agent skips asking a question because a
 * prior decision settles a reversible call: titled `## 🧭 Decided: <summary>`,
 * citing the precedent under `**Precedent:**` and listing the skipped question
 * and choices with `(chosen)` marking what the agent followed.
 */
export interface DecidedCard {
	/** Short summary from `## 🧭 Decided: <title>`. */
	title: string;
	/** Precedent evidence from `**Precedent:** ...`, as markdown. */
	precedent: string;
	/** Optional extra lines before the skipped question, as markdown. */
	note: string;
	/** The skipped question(s) and choices, with `(chosen)` on the pick taken. */
	questions: Question[];
}

/** A parsed `Overrule: <title>` user reply targeting a prior Decided card. */
interface OverruleReply {
	/** Title named after `Overrule:`, or empty string when omitted. */
	title: string;
	/** Body following the `Overrule:` header line. */
	body: string;
}

const DECIDED_TITLE = /^## 🧭\uFE0F?[ \t]+Decided(?::[ \t]*(.*?))?[ \t]*$/;
const PRECEDENT_LINE = /^\*\*Precedent:\*\*[ \t]*(.+)$/;
const OVERRULE_HEADER = /^Overrule(?::[ \t]*([^\n]*))?(?:\n\n|\n|$)/i;

/** Whether `line` titles a Decided card. */
export function isDecidedTitle(line: string): boolean {
	return DECIDED_TITLE.test(line);
}

/** Extracts the title text from a Decided card heading line. */
export function decidedTitleOf(line: string): string {
	return (DECIDED_TITLE.exec(line)?.[1] ?? "").trim();
}

/**
 * Splits metadata lines appearing before a Decided card's numbered question
 * into its `precedent` citation and any remaining `note`.
 */
export function parseDecidedMeta(lines: string[]): {
	precedent: string;
	note: string;
} {
	let precedent = "";
	const rest: string[] = [];
	for (const line of lines) {
		const trimmed = line.trim();
		const match = PRECEDENT_LINE.exec(trimmed);
		if (match !== null && precedent === "") {
			precedent = (match[1] ?? "").trim();
			continue;
		}
		rest.push(line);
	}
	return {
		precedent,
		note: rest.join("\n").replace(/^\n+|\s+$/g, ""),
	};
}

/** Formats an `Overrule:` reply message for `card` using standard quote-and-reply syntax. */
export function formatOverruleReply(
	card: DecidedCard,
	answers: (Answer | null)[],
	note: string,
): string {
	const header = card.title === "" ? "Overrule:" : `Overrule: ${card.title}`;
	const body = replyOf(card.questions, answers, note);
	return body === "" ? header : `${header}\n\n${body}`;
}

/** Parses an `Overrule:` reply header and body from a user message, or returns null. */
export function overruleOf(text: string): OverruleReply | null {
	const normalized = text.replace(/\r\n/g, "\n").trim();
	const match = OVERRULE_HEADER.exec(normalized);
	if (match === null) {
		return null;
	}
	return {
		title: (match[1] ?? "").trim(),
		body: normalized.slice(match[0].length).trim(),
	};
}

/**
 * Whether a user message `replyText` overrules `card`: requires an `Overrule:`
 * header matching either the card's title or one of its quoted questions.
 */
export function overruleMatches(card: DecidedCard, replyText: string): boolean {
	const parsed = overruleOf(replyText);
	if (parsed === null) {
		return false;
	}
	if (
		card.title !== "" &&
		parsed.title !== "" &&
		card.title.toLowerCase() === parsed.title.toLowerCase()
	) {
		return true;
	}
	if (parsed.body !== "") {
		for (const question of card.questions) {
			const answer = answerIn(parsed.body, question);
			if (answer !== null && !isEmpty(answer)) {
				return true;
			}
		}
	}
	return false;
}

/** Returns the first chosen option label(s) from a Decided card for compact display. */
export function decidedSummaryOf(card: DecidedCard): string {
	const first = card.questions[0];
	if (first === undefined) {
		return card.title;
	}
	const chosen = first.choices
		.filter((choice) => choice.chosen)
		.map((choice) => choice.text)
		.join(", ");
	return chosen !== "" ? chosen : card.title;
}
