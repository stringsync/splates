import { makeAssistantDataUI } from "@assistant-ui/react";
import type { TaskRecord } from "@splates/server/board";
import {
	type QueuedCard as Queued,
	type QueuedLane,
	queuedLanesOf,
} from "@splates/server/plans/browser";
import type { ChainStatus } from "@splates/server/queue/browser";
import { type ContextType, type JSX, type ReactNode, useContext } from "react";
import {
	type BranchOutGroup,
	type BranchOutItem,
	BranchOutRail,
} from "./auto-queued-rail";
import { Board, type BoardContext } from "./board";
import { InMessage } from "./card-reply";
import { useQueuedTree } from "./chain-card";
import { FinishedReferences } from "./finished-references";
import { useQuotaReserve } from "./quota-reserve";

/** Renders the tasks or lane(s) an agent queued, with a way back to their conversations. */
export const AgentQueuedUI = makeAssistantDataUI<{ queued: Queued }>({
	name: "queued",
	render: ({ data }) => (
		<InMessage>
			<AgentQueuedCard queued={data.queued} />
		</InMessage>
	),
});

/**
 * The tasks a `splates queue add` command queued, drawn in the work log as the
 * same branch-out rail the agent's `## 🤖 Queued` heading draws, without the
 * heading's `Why:`.
 */
export function QueuedCommandRail({
	tasks,
}: {
	tasks: readonly { id: number; subject: string }[];
}): JSX.Element {
	return (
		<AgentQueuedCard
			queued={{ tasks: tasks.map((task) => ({ ...task, why: "" })) }}
		/>
	);
}

/**
 * What an agent queued on its own, rendered as a branch-out rail with one card
 * per task showing its live status, `Why:` reason, and a link to its
 * conversation. Adjacent lanes share one continuous rail.
 */
export function AgentQueuedCard({ queued }: { queued: Queued }): JSX.Element {
	const lanes = queuedLanesOf(queued);
	if (lanes.length === 1) {
		return <AgentQueuedLaneCard queuedLane={lanes[0] as QueuedLane} />;
	}
	if (lanes.length > 1) {
		return <AgentQueuedLanesCard queuedLanes={lanes} />;
	}
	return (
		<QueuedBranches
			label="auto-queued tasks"
			caption={
				<strong className="font-semibold text-foreground">
					{queued.tasks.length === 1
						? "Auto-queued task"
						: `Auto-queued ${queued.tasks.length} tasks`}
				</strong>
			}
			tasks={queued.tasks}
		/>
	);
}

function AgentQueuedLaneCard({
	queuedLane,
}: {
	queuedLane: QueuedLane;
}): JSX.Element {
	const board = useContext(Board);
	const lane = board.lanes.find((each) => each.id === queuedLane.id) ?? null;
	const name = lane?.name ?? queuedLane.name;
	const todos = board.todos.filter((each) => each.lane === queuedLane.id);
	return (
		<QueuedBranches
			label={`auto-queued lane ${queuedLane.id}`}
			caption={
				<>
					Auto-queued lane{" "}
					<strong className="font-semibold text-foreground">
						{name === "" ? queuedLane.id : name}
					</strong>
				</>
			}
			onBoard={lane === null ? null : () => board.openLane(queuedLane.id)}
			tasks={todos}
			empty="No open tasks left in this lane."
		/>
	);
}

function AgentQueuedLanesCard({
	queuedLanes,
}: {
	queuedLanes: readonly QueuedLane[];
}): JSX.Element {
	const board = useContext(Board);
	const finished = useContext(FinishedReferences);
	const holds = useQuotaReserve();
	const resolved = queuedLanes.map((queuedLane) => {
		const lane = board.lanes.find((each) => each.id === queuedLane.id) ?? null;
		const name = lane?.name ?? queuedLane.name;
		const todos = board.todos.filter((each) => each.lane === queuedLane.id);
		return {
			queuedLane,
			label: name === "" ? `Lane ${queuedLane.id}` : name,
			onBoard: lane === null ? null : () => board.openLane(queuedLane.id),
			todos,
		};
	});
	const ids = resolved.flatMap((entry) => entry.todos.map((todo) => todo.id));
	const { arrivedTask, chainSize, openTree } = useQueuedTree(ids);
	const groups: BranchOutGroup[] = resolved.map((entry) => ({
		key: String(entry.queuedLane.id),
		label: entry.label,
		onBoard: entry.onBoard,
		items: toBranchOutItems(entry.todos, board, finished, holds, arrivedTask),
		empty: "No open tasks left in this lane.",
	}));
	return (
		<BranchOutRail
			label={`auto-queued lanes ${queuedLanes.map((lane) => lane.id).join(",")}`}
			ids={ids}
			caption={
				<strong className="font-semibold text-foreground">
					Auto-queued {queuedLanes.length} lanes
				</strong>
			}
			chainCount={chainSize}
			onOpenChain={openTree}
			groups={groups}
		/>
	);
}

/** A header over the branch-out rail for each task in `tasks`. */
function QueuedBranches({
	label,
	caption,
	onBoard = null,
	tasks,
	empty,
}: {
	label: string;
	caption: ReactNode;
	onBoard?: (() => void) | null;
	tasks: readonly { id: number; subject: string; why?: string }[];
	empty?: string;
}): JSX.Element {
	const board = useContext(Board);
	const finished = useContext(FinishedReferences);
	const holds = useQuotaReserve();
	const ids = tasks.map((task) => task.id);
	const { arrivedTask, chainSize, openTree } = useQueuedTree(ids);
	const items = toBranchOutItems(tasks, board, finished, holds, arrivedTask);
	return (
		<BranchOutRail
			label={label}
			ids={ids}
			caption={caption}
			onBoard={onBoard}
			chainCount={chainSize}
			onOpenChain={openTree}
			items={items}
			empty={empty}
		/>
	);
}

function toBranchOutItems(
	tasks: readonly { id: number; subject: string; why?: string }[],
	board: BoardContext,
	finished: ContextType<typeof FinishedReferences>,
	holds: Readonly<Record<number, unknown>>,
	arrivedTask: number | null,
): BranchOutItem[] {
	return tasks.map((task) => {
		const todo = board.todos.find((each) => each.id === task.id);
		const saved =
			todo === undefined
				? finished.find(
						(each) =>
							each.id === task.id ||
							each.took.some((taken) => taken.id === task.id),
					)
				: undefined;
		const onOpen =
			todo === undefined && saved === undefined
				? null
				: () => {
						const name = todo?.takenBy ?? saved?.task ?? null;
						if (
							board.openQueuedConversation?.(
								task.id,
								name,
								saved?.conversation ?? null,
							)
						) {
							return;
						}
						if (name === null) {
							board.open(task.id);
						} else {
							board.openTask(name);
						}
					};
		const { status, statusLabel } = taskStatus(todo, saved, holds);
		return {
			id: task.id,
			subject: task.subject,
			why: task.why,
			status,
			statusLabel,
			ringed: arrivedTask === task.id,
			onOpen,
		};
	});
}

function taskStatus(
	todo: TaskRecord | undefined,
	saved: { ended: "merged" | "removed" } | undefined,
	holds: Readonly<Record<number, unknown>>,
): { status: ChainStatus | null; statusLabel: string | null } {
	if (todo !== undefined) {
		if (holds[todo.id] !== undefined) {
			return { status: "held", statusLabel: "waiting: quota reserve" };
		}
		if (todo.takenBy !== null) {
			return { status: "running", statusLabel: "running" };
		}
		if (todo.stage === "queued") {
			return { status: "queued", statusLabel: "queued" };
		}
		return { status: "removed", statusLabel: "unqueued" };
	}
	if (saved !== undefined) {
		return {
			status: saved.ended === "merged" ? "merged" : "removed",
			statusLabel: saved.ended === "merged" ? "merged" : "removed",
		};
	}
	return { status: null, statusLabel: null };
}
