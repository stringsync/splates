import type { ReserveHold } from "@splates/server/autopick/browser";
import { cleared, type TaskRecord } from "@splates/server/board/browser";
import type { ConversationState } from "@splates/server/conversations";
import { awaited } from "@splates/server/conversations/browser";
import type { Details } from "@splates/server/tasks";
import { ClockIcon, RadioIcon } from "lucide-react";
import { type JSX, useContext, useState } from "react";
import { WatchBackground } from "./background";
import { upNext } from "./blocked-fix";
import { BlockerWaitBarView } from "./blocker-wait-bar";
import { blockersOf } from "./blockers-card";
import { Board } from "./board";
import { GovernorQueuedHold } from "./governor-inline";
import { placeInLine } from "./merge-place";
import { useQuotaReserve } from "./quota-reserve";
import { ThreadBar } from "./thread-bar";

/**
 * The bar above the composer while an agent waits on one or more background
 * commands it will wake up for when they finish.
 */
export function BackgroundWaitBar({
	conversation,
}: {
	conversation: ConversationState;
}): JSX.Element | null {
	const watch = useContext(WatchBackground);
	const waiting = awaited(conversation);
	const [first] = waiting;
	if (first === undefined) {
		return null;
	}
	const single = waiting.length === 1;
	return (
		<aside aria-label="Waiting on background commands">
			<ThreadBar
				Icon={RadioIcon}
				iconTone="info"
				cta={watch === null ? undefined : "View"}
				onPress={
					watch === null ? undefined : () => watch(conversation.id, first.id)
				}
				aria-label={
					watch === null
						? undefined
						: single
							? `View background command ${first.name}`
							: "View background commands"
				}
				label={
					<span className="flex min-w-0 items-baseline gap-1.5">
						<span className="shrink-0">Waiting for</span>
						{single ? (
							<>
								<span className="min-w-0 truncate font-mono">{first.name}</span>
								<span className="hidden shrink-0 text-muted-foreground text-xs @min-[28rem]:inline">
									· running in background
								</span>
							</>
						) : (
							<>
								<span className="shrink-0">
									{waiting.length} background commands
								</span>
								<span className="min-w-0 truncate text-muted-foreground text-xs">
									· {waiting.map((each) => each.name).join(", ")}
								</span>
							</>
						)}
					</span>
				}
			/>
		</aside>
	);
}

/**
 * The bar above the composer while a conversation's task waits in the merge
 * queue for its turn to land.
 */
export function MergeWaitBar({
	task,
}: {
	task: Details | null;
}): JSX.Element | null {
	if (task === null || task.gate !== "queued" || task.status === "merging") {
		return null;
	}
	return (
		<aside aria-label="Waiting to merge">
			<ThreadBar
				Icon={RadioIcon}
				iconTone="info"
				label={
					<span className="flex min-w-0 items-baseline gap-1.5">
						<span className="shrink-0">Waiting for merge</span>
						<span className="min-w-0 truncate font-mono">{task.task}</span>
						{task.mergePlace !== null && (
							<span className="shrink-0 text-muted-foreground text-xs">
								· {placeInLine(task.mergePlace)}
							</span>
						)}
					</span>
				}
			/>
		</aside>
	);
}

/**
 * The bar above the composer on a queued task's page (and a conversation
 * opened on it) when it does not close on a signal: open blockers get the
 * expandable blocker bar, quota reserve holds get an expandable warning bar,
 * and otherwise its place in line for an agent.
 */
export function QueuedWaitBar({
	todo,
}: {
	todo: TaskRecord;
}): JSX.Element | null {
	const { todos, elsewhere } = useContext(Board);
	const hold = useQuotaReserve()[todo.id];
	if (todo.closesOn !== undefined) {
		return null;
	}
	const hasOpenBlockers = blockersOf(todo, todos, elsewhere).some(
		(each) => !cleared(each),
	);
	if (hasOpenBlockers) {
		return (
			<aside aria-label="Waiting on blockers">
				<BlockerWaitBarView task={todo} />
			</aside>
		);
	}
	if (hold !== undefined) {
		return (
			<aside aria-label="Quota reserve">
				<ReserveWaitBar hold={hold} />
			</aside>
		);
	}
	const ahead = upNext(todos).findIndex((each) => each.id === todo.id);
	const place =
		ahead <= 0
			? "Next in line"
			: ahead === 1
				? "1 task ahead"
				: `${ahead} tasks ahead`;
	return (
		<div className="flex flex-col gap-2">
			<GovernorQueuedHold todo={todo} />
			<aside aria-label="Queued">
				<ThreadBar
					Icon={RadioIcon}
					iconTone="info"
					label={
						<span className="flex min-w-0 items-baseline gap-1.5">
							<span className="shrink-0">Waiting for an agent</span>
							<span className="min-w-0 truncate text-muted-foreground text-xs">
								· {place}
							</span>
						</span>
					}
				/>
			</aside>
		</div>
	);
}

function ReserveWaitBar({ hold }: { hold: ReserveHold }): JSX.Element {
	const [expanded, setExpanded] = useState(false);
	return (
		<ThreadBar
			Icon={ClockIcon}
			iconTone="warning"
			cta={expanded ? "Hide" : "Details"}
			ctaKind="toggle"
			expanded={expanded}
			onPress={() => setExpanded((was) => !was)}
			label={
				<span className="flex min-w-0 items-baseline gap-1.5">
					<span className="shrink-0">Waiting for quota reserve</span>
					{!expanded && (
						<span className="min-w-0 truncate text-muted-foreground text-xs">
							· under {Math.round(hold.reserve * 100)}% left
						</span>
					)}
				</span>
			}
		>
			<div className="flex flex-col gap-2 px-4 py-3 text-sm">
				<p className="text-muted-foreground">
					Every agent it could go to has under {Math.round(hold.reserve * 100)}%
					left in some plan window. It starts by itself once a window frees up.
				</p>
				<ul aria-label="Agents" className="text-muted-foreground text-xs">
					{hold.agents.map((each) => (
						<li key={`${each.agent}:${each.window}`}>
							{each.agent}: {Math.round(each.left * 100)}% left in {each.window}
						</li>
					))}
				</ul>
			</div>
		</ThreadBar>
	);
}
