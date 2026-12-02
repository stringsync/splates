import type {
	ElsewhereBlocker,
	ElsewhereBlockerNow,
} from "./elsewhere-standing";
import type { GoneBlocker, TaskRecord } from "./task";

/** Where a deferred task was sent: back to the queue or back to the board unqueued. */
export type DeferralDestination = "queue" | "board";

/**
 * Why a task's work was set aside and what it waits on, as the agent or person
 * that deferred it said: read it to tell the person what stopped the work, and
 * to start it again from there. Pass it with the board to
 * `deferralBlockers` for where each blocker stands now.
 */
export interface Deferral {
	/** What the agent or person found that stops or pauses the work; may be empty when deferred from the page without a note. */
	why: string;
	/** When it was deferred. */
	at: string;
	/** The started task deferred, whose worktree went. */
	task: string;
	/** The `splates server` conversation it was deferred from; absent for none known. */
	conversation?: string;
	/**
	 * The tasks it waits on to merge, with their subjects when it was
	 * deferred, those of another project with its main tree.
	 */
	tasks: GoneBlocker[];
	/**
	 * Where the deferral sent the task: `queue` (behind its blockers or at the
	 * back of the queue) or `board` (unqueued on the board). Absent on older
	 * records, which were always queued behind blockers.
	 */
	destination?: DeferralDestination;
	/**
	 * Set when `--queue` was asked without blockers on an empty queue and fell
	 * back to the board so a free worker would not immediately pick it up in a
	 * loop.
	 */
	fallback?: true;
}

/** What a deferral names, before it is recorded. */
export interface DeferralAsk {
	why: string;
	blockedBy: number[];
	/** The tasks of other projects it waits on to merge; none when absent. */
	blockedElsewhere?: ElsewhereBlocker[];
	/** Where the task should go; required when no blocker is named, defaults to `queue` when blockers are named. */
	destination?: DeferralDestination;
	/** Set when `--queue` fell back to the board because nothing else was queued. */
	fallback?: true;
}

/** Where one blocker a deferral named stands now. */
export interface DeferralBlocker {
	kind: "task";
	id: number;
	subject: string;
	status: TaskBlockerStatus;
	/** The other project's main tree and slug, for a task there; absent for one here. */
	project?: string;
	slug?: string;
}

/**
 * A task blocker's stage on the board, `working` once taken; `merged` once
 * it landed; `removed` once it left the board without merging; `unlinked`
 * when the person let the deferred task stop waiting on it; `unknown` for
 * one of another project that cannot be read.
 */
export type TaskBlockerStatus =
	| "available"
	| "queued"
	| "working"
	| "merged"
	| "removed"
	| "unlinked"
	| "unknown";

/** Whether a blocker no longer holds the work back. */
export function cleared(blocker: DeferralBlocker): boolean {
	return !["available", "queued", "working", "unknown"].includes(
		blocker.status,
	);
}

/**
 * Each blocker `task`'s deferral named, with where it stands now among the
 * tasks on the board, `board`, and for one of another project, among
 * `elsewhere`, its blockers there as `ElsewhereStanding.of` reads them; empty for a
 * task never deferred.
 */
export function deferralBlockers(
	task: TaskRecord,
	board: readonly TaskRecord[],
	elsewhere: readonly ElsewhereBlockerNow[] = [],
): DeferralBlocker[] {
	const deferred = task.deferred;
	if (deferred === undefined) {
		return [];
	}
	const landed = new Set((task.blockersLanded ?? []).map(({ id }) => id));
	const taskStatus = (id: number): TaskBlockerStatus => {
		if (landed.has(id)) {
			return "merged";
		}
		const other = board.find((each) => each.id === id);
		if (other === undefined) {
			return "removed";
		}
		if (!task.blockedBy.includes(id)) {
			return "unlinked";
		}
		return other.takenBy !== null || other.stage === "running"
			? "working"
			: other.stage;
	};
	return deferred.tasks.map(({ id, subject, project }): DeferralBlocker => {
		if (project === undefined) {
			return { kind: "task", id, subject, status: taskStatus(id) };
		}
		const now = elsewhere.find(
			(each) => each.project === project && each.id === id,
		);
		const linked = (task.blockedElsewhere ?? []).find(
			(each) => each.project === project && each.id === id,
		);
		// Unread, what its record says it came to.
		const status: TaskBlockerStatus =
			linked === undefined
				? "unlinked"
				: (now?.status ??
					(linked.landed !== undefined
						? "merged"
						: linked.lost
							? "removed"
							: "unknown"));
		return {
			kind: "task",
			id,
			subject,
			project,
			...(now === undefined ? {} : { slug: now.slug }),
			status,
		};
	});
}

/**
 * Refuses a deferral that says no why (when required) or neither names a
 * blocker nor picks a destination (`--queue` or `--board`).
 */
export function deferralProblem(
	ask: Partial<DeferralAsk>,
	{ requireWhy = true }: { requireWhy?: boolean } = {},
): string | null {
	const missing: string[] = [];
	if (requireWhy && (ask.why ?? "").trim() === "") {
		missing.push(
			'say why it was set aside with --why "<what stops or pauses the work, in a sentence or two>"',
		);
	}
	const named =
		(ask.blockedBy ?? []).length + (ask.blockedElsewhere ?? []).length;
	if (named === 0 && ask.destination === undefined) {
		missing.push(
			"say where to put it with --queue (back of the queue) or --board (unqueued on the board), or name a blocker with --blocked-by <task number> (or <project>#<number>)",
		);
	}
	if (missing.length === 0) {
		return null;
	}
	return `\`splates defer\` has to ${missing.join(", and ")}. Add --detail "<text>" to rewrite the task's detail for whoever takes it next`;
}
