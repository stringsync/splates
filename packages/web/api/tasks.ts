import type { MergeEstimates, QuarantinedTest } from "@splates/server/merge";
import type { Landed, PeriodId, Stats } from "@splates/server/stats/browser";
import type { FileDiff } from "@splates/server/tasks";
import { ApiError, answered, scoped, send, sendJson } from "./api-error";

/**
 * The files and directories (ending in `/`) a task's tree holds, or the main
 * tree's for none: what `@` offers.
 */
export async function paths(task = ""): Promise<string[]> {
	const response = await answered(
		scoped(`/api/paths?${new URLSearchParams({ task })}`),
	);
	if (!response.ok) {
		throw new ApiError("error", `/api/paths: ${response.status}`);
	}
	return (await response.json()) as string[];
}

/** What `task` changed against its base, uncommitted edits included. */
export async function taskDiff(task: string): Promise<FileDiff[]> {
	const response = await answered(
		scoped(`/api/tasks/${encodeURIComponent(task)}/diff`),
	);
	if (!response.ok) {
		throw new ApiError("error", `${task}'s diff: ${response.status}`);
	}
	return (await response.json()) as FileDiff[];
}

/** What the landed commit `sha` changed against its parent. */
export async function commitDiff(sha: string): Promise<FileDiff[]> {
	const response = await answered(
		scoped(`/api/commits/${encodeURIComponent(sha)}/diff`),
	);
	if (!response.ok) {
		throw new ApiError("error", `${sha}'s diff: ${response.status}`);
	}
	return (await response.json()) as FileDiff[];
}

/** How long each step and premerge phase of a merge usually takes here. */
export async function mergeEstimates(): Promise<MergeEstimates> {
	const response = await answered(scoped("/api/merge-estimates"));
	if (!response.ok) {
		throw new ApiError("error", `/api/merge-estimates: ${response.status}`);
	}
	return (await response.json()) as MergeEstimates;
}

/** The tests whose failures no longer refuse a merge here, because they keep flaking. */
export async function quarantined(): Promise<QuarantinedTest[]> {
	const response = await answered(scoped("/api/quarantined"));
	if (!response.ok) {
		throw new ApiError("error", `/api/quarantined: ${response.status}`);
	}
	return (await response.json()) as QuarantinedTest[];
}

/**
 * How `task` went once it merged, or was removed, beside its project's week
 * before; null when it never ended that way here.
 */
export async function taskOutcome(
	task: string,
	ended: "merged" | "removed" = "merged",
	project?: string | null,
): Promise<Landed | null> {
	const response = await answered(
		scoped(
			`/api/tasks/${encodeURIComponent(task)}/outcome${ended === "removed" ? "?ended=removed" : ""}`,
			project,
		),
	);
	if (!response.ok) {
		throw new ApiError("error", `${task}'s outcome: ${response.status}`);
	}
	return (await response.json()) as Landed | null;
}

/**
 * Gives `task`, once it spent its merge attempts, another round of them, as
 * `splates retry` does.
 */
export async function retryTask(task: string): Promise<void> {
	await send(`/api/tasks/${encodeURIComponent(task)}/retry`, {});
}

/** Moves `task`'s merge, waiting for the premerge lock, to the front of the line. */
export async function bumpMerge(task: string): Promise<void> {
	await send(`/api/tasks/${encodeURIComponent(task)}/bump`, {});
}

/**
 * `splates remove` for `task`, past any lease, stopping each conversation in
 * its tree and moving it to the main tree.
 */
export async function removeTask(
	task: string,
	project?: string,
): Promise<void> {
	await send(scoped(`/api/tasks/${encodeURIComponent(task)}`, project), {
		method: "DELETE",
	});
}

export interface DeferTaskResult {
	task: string;
	destination: "queue" | "board";
	fallback: boolean;
	released: { id: number; subject: string }[];
}

/**
 * Defers `task` immediately from the page: stops any active agent, discards
 * the worktree, returns the board task to queue (with empty-queue fallback) or
 * board, and optionally archives the conversation.
 */
export async function deferTask(
	task: string,
	body: {
		destination: "queue" | "board";
		conversation?: string;
		why?: string;
		archive?: boolean;
	},
	project?: string,
): Promise<DeferTaskResult> {
	return (await sendJson(
		scoped(`/api/tasks/${encodeURIComponent(task)}/defer`, project),
		"POST",
		body,
	)) as DeferTaskResult;
}

/**
 * How tasks ended across every project, summed for the Stats page over
 * `period`, narrowed to the main tree `project` when given.
 */
export async function stats(
	period: PeriodId,
	project?: string,
): Promise<Stats> {
	const path = `/api/stats?period=${period}${project === undefined ? "" : `&project=${encodeURIComponent(project)}`}`;
	const response = await answered(path);
	if (!response.ok) {
		throw new ApiError("error", `${path}: ${response.status}`);
	}
	return (await response.json()) as Stats;
}

/**
 * Opens `path` in `editor` on this machine, inside the tree it belongs to,
 * at `line` when there is one.
 */
export async function openFile(
	editor: string,
	path: string,
	line: number | null,
): Promise<void> {
	await sendJson("/api/open", "POST", { editor, path, line });
}
