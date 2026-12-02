import { cleared } from "@splates/server/board/browser";
import {
	awaited,
	eventWaitOf,
	leftRunning,
} from "@splates/server/conversations/browser";
import { type Needing, unanswered } from "@splates/server/plans/browser";
import type { SignalWait } from "@splates/server/signals";
import { SystemWallClock } from "core/time";
import { useContext } from "react";
import { blockersOf } from "./blockers-card";
import { Board } from "./board";
import { lastReport, useNameOf } from "./conversation-names";
import { deferredTask } from "./deferred-body";
import { Trunk } from "./dispatching";
import { placeInLine } from "./merge-place";
import { useEnding } from "./queued-ending";
import { type Quiet, quietText, useQuiet } from "./quiet";
import { timeLeft } from "./signal-of";
import { callParts } from "./signal-summary";

const wallClock = new SystemWallClock();

/** What a row says of its agent: the full `text`, a short `label` for the line under its name. */
export interface RowStatus {
	text: string;
	label: string;
	urgent: boolean;
	/** Set while its agent waits automatically (on a signal, task, or idle machine). */
	signal?: true;
}

/** Summary of a deferred or blocked task's open blockers for sidebar rows. */
export interface BlockerSummary {
	left: number;
	total: number;
	/** Short labels for each open blocker (e.g. `#4889` or `wren#404`). */
	refs?: readonly string[];
}

/** The status of a row, from what the page knows of its conversation and task. */
export function useRowStatus(row: Needing): RowStatus {
	const { conversation, task } = row;
	const nameOf = useNameOf();
	const trunk = useContext(Trunk);
	const board = useContext(Board);
	const { queued } = useEnding(conversation);
	const quiet = useQuiet(conversation);
	const name =
		conversation !== null ? nameOf(conversation) : (task?.task ?? "");
	const last = conversation === null ? null : lastReport(conversation);
	const deferral =
		last?.ending === "deferred" ? deferredTask(board.todos, last.task) : null;
	const liveBlocked =
		deferral === null && conversation?.task != null
			? (board.todos.find((each) => each.takenBy === conversation.task) ?? null)
			: null;
	const tracked = deferral ?? liveBlocked;
	let blockers: BlockerSummary | null = null;
	if (tracked !== null) {
		const all = blockersOf(tracked, board.todos, board.elsewhere);
		const open = all.filter((each) => !cleared(each));
		if (deferral !== null || open.length > 0) {
			blockers = {
				left: open.length,
				total: all.length,
				refs: open.map((each) => {
					if (each.project === undefined) {
						return `#${each.id}`;
					}
					const slug =
						each.slug ??
						each.project.split("/").filter(Boolean).at(-1) ??
						each.project;
					return `${slug}#${each.id}`;
				}),
			};
		}
	}
	return statusOf(row, name, trunk, quiet, queued, blockers);
}

/**
 * What names the board of a row's task: the task it runs or last ran in,
 * and the todo a queued row waits for. Pass both to `BoardChip`.
 */
export function boardRef({ conversation, task }: Needing): {
	task: string | undefined;
	held: number | undefined;
} {
	const last = conversation === null ? null : lastReport(conversation);
	return {
		task:
			task?.task ??
			conversation?.task ??
			conversation?.lastTask ??
			(last?.ending === "deferred" ? last.task : undefined),
		held: conversation?.heldForTask ?? conversation?.queuedTask ?? undefined,
	};
}

/** The words before the first ` · `: "Ready to merge · alpha" is "Ready to merge". */
function shorten(text: string): string {
	return text.split(" · ")[0] ?? text;
}

/** What a row says under its name: what it waits on, does, or last did. */
export function statusOf(
	row: Needing,
	name: string,
	trunk: string | null,
	quiet: Quiet | null = null,
	queued = false,
	blockers: BlockerSummary | null = null,
): RowStatus {
	const waiting = automaticWait(row.conversation);
	if (waiting !== null && row.need.kind !== "waiting") {
		const text = waiting;
		return { text, label: text, urgent: false, signal: true };
	}
	const { text, urgent, keepDetail } = fullStatus(
		row,
		name,
		trunk,
		quiet,
		queued,
		blockers,
	);
	// A working agent's text is its own subject, which a short label leaves out.
	const label =
		row.need.kind === "working" && text === row.need.subject
			? "Working"
			: keepDetail || text.startsWith("Idle ·")
				? text
				: shorten(text);
	return { text, label, urgent };
}

/** The signal wait its conversation's agent is suspended on, if any. */
export function waitingSignal(
	conversation: Needing["conversation"],
): SignalWait | null {
	return (
		conversation?.signals?.find((wait) => wait.state === "waiting") ?? null
	);
}

/** The continuation the server will resume without another user message. */
export function automaticWait(
	conversation: Needing["conversation"],
): string | null {
	if (
		conversation === null ||
		conversation.archived ||
		!["idle", "running", "stopped"].includes(conversation.status)
	) {
		return null;
	}
	const signal = waitingSignal(conversation);
	if (signal !== null) {
		const label = shortSignalName(signal);
		const target = signalTarget(signal);
		return target === null
			? `Waiting for ${label}`
			: `Waiting for ${label} · ${timeLeft(target, wallClock.now())} left`;
	}
	if (
		(conversation.status !== "idle" && conversation.status !== "stopped") ||
		conversation.checkpoint != null
	) {
		return null;
	}
	const wait = eventWaitOf(conversation.messages.at(-1));
	if (wait === null) {
		return null;
	}
	return wait.type === "task"
		? `Waiting for ${wait.task}`
		: "Waiting for machine idle";
}

function shortSignalName(signal: SignalWait): string {
	return callParts(signal.name).fn;
}

function signalTarget(signal: SignalWait): string | null {
	const next = signal.clock?.next ?? null;
	if (next !== null) {
		if (
			signal.deadline !== "" &&
			Date.parse(signal.deadline) < Date.parse(next)
		) {
			return signal.deadline;
		}
		return next;
	}
	return signal.deadline === "" ? null : signal.deadline;
}

function blockerWaitLabel(blockers: BlockerSummary | null): string {
	if (blockers === null) {
		return "Waiting for blockers";
	}
	if (blockers.left === 0 && blockers.total > 0) {
		return "Unblocked";
	}
	const refs = blockers.refs ?? [];
	if (refs.length > 0) {
		return `Waiting for ${refs.join(", ")}`;
	}
	return blockers.left > 0
		? `Waiting for blockers · ${blockers.left} of ${blockers.total} left`
		: "Waiting for blockers";
}

function fullStatus(
	{ conversation, task, need }: Needing,
	name: string,
	trunk: string | null,
	quiet: Quiet | null = null,
	// Its last card asked to queue its work, which the board has queued.
	queued = false,
	// How many blockers its deferred or active task still waits on.
	blockers: BlockerSummary | null = null,
): { text: string; urgent: boolean; keepDetail?: true } {
	if (need.kind === "working" && need.merge === "running") {
		return {
			text: `Merging onto ${task?.base ?? trunk ?? "trunk"}`,
			urgent: false,
		};
	}
	if (need.kind === "working" && need.merge === "queued") {
		// Its place in line, where the lock has told it: quiet, one phrase.
		const place =
			need.mergePlace === undefined ? "" : ` · ${placeInLine(need.mergePlace)}`;
		return {
			text: `Waiting for merge${place}`,
			urgent: false,
			keepDetail: true,
		};
	}
	if (conversation?.heldForTask != null) {
		return { text: "Waiting for an agent · assigned", urgent: false };
	}
	if (conversation?.status === "starting") {
		return {
			text: conversation.picking
				? "Autopick is choosing the agent"
				: "Waiting for agent to start",
			urgent: false,
		};
	}
	if (quiet !== null && (need.kind === "working" || need.kind === "assuming")) {
		return { text: quietText(quiet), urgent: true };
	}
	if (need.kind === "waiting") {
		const open =
			need.why === "questions"
				? unanswered(need.questions, conversation?.messages ?? []).length
				: need.questions.length;
		const label =
			need.why === "ask"
				? "Asks to go on"
				: need.why === "review"
					? "Ready to merge"
					: need.why === "failed"
						? "Failed"
						: need.why === "orphaned"
							? "Orphaned"
							: open > 0
								? `${open} ${open === 1 ? "question" : "questions"}`
								: "Questions";
		// Named, when it waits for an agent this one handed out.
		const subject =
			need.via === undefined ? need.subject : `${need.via}: ${need.subject}`;
		return { text: `${label} · ${subject}`, urgent: true };
	}
	if (need.kind === "assuming") {
		const subject =
			need.via === undefined ? need.subject : `${need.via}: ${need.subject}`;
		return { text: `Working · ${subject}`, urgent: false };
	}
	if (need.kind === "working") {
		return { text: need.subject ?? "Working", urgent: false };
	}
	const report = conversation === null ? null : lastReport(conversation);
	if (report === null && queued) {
		return { text: "Queued", urgent: false };
	}
	if (report !== null) {
		if (report.ending === "deferred") {
			const label = blockerWaitLabel(blockers);
			return {
				text: label,
				urgent: false,
				keepDetail: true,
			};
		}
		const how = {
			merged: "Done",
			done: "Done",
			removed: "Removed",
			// From before escalating was retired.
			escalated: "Escalated",
			working: "Working",
		}[report.ending];
		return {
			text: report.reason === null ? how : `${how} · ${report.reason}`,
			urgent: false,
		};
	}
	if (blockers !== null && blockers.left > 0) {
		return {
			text: blockerWaitLabel(blockers),
			urgent: false,
			keepDetail: true,
		};
	}
	if (conversation?.unread === true) {
		return { text: "New reply", urgent: false };
	}
	const waits = conversation === null ? 0 : awaited(conversation).length;
	if (waits > 0) {
		return {
			text: `Waiting for ${waits} background ${waits === 1 ? "command" : "commands"}`,
			urgent: false,
			keepDetail: true,
		};
	}
	const left = conversation === null ? 0 : leftRunning(conversation).length;
	if (left > 0) {
		return { text: `Idle · ${left} left running`, urgent: false };
	}
	// What the agent called it, under the task it goes by.
	if (conversation?.title != null && conversation.title !== name) {
		return { text: conversation.title, urgent: false };
	}
	return {
		text: conversation?.task ?? task?.task ?? trunk ?? "main",
		urgent: false,
	};
}
