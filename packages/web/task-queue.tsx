import { age } from "@splates/server/age";
import type { ReserveHold } from "@splates/server/autopick/browser";
import type { TaskRecord } from "@splates/server/board";
import type { SlotsSnapshot } from "@splates/server/slots";
import { type JSX, type ReactNode, useContext, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { AgentQueuedMark } from "./agent-queued-mark";
import { blockedQueue, upNext, useUndoQueued } from "./blocked-fix";
import { Board } from "./board";
import { Card } from "./card";
import { QueueColumn } from "./queue-column";
import { QueueEmpty } from "./queue-rows";
import { ReserveLine, useQuotaReserve } from "./quota-reserve";

/** Lists the queued tasks that can start, in start order. Pass `shown` to filter what is listed. */
export function QueuedColumn({
	shown = () => true,
	staleness,
	queueError = null,
	slots,
}: {
	/** Which of the queue to list. */
	shown?: (todo: TaskRecord) => boolean;
	staleness: number;
	/** Why the queue failed to check on its last sweep; null while healthy. */
	queueError?: string | null;
	/** Machine-wide soft agent slot state, when available. */
	slots?: SlotsSnapshot | undefined;
}): JSX.Element {
	const { todos } = useContext(Board);
	const holds = useQuotaReserve();
	const queued = upNext(todos).filter(shown);
	const slotsFull = slots !== undefined && slots.active >= slots.effectiveLimit;
	return (
		<QueueColumn
			title="Queued"
			why="Permanent column: queued tasks free to start, next first. A card arrives when you queue its task, and leaves when an agent starts it or you press Unqueue."
			count={queued.length}
		>
			{queued.length === 0 ? (
				<QueueEmpty>Nothing queued</QueueEmpty>
			) : (
				<ol aria-label="queued tasks" className="flex flex-col gap-1.5">
					{queued.map((todo) => {
						return (
							<li key={todo.id}>
								<Card
									todo={todo}
									staleness={staleness}
									listed
									detail={
										<>
											{queueError !== null && (
												<p
													role="alert"
													title={`Queue error: ${queueError}`}
													className="w-full truncate text-destructive text-xs"
												>
													Queue error: {queueError}
												</p>
											)}
											<AgentQueuedMark todo={todo} />
											{holds[todo.id] !== undefined ? (
												<ReserveLine hold={holds[todo.id] as ReserveHold} />
											) : slotsFull ? (
												<span className="font-medium text-blue-600 tabular-nums dark:text-blue-400">
													slots full ({slots.active}/{slots.effectiveLimit})
												</span>
											) : (
												waited(todo)
											)}
										</>
									}
								/>
							</li>
						);
					})}
				</ol>
			)}
		</QueueColumn>
	);
}

/** Lists the queued tasks stuck until the person acts, with the fix on actionable cards. */
export function BlockedColumn({
	shown = () => true,
	staleness,
}: {
	/** Which of the blocked to list; blockers are still read from every todo. */
	shown?: (todo: TaskRecord) => boolean;
	staleness: number;
}): JSX.Element {
	const { todos, refuseTodo } = useContext(Board);
	const blocked = blockedQueue(todos).filter(shown);
	const undo = useUndoQueued();
	// What the last fix queued, for Undo, since its card has left this column.
	const [done, setDone] = useState<{ for: number; ids: number[] } | null>(null);
	return (
		<QueueColumn
			title="Blocked"
			why="Permanent column: queued tasks that cannot start yet. A card leaves on its own once what holds it clears, or when you press Unqueue."
			count={blocked.length}
		>
			{done !== null && (
				<p className="flex items-center gap-2 px-1.5 text-muted-foreground text-xs">
					<span className="min-w-0 flex-1 truncate">
						Queued {done.ids.map((id) => `#${id}`).join(", ")} for #{done.for}
					</span>
					<Button
						size="xs"
						variant="ghost"
						onClick={() => {
							void undo(done.ids).then(
								() => setDone(null),
								(error: unknown) => refuseTodo(done.for, "Not undone", error),
							);
						}}
					>
						Undo
					</Button>
				</p>
			)}
			{blocked.length === 0 ? (
				<QueueEmpty>Nothing blocked</QueueEmpty>
			) : (
				<ul aria-label="blocked tasks" className="flex flex-col gap-1.5">
					{blocked.map((todo) => (
						<li key={todo.id}>
							<Card
								todo={todo}
								staleness={staleness}
								listed
								onFixed={(ids) => setDone({ for: todo.id, ids })}
							/>
						</li>
					))}
				</ul>
			)}
		</QueueColumn>
	);
}

/** How long a card has waited in the queue. */
function waited(todo: TaskRecord): ReactNode {
	return todo.queuedAt === undefined ? undefined : (
		<span title="How long it has waited in the queue">
			<span className="sr-only">Waiting: </span>
			{age(todo.queuedAt)}
		</span>
	);
}
