import type { ThreadMessageLike } from "@assistant-ui/react";
import {
	groupQueued,
	type QueuedCard,
	queuedLanesOf,
	type Review,
	type Stretch,
	stretches,
	type TaskReport,
} from "@splates/server/plans/browser";
import type { Event } from "@splates/server/records";
import { isEscalation } from "@splates/server/records/browser";
import type { Written } from "./escalation-card";
import type { QuestionsData } from "./message-questions";

type LikePart = Exclude<ThreadMessageLike["content"], string>[number];

/**
 * `parts` without the inline bar of a `queue add` whose tasks a queued card
 * later in the same message lists, so each queued task shows once.
 */
export function withoutQueuedBars(parts: LikePart[]): LikePart[] {
	const listed = parts.flatMap((part) => {
		if (part.type !== "data-queued") {
			return [];
		}
		const { queued } = part.data as { queued: QueuedCard };
		return [queued];
	});
	if (listed.length === 0) {
		return parts;
	}
	const filtered = parts.filter((part, index) => {
		if (part.type !== "data-event") {
			return true;
		}
		const { event } = part.data as { event: Event };
		if (event.action !== "queue add" || event.reason !== null) {
			return true;
		}
		const ids = new Set(event.tasks.map((task) => task.id));
		const after = parts.slice(index + 1).some((later) => {
			if (later.type !== "data-queued") {
				return false;
			}
			const { queued } = later.data as { queued: QueuedCard };
			return (
				queuedLanesOf(queued).length > 0 ||
				queued.tasks.some((task) => ids.has(task.id))
			);
		});
		return !after;
	});
	return groupQueued(
		filtered,
		(part) =>
			part.type === "data-queued"
				? (part.data as { queued: QueuedCard }).queued
				: null,
		(queued): LikePart => ({ type: "data-queued", data: { queued } }),
	);
}

/**
 * `parts` with what the agent wrote of the last escalation splates recorded in
 * them, its report, the questions it ends with, and its review,
 * taken into the escalation's card rather than drawn as a second one.
 */
export function withEscalation(parts: LikePart[]): LikePart[] {
	const escalatedIn = (part: LikePart): { event: Event } | null => {
		if (part.type !== "data-event") {
			return null;
		}
		const data = part.data as { event: Event };
		return isEscalation(data.event) ? data : null;
	};
	const at = parts.findLastIndex((part) => escalatedIn(part) !== null);
	const data = at === -1 ? null : escalatedIn(parts[at] as LikePart);
	if (data === null) {
		return parts;
	}
	const { event } = data;
	const written: Written = {
		report: null,
		review: null,
	};
	const kept = parts.filter((part, index) => {
		if (index === at) {
			return true;
		}
		if (part.type === "data-report") {
			const { report } = part.data as { report: TaskReport };
			if (report.ending === "escalated" && report.task === event.task) {
				written.report = report;
				return false;
			}
		}
		if (part.type === "data-questions") {
			const { escalation } = part.data as QuestionsData;
			if (escalation?.task === event.task) {
				written.report = escalation;
				return false;
			}
		}
		if (part.type === "data-review") {
			const { review } = part.data as { review: Review };
			if (review.task === event.task) {
				written.review = review;
				return false;
			}
		}
		return true;
	});
	return kept.map((part) =>
		part === parts[at]
			? {
					type: "data-event" as const,
					data: { ...data, written },
				}
			: part,
	);
}

/**
 * Each event by the index of the agent's turn it came in: the turn going at
 * the time, or the one answering a prompt it followed or came before, which
 * the reply's place holds until the agent speaks. Each turn's events stay oldest first.
 */
/** The escalation `stretch` reports; null for any other stretch. */
function escalatedIn(stretch: Stretch | undefined): TaskReport | null {
	return stretch?.type === "report" && stretch.report.ending === "escalated"
		? stretch.report
		: null;
}

/**
 * `text` up to where a card starts in it: a `## ` title opened by an emoji,
 * or a list of questions that already reads as one.
 * Fenced code is no card.
 */
export function beforeCard(text: string): string {
	const lines = text.split("\n");
	let fenced = false;
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i] as string;
		if (/^[ \t]*(```|~~~)/.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (fenced) {
			continue;
		}
		const card =
			/^## \P{ASCII}/u.test(line) ||
			(/^1\.[ \t]/.test(line) &&
				stretches(lines.slice(i).join("\n")).some(
					(each) => each.type === "questions",
				));
		if (card) {
			return lines.slice(0, i).join("\n").trimEnd();
		}
	}
	return text;
}

/**
 * `text` without a numbered list that runs to its end, which may be questions
 * not yet written enough to read as a card. Prose after the list, or fenced
 * code, leaves the text whole.
 */
export function beforeList(text: string): string {
	const lines = text.split("\n");
	let fenced = false;
	let start = -1;
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i] as string;
		if (/^[ \t]*(```|~~~)/.test(line)) {
			fenced = !fenced;
			start = -1;
			continue;
		}
		if (fenced) {
			continue;
		}
		if (/^1\.[ \t]/.test(line)) {
			start = start === -1 ? i : start;
		} else if (
			start !== -1 &&
			line.trim() !== "" &&
			!/^(\d+\.[ \t]|[ \t])/.test(line)
		) {
			start = -1;
		}
	}
	return start === -1 || fenced
		? text
		: lines.slice(0, start).join("\n").trimEnd();
}

/**
 * `text` without a closing heading that only titles the questions after it
 * (`## 🔐 Questions`): their card has its own title, and the heading would
 * stay behind once the card folds into a line.
 */
function withoutQuestionsTitle(text: string): string {
	return text
		.replace(/(^|\n)#{1,3}[ \t]+\P{ASCII}\S*[ \t]+Questions?[ \t]*$/u, "")
		.trimEnd();
}

/** The reply's turn: the task it ran in, null where the log cannot say. */
export interface Turn {
	task: string | null;
}

/**
 * The parts of the agent's reply: its questions and review as cards once it
 * has stopped writing them, and an escalation and its questions as one card.
 */
export function replied(
	text: string,
	settled: boolean,
	turn: Turn,
): LikePart[] {
	if (!settled) {
		// A card not yet whole is held back rather than drawn as the text it
		// will stop being, so nothing jumps when it turns into one.
		const held = beforeList(beforeCard(text));
		return held === "" ? [] : [{ type: "text", text: held }];
	}
	const all = stretches(text);
	return all.flatMap((stretch, at): LikePart[] => {
		const before = all[at - 1];
		const after = all[at + 1];
		switch (stretch.type) {
			case "text": {
				const body =
					after?.type === "questions"
						? withoutQuestionsTitle(stretch.text)
						: stretch.text;
				return body === "" ? [] : [{ type: "text", text: body }];
			}
			case "questions": {
				return [
					{
						type: "data-questions",
						data: {
							questions: stretch.questions,
							escalation: escalatedIn(before),
							task: turn.task,
							plan: before?.type === "plan" ? before.plan : null,
						} satisfies QuestionsData,
					},
				];
			}
			case "review":
				return [{ type: "data-review", data: { review: stretch.review } }];
			case "report":
				return stretch.report.ending === "escalated" &&
					after?.type === "questions"
					? []
					: [{ type: "data-report", data: { report: stretch.report } }];
			case "permission":
				return [
					{
						type: "data-permission",
						data: { permission: stretch.permission },
					},
				];
			case "queued":
				return [{ type: "data-queued", data: { queued: stretch.queued } }];
			case "steps":
				return [{ type: "data-steps", data: { steps: stretch.steps } }];
			case "decided":
				return [{ type: "data-decided", data: { decided: stretch.decided } }];
			case "plan":
				// The questions after it decide it, so it is their card's body;
				// with none, the card still asks for a decision.
				return after?.type === "questions"
					? []
					: [
							{
								type: "data-questions",
								data: {
									questions: [],
									plan: stretch.plan,
									escalation: null,
									task: turn.task,
								} satisfies QuestionsData,
							},
						];
			default:
				return stretch satisfies never;
		}
	});
}
