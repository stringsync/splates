import { color, type Logger } from "core/log";
import type {
	DeferralDestination,
	ElsewhereBlocker,
	Task,
	Tasks,
} from "../board";
import { deferralProblem, elsewhereName } from "../board";
import type { Creds, ReapedCred } from "../creds";
import { fail } from "../exit";
import { pushedLine, type TaskBranches } from "../merge";
import { goalLine } from "../plans";
import { freedLine, type Slots } from "../ports";
import { QueueMoves, queueOrder } from "../queue";
import type { WorktreeService } from "./worktree-service";

interface DeferOptions {
	/** Discard the tree even when another agent holds its lease. */
	force?: boolean;
	/** The `splates server` conversation working on it, when deferred from the page. */
	conversation?: string;
	/** Why the work was set aside. */
	why?: string;
	/** Local tasks that must merge before this task starts again. */
	blockedBy?: number[];
	/** Tasks in other projects that must merge before this task starts again. */
	blockedElsewhere?: ElsewhereBlocker[];
	/** Rewrites the board task's detail for whoever takes it next. */
	detail?: string;
	/** Explicit destination: `"queue"` (back of queue) or `"board"` (unqueued). */
	destination?: DeferralDestination;
	/** Whether `--why` is required (true for CLI, false for UI-triggered defer). */
	requireWhy?: boolean;
}

export interface DeferResult {
	released: { id: number; subject: string }[];
	reapedCreds: ReapedCred[];
	destination: DeferralDestination;
	fallback: boolean;
}

/**
 * Sets a started task aside: discards its worktree and branch, keeps its
 * handoff notes on the board task (creating one from `SPLATES.md` if it did
 * not start from a board task), and returns it either to the back of the queue
 * or unqueued on the board.
 *
 * When returning to the queue with no blockers and nothing else waiting in the
 * queue, automatically falls back to returning the task to the board unqueued
 * so a free worker does not immediately pick it up in a loop.
 */
export async function defer(
	{
		service,
		log,
		tasks: queue,
		slots,
		branches,
		creds,
	}: {
		service: WorktreeService;
		log: Logger;
		tasks: Tasks;
		slots: Slots;
		branches: TaskBranches;
		creds?: Creds;
	},
	task: string,
	{
		force = false,
		conversation,
		why = "",
		blockedBy = [],
		blockedElsewhere = [],
		detail,
		destination,
		requireWhy = true,
	}: DeferOptions = {},
): Promise<DeferResult> {
	const hasNamedBlockers = blockedBy.length + blockedElsewhere.length > 0;
	const requested: DeferralDestination | undefined =
		destination ?? (hasNamedBlockers ? "queue" : undefined);
	const problem = deferralProblem(
		{ why, blockedBy, blockedElsewhere, destination: requested },
		{ requireWhy },
	);
	if (problem !== null) {
		fail("usage", problem, { task });
	}
	const worktree = await service.find(task);
	if (worktree.gone) {
		const removed = worktree.status === "removed";
		fail(
			removed ? "already_removed" : "not_found",
			removed
				? `'${task}' was already removed (${worktree.removedAt}), nothing left to defer`
				: `no worktree, branch or state file named '${task}', so it never existed here`,
			{ task },
		);
	}
	if (worktree.leaseHeldByOther) {
		if (!force) {
			fail(
				"lease_held",
				`'${task}' is held by pid ${worktree.lease?.pid} on ${worktree.lease?.hostname}: another agent is driving this tree. Leave it to that agent, or ask the user, who can pass --force to defer it anyway`,
				{ task, lease: worktree.lease },
			);
		}
		log.error(
			color.yellow(
				`splates: --force deferring a tree held by pid ${worktree.lease?.pid}`,
			),
		);
	}
	for (const id of blockedBy) {
		await queue.find(id);
	}

	// Counted before the branch goes, so the report can say what was lost.
	const unlanded = worktree.hasBranch ? await worktree.commitsAhead() : 0;
	const plan = await service.finalPlan(worktree);

	// Recorded before the tree goes, so a blocker that is refused loses nothing.
	let held: Task | null = null;
	const holding = await queue.takenBy(task);
	if (holding.length === 0) {
		held = await queue.add(goalLine(plan) ?? task, task, {
			slug: task,
			text: detail ?? plan,
		});
		holding.push(held);
	}

	const hasAnyBlockers =
		hasNamedBlockers ||
		holding.some(
			(each) => each.blockedBy.length > 0 || each.blockedElsewhere.length > 0,
		);
	const allStates = (await queue.all()).map((each) => each.state);
	const holdingIds = new Set(holding.map((each) => each.id));
	const otherQueued = queueOrder(allStates).filter(
		(each) => !holdingIds.has(each.id),
	);
	const fallback =
		requested === "queue" && !hasAnyBlockers && otherQueued.length === 0;
	const actualDestination: DeferralDestination = fallback
		? "board"
		: (requested as DeferralDestination);

	const note =
		detail !== undefined && detail.trim() !== "" ? detail : undefined;
	for (const each of holding) {
		const fallbackPlan =
			each !== held && note === undefined && each.text.trim() === ""
				? plan
				: undefined;
		await each.defer(
			{
				why,
				blockedBy,
				blockedElsewhere,
				destination: actualDestination,
				...(fallback ? { fallback: true as const } : {}),
			},
			{
				task,
				conversation:
					conversation ?? worktree.state?.dispatch?.conversation ?? undefined,
				detail: each === held ? undefined : (note ?? fallbackPlan),
			},
		);
	}

	const freed = await slots.release(worktree.path);
	const discarded = await worktree.discard("removed", {
		conversation,
		reason: "blocked",
		unqueue: actualDestination === "board",
	});
	if (discarded.code !== 0) {
		fail("usage", `deferring '${task}' failed: ${discarded.stderr}`, {
			task,
		});
	}

	// Settle board tasks right after discard, before remote branch cleanup that
	// could be interrupted and leave them soft-locked as taken.
	const taken = await queue.takenBy(task);
	const released = [...taken, ...(held === null ? [] : [held])];
	const moves = new QueueMoves(queue);
	for (const each of released) {
		if (actualDestination === "queue") {
			await each.release({ queue: true });
			await moves.moveToBack(each.id);
		} else {
			await each.release({ unqueue: true });
		}
	}

	const deleted = pushedLine(await branches.delete(task), "deleted");
	const reapedCreds =
		creds === undefined ? [] : await creds.reapTask(task, "task_removed");

	const lines = [
		`${color.green("deferred")} ${task}`,
		`  worktree: ${worktree.exists ? worktree.path : "already gone"}`,
		`  branch:   ${worktree.hasBranch ? worktree.branch : "already gone"}`,
		`  state:    ${worktree.state ? "removed" : "already gone"}`,
	];
	if (unlanded) {
		lines.push(
			color.yellow(
				`  discarded ${unlanded} commit(s) that were never on ${worktree.base}`,
			),
		);
	}
	if (freed !== null) {
		lines.push(`  slot:     ${freedLine(freed)}`);
	}
	if (deleted !== null) {
		lines.push(deleted);
	}
	for (const each of released) {
		const prefix =
			each === held
				? `  task ${each.id} holds the deferred work`
				: `  task ${each.id}`;
		if (fallback) {
			lines.push(
				`${prefix}, returned to the board (queue was empty, so it was not re-queued): ${each.subject}`,
			);
		} else if (actualDestination === "board") {
			lines.push(
				`${prefix}, returned to the board (unqueued): ${each.subject}`,
			);
		} else if (hasAnyBlockers) {
			lines.push(`${prefix}, queued until its blockers land: ${each.subject}`);
		} else {
			lines.push(`${prefix}, moved to the back of the queue: ${each.subject}`);
		}
	}
	lines.push(...blockedBy.map((id) => `  waits on: task ${id} merging`));
	lines.push(
		...blockedElsewhere.map(
			(each) => `  waits on: ${elsewhereName(each)} merging`,
		),
	);
	log.info(lines.join("\n"));
	return {
		released: released.map(({ id, subject }) => ({ id, subject })),
		reapedCreds,
		destination: actualDestination,
		fallback,
	};
}
