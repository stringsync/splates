import { color, type Logger } from "core/log";
import type { Tasks } from "../board";
import type { Creds, ReapedCred } from "../creds";
import { fail } from "../exit";
import { pushedLine, type TaskBranches } from "../merge";
import { freedLine, type Slots } from "../ports";
import {
	DISCARD_REASONS,
	type DiscardReason,
	keepsDependents,
	type RemoveReason,
} from "./worktree";
import type { WorktreeService } from "./worktree-service";

interface RemoveOptions {
	/** Discard the tree even when another agent holds its lease. */
	force?: boolean;
	/** The `splates server` conversation working on it, when removed from the page. */
	conversation?: string;
	/** Why, kept in its outcome for the Stats page. */
	reason?: RemoveReason | string;
}

/**
 * Discards a whole task: `git worktree remove` plus the branch, the record,
 * and every board task it took.
 *
 * Throwing a task away is strictly for work that is no longer needed; to set
 * work aside and return it to the queue or board, use `defer`.
 */
export async function remove(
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
	{ force = false, conversation, reason }: RemoveOptions = {},
): Promise<{
	released: { id: number; subject: string }[];
	reapedCreds: ReapedCred[];
}> {
	const checkedReason = checkDiscardReason(task, reason);
	const worktree = await service.find(task);

	if (worktree.gone) {
		const removed = worktree.status === "removed";
		fail(
			removed ? "already_removed" : "not_found",
			removed
				? `'${task}' was already removed (${worktree.removedAt}), nothing left to remove`
				: `no worktree, branch or state file named '${task}', so it never existed here`,
			{ task },
		);
	}

	if (worktree.leaseHeldByOther) {
		if (!force) {
			fail(
				"lease_held",
				`'${task}' is held by pid ${worktree.lease?.pid} on ${worktree.lease?.hostname}: another agent is driving this tree. Leave it to that agent, or ask the user, who can pass --force to discard it anyway`,
				{ task, lease: worktree.lease },
			);
		}
		log.error(
			color.yellow(
				`splates: --force discarding a tree held by pid ${worktree.lease?.pid}`,
			),
		);
	}

	// Counted before the branch goes, so the report can say what was lost.
	const unlanded = worktree.hasBranch ? await worktree.commitsAhead() : 0;

	const freed = await slots.release(worktree.path);
	const discarded = await worktree.discard("removed", {
		conversation,
		reason: checkedReason,
		unqueue: true,
	});
	if (discarded.code !== 0) {
		fail("usage", `discarding '${task}' failed: ${discarded.stderr}`, {
			task,
		});
	}

	// Settle board tasks right after discard, before remote branch cleanup that
	// could be interrupted and leave them soft-locked as taken.
	const taken = await queue.takenBy(task);
	const keepDependents = keepsDependents(checkedReason);
	for (const each of taken) {
		await each.remove(undefined, { keepDependents });
	}
	await queue.endLanes(
		taken.flatMap(({ lane }) => (lane === null ? [] : [lane])),
	);

	const deleted = pushedLine(await branches.delete(task), "deleted");
	const reapedCreds =
		creds === undefined ? [] : await creds.reapTask(task, "task_removed");

	const lines = [
		`${color.green("removed")} ${task}`,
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
	log.info(lines.join("\n"));
	return {
		released: [],
		reapedCreds,
	};
}

/** Validates `--reason` on `remove`, pointing `blocked` and `redo` to `splates defer`. */
function checkDiscardReason(
	task: string,
	reason: string | undefined,
): DiscardReason | undefined {
	if (reason === undefined) {
		return undefined;
	}
	if (reason === "blocked") {
		fail(
			"usage",
			`\`splates remove --reason blocked\` moved to \`splates defer ${task} --blocked-by <id> --why "<reason>"\``,
			{ task, value: reason },
		);
	}
	if (reason === "redo") {
		fail(
			"usage",
			`\`splates remove --reason redo\` was removed: use \`splates defer ${task} --queue --why "<reason>"\` (or \`--board\`) to set work aside and redo it later, or \`splates remove ${task} --reason moot\` to discard it`,
			{ task, value: reason },
		);
	}
	if (!(DISCARD_REASONS as readonly string[]).includes(reason)) {
		fail(
			"usage",
			`invalid --reason '${reason}': use ${DISCARD_REASONS.join(", ")}`,
			{ task, value: reason },
		);
	}
	return reason as DiscardReason;
}
