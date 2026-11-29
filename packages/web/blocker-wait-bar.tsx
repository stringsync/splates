import {
	cleared,
	type DeferralBlocker,
	type TaskRecord,
} from "@splates/server/board/browser";
import type { ConversationState } from "@splates/server/conversations";
import { stretches, type TaskReport } from "@splates/server/plans/browser";
import { RadioIcon, TriangleAlertIcon } from "lucide-react";
import { type JSX, useContext, useState } from "react";
import { cn } from "#web/lib/utils.ts";
import { blockedFix } from "./blocked-fix";
import { blockersOf, DeferredBody } from "./blockers-card";
import { Board, type BoardContext } from "./board";
import { deferredTask, TASK_STATUS } from "./deferred-body";
import { ThreadBar } from "./thread-bar";

/**
 * The bar above the composer while a conversation's task waits on blockers,
 * unified with `SignalBar` and `AgentWaitBar`: a single line at rest that
 * expands into an inline tray with the reason, blocker list, and queue action.
 */
export function BlockerWaitBar({
	conversation,
}: {
	conversation: ConversationState;
}): JSX.Element | null {
	const board = useContext(Board);
	const task = activeBlockedTask(conversation, board);
	if (task === null) {
		return null;
	}
	return (
		<aside aria-label="Waiting on blockers">
			<BlockerWaitBarView task={task} />
		</aside>
	);
}

/**
 * Expandable `ThreadBar` for `task`'s open blockers. Shifts to warning tone
 * when a blocker still needs queuing; expands inline to `DeferredBody`.
 */
export function BlockerWaitBarView({
	task,
}: {
	task: TaskRecord;
}): JSX.Element | null {
	const board = useContext(Board);
	const [expanded, setExpanded] = useState(false);
	const blockers = blockersOf(task, board.todos, board.elsewhere);
	const open = blockers.filter((each) => !cleared(each));
	if (open.length === 0) {
		return null;
	}
	const unqueued = open.filter(
		(each) => each.project === undefined && each.status === "available",
	);
	const fix =
		task.deferred === undefined ? blockedFix(task, board.todos) : null;
	const queueCount = fix?.kind === "queue" ? fix.chain.length : unqueued.length;
	const needsYou = queueCount > 0;
	const [only] = open;
	const single = open.length === 1 && only !== undefined;
	const singleRef = single ? blockerRef(only) : "";
	const singleSubject = single
		? (board.todos.find((each) => each.id === only.id)?.subject ?? only.subject)
		: "";
	const singleStatus = single ? statusWord(only) : null;
	return (
		<ThreadBar
			Icon={needsYou ? TriangleAlertIcon : RadioIcon}
			iconTone={needsYou ? "warning" : "info"}
			cta={expanded ? "Hide" : "Details"}
			ctaKind="toggle"
			expanded={expanded}
			onPress={() => setExpanded((was) => !was)}
			aria-label={
				expanded
					? "Hide blocker details"
					: `Show details for ${open.length === 1 ? singleRef : `${open.length} blockers`}`
			}
			label={
				<span className="flex min-w-0 items-baseline gap-1.5">
					<span className="shrink-0">Waiting for</span>
					{single ? (
						<>
							<span className="shrink-0 font-mono">{singleRef}</span>
							{!expanded && needsYou ? (
								<span className="min-w-0 truncate text-warning text-xs">
									· needs queuing
								</span>
							) : (
								!expanded && (
									<>
										{singleSubject !== "" && (
											<span className="min-w-0 truncate text-muted-foreground text-xs">
												· {singleSubject}
											</span>
										)}
										{singleStatus !== null && (
											<span className="hidden shrink-0 text-muted-foreground text-xs @min-[26rem]:inline">
												· {singleStatus}
											</span>
										)}
									</>
								)
							)}
						</>
					) : (
						<>
							<span className="shrink-0 font-mono">{open.length} blockers</span>
							{!expanded && (
								<span
									className={cn(
										"min-w-0 truncate text-xs",
										needsYou ? "text-warning" : "text-muted-foreground",
									)}
								>
									{needsYou
										? `· ${queueCount} ${queueCount === 1 ? "needs" : "need"} queuing`
										: `· ${open.map(blockerRef).join(", ")}`}
								</span>
							)}
						</>
					)}
				</span>
			}
		>
			<DeferredBody task={task} />
		</ThreadBar>
	);
}

/**
 * The board task currently holding `conversation` on open blockers: either
 * its live task (from `splates blocker add`) or the deferred task named by its
 * latest blocked report, as long as it has not been resumed and still has open
 * blockers.
 */
export function activeBlockedTask(
	conversation: Pick<ConversationState, "task" | "messages">,
	board: Pick<BoardContext, "todos" | "elsewhere">,
): TaskRecord | null {
	if (conversation.task !== null) {
		const live = board.todos.find((each) => each.takenBy === conversation.task);
		if (
			live !== undefined &&
			blockersOf(live, board.todos, board.elsewhere).some(
				(each) => !cleared(each),
			)
		) {
			return live;
		}
	}
	const report = latestDeferredReport(conversation);
	if (report === null) {
		return null;
	}
	const task = deferredTask(board.todos, report.task);
	if (task === null || task.takenBy !== null) {
		return null;
	}
	return blockersOf(task, board.todos, board.elsewhere).some(
		(each) => !cleared(each),
	)
		? task
		: null;
}

/** The latest deferred/blocked report anywhere in `conversation`'s messages. */
export function latestDeferredReport(
	conversation: Pick<ConversationState, "messages">,
): TaskReport | null {
	for (const message of conversation.messages.toReversed()) {
		for (const part of message.parts.toReversed()) {
			if (part.type !== "text") {
				continue;
			}
			const found = stretches(part.text).findLast(
				(each) => each.type === "report" && each.report.ending === "deferred",
			);
			if (found?.type === "report") {
				return found.report;
			}
		}
	}
	return null;
}

type TaskBlocker = Extract<DeferralBlocker, { kind: "task" }>;

function blockerRef(blocker: TaskBlocker): string {
	if (blocker.project === undefined) {
		return `#${blocker.id}`;
	}
	const slug =
		blocker.slug ??
		blocker.project.split("/").filter(Boolean).at(-1) ??
		blocker.project;
	return `${slug}#${blocker.id}`;
}

function statusWord(blocker: TaskBlocker): string | null {
	if (blocker.status === "working") {
		return "running";
	}
	if (blocker.status === "queued") {
		return "queued";
	}
	return TASK_STATUS[blocker.status] ?? null;
}
