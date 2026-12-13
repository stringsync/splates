import { SystemWallClock } from "core/time";
import type { Autopicked } from "../autopick";
import type { Git, GitResult } from "../git";
import type { TimedTest } from "../merge";
import { type ComingConflict, ConflictChecks } from "./conflict-checks";
import { type FileDiff, parseDiff } from "./diff";
import type { FinishedTask } from "./finished";
import type { WorktreeService } from "./worktree-service";

const wallClock = new SystemWallClock();

/**
 * One task, whether or not it is still there. Commands ask the service for
 * one of these and read its status rather than assembling the same handful of
 * existence checks themselves.
 */
export class Worktree {
	constructor(
		private readonly service: WorktreeService,
		private readonly snapshot: WorktreeSnapshot,
	) {}

	/** Latest background prediction, independent of the task's lease. */
	comingConflict(): Promise<ComingConflict | null> {
		return new ConflictChecks(this.service.storage).read(this.task);
	}

	/** Tasks that finished on this repo, newest first. */
	landed(): Promise<FinishedTask[]> {
		return this.service.finished.list();
	}

	/** Extra path globs ignored by overlap checks, beyond default lockfiles. */
	get overlapIgnore(): readonly string[] {
		return this.service.config.overlapIgnore;
	}

	get task(): string {
		return this.snapshot.task;
	}

	get branch(): string {
		return this.snapshot.branch;
	}

	/** Where this task's work lands: its recorded base branch, else trunk. */
	get base(): string {
		return this.snapshot.state?.base ?? this.service.trunk;
	}

	/** The conversation whose agent added the task, or null. */
	get caller(): string | null {
		return this.snapshot.state?.caller ?? null;
	}

	/** The project it changes, or null for a task recorded without one. */
	get scope(): string | null {
		return this.snapshot.state?.scope ?? null;
	}

	get path(): string {
		return this.snapshot.path;
	}

	get state(): TaskState | null {
		return this.snapshot.state;
	}

	get lease(): LeaseState | null {
		return this.snapshot.state?.lease ?? null;
	}

	/** The `splates server` conversation whose agent last took the task, or null. */
	get takenBy(): string | null {
		return this.lease?.conversation ?? null;
	}

	get leaseHeld(): boolean {
		// The pid alone decides. Every splates command is its own short-lived
		// process, so a lease goes stale the moment its command exits, and
		// nothing refreshes the heartbeat while one runs: judged by age, a merge
		// whose test gate outlasts the staleness window could be claimed out
		// from under it. Whatever hostname the lease was written under, its
		// holder runs on this machine, whose name macOS changes with the network.
		const { lease } = this;
		return lease !== null && this.service.ps.alive(lease.pid);
	}

	/**
	 * Where its merge stands before landing, while the merge that wrote it
	 * still runs; null otherwise.
	 */
	get gate(): Gate | null {
		const gate = this.snapshot.state?.gate;
		return gate !== undefined && this.leaseHeld ? gate : null;
	}

	/** When the merge under way was asked for, while it still runs; null otherwise. */
	get mergeSince(): string | null {
		const since = this.snapshot.state?.mergeSince;
		return since !== undefined && this.leaseHeld ? since : null;
	}

	/** The place in line of the merge under way while it waits for the lock, 1 next; null otherwise. */
	get mergePlace(): number | null {
		const place = this.snapshot.state?.mergePlace;
		return place !== undefined && this.leaseHeld ? place : null;
	}

	/** How far the merge under way has got, while it still runs; null otherwise. */
	get mergeSteps(): MergeProgress | null {
		const steps = this.snapshot.state?.mergeSteps;
		return steps !== undefined && this.leaseHeld ? steps : null;
	}

	get leaseStatus(): "held" | "stale" | "none" {
		return !this.lease ? "none" : this.leaseHeld ? "held" : "stale";
	}

	get leaseOurs(): boolean {
		const { ps } = this.service;
		return this.lease?.pid === ps.pid;
	}

	get leaseHeldByOther(): boolean {
		return this.leaseHeld && !this.leaseOurs;
	}

	get mergeAttempts(): number {
		return this.snapshot.state?.mergeAttempts ?? 0;
	}

	/** How many merge attempts a task gets before `merge` stops on `budget_exhausted`. */
	get mergeAttemptLimit(): number {
		return this.service.config.mergeRetryCount;
	}

	get conflictAttempts(): number {
		return this.snapshot.state?.conflictAttempts ?? 0;
	}

	/** How many conflicted rebases a task gets before `merge` stops on `budget_exhausted`. */
	get conflictAttemptLimit(): number {
		return this.service.config.mergeConflictCount;
	}

	/** Whether either budget is spent, so only `retry` lets it merge again. */
	get budgetSpent(): boolean {
		return (
			this.mergeAttempts >= this.mergeAttemptLimit ||
			this.conflictAttempts >= this.conflictAttemptLimit
		);
	}

	get exists(): boolean {
		return this.snapshot.exists;
	}

	get hasBranch(): boolean {
		return this.snapshot.hasBranch;
	}

	get removedAt(): string | null {
		return this.snapshot.removedAt;
	}

	/** The git its branch is read through. */
	get git(): Git {
		return this.snapshot.git;
	}

	get status(): WorktreeStatus {
		const { state, exists, hasBranch, removedAt, corrupt } = this.snapshot;
		if (corrupt) {
			return "unknown";
		}
		if (state) {
			if (!exists) {
				return "orphaned";
			}
			// A merge holds the lease it marked `merging` under, so one whose
			// process died is not merging any more.
			return state.status === "merging" && !this.leaseHeld
				? "working"
				: state.status;
		}
		if (exists) {
			return "unrecorded";
		}
		if (hasBranch) {
			return "stray";
		}
		return removedAt ? "removed" : "absent";
	}

	get gone(): boolean {
		return this.status === "absent" || this.status === "removed";
	}

	/**
	 * Merges changes into the record and writes it. Works on a name that has no
	 * record yet, which is how `add` writes the first one and how `claim`
	 * rebuilds one from a worktree found on disk.
	 */
	async save(changes: Partial<TaskState> = {}): Promise<Worktree> {
		const now = new Date(wallClock.now()).toISOString();
		const state: TaskState = {
			task: this.task,
			branch: this.branch,
			worktree: this.path,
			status: "working",
			lease: null,
			mergeAttempts: 0,
			createdAt: now,
			...(this.snapshot.state ?? {}),
			...changes,
			updatedAt: now,
		};
		await this.service.saveRecord(state);
		return new Worktree(this.service, {
			...this.snapshot,
			state,
			corrupt: false,
		});
	}

	async take(changes: Partial<TaskState> = {}): Promise<Worktree> {
		const { ps } = this.service;
		const conversation = await this.service.conversation();
		const taken = await this.save({
			...changes,
			lease: {
				pid: ps.pid,
				hostname: ps.hostname,
				heartbeatAt: new Date(wallClock.now()).toISOString(),
				...(conversation === undefined ? {} : { conversation }),
			},
		});
		return taken;
	}

	/** Re-reads from disk. `merge` needs this: the record is the truth. */
	reload(): Promise<Worktree> {
		return this.service.find(this.task);
	}

	/**
	 * Removes the directory, the branch, and the record; remembers the name,
	 * and how the task ended.
	 */
	discard(
		ended: "merged" | "removed",
		opts: DiscardOptions = {},
	): Promise<GitResult> {
		return this.service.discard(this, ended, opts);
	}

	/**
	 * Points its base branch at `commit`, in the repository its branch is
	 * in: the main tree's, or its clone's, whose branches are its own.
	 */
	moveBase(commit: string): Promise<GitResult> {
		return this.git.run(this.git.root, "branch", "--force", this.base, commit);
	}

	/**
	 * The ref to measure this branch against: its remote tracking trunk when
	 * one is configured and is at or ahead of the local trunk (as when the
	 * main tree could not fast-forward after a remote landing), else `base`.
	 */
	async baseRef(): Promise<string> {
		const remote = this.service.config.remote;
		if (remote === null || this.base !== this.service.trunk) {
			return this.base;
		}
		const tracking = `refs/remotes/${remote}/${this.base}`;
		return (await this.git.isAncestor(`refs/heads/${this.base}`, tracking))
			? tracking
			: this.base;
	}

	async commitsAhead(): Promise<number | null> {
		return this.git.commitsAhead(
			await this.baseRef(),
			this.state?.mergeStack?.own ?? this.branch,
		);
	}

	/** Files and lines across all its pending work, as `diff` shows it; null without a branch. */
	async size(range?: { onto: string; head: string }): Promise<DiffSize | null> {
		const files = await this.diff(range);
		return (
			files && {
				files: files.length,
				added: files.reduce((sum, file) => sum + file.added, 0),
				removed: files.reduce((sum, file) => sum + file.removed, 0),
			}
		);
	}

	/**
	 * Its committed and uncommitted changes, new files among them, parsed;
	 * null without a branch.
	 */
	async diff(range?: {
		onto: string;
		head: string;
	}): Promise<FileDiff[] | null> {
		// While stacked in a merge batch, the branch sits on top of earlier
		// batch members; measuring `mergeStack.own` keeps the diff to this task.
		const stacked = range === undefined ? this.state?.mergeStack : undefined;
		const diff = await this.git.diff(
			range?.onto ?? (await this.baseRef()),
			range?.head ?? stacked?.own ?? this.branch,
			range === undefined && stacked === undefined && this.exists
				? this.path
				: null,
		);
		return (
			diff &&
			parseDiff(diff.text).map((file) => ({
				...file,
				uncommitted: diff.uncommitted.includes(file.path),
			}))
		);
	}

	/** What this task landed between its tested base and tip. */
	async committedChanges(onto: string, head: string) {
		return {
			changed: (await this.git.changedFiles(onto, head, null)) ?? [],
			commits: (await this.git.commitMessages(onto, head)) ?? undefined,
			size: (await this.size({ onto, head })) ?? undefined,
		};
	}

	/** Committed and uncommitted paths this task touches; null without a branch. */
	async changedFiles(): Promise<string[] | null> {
		const stacked = this.state?.mergeStack;
		return this.git.changedFiles(
			await this.baseRef(),
			stacked?.own ?? this.branch,
			stacked === undefined && this.exists ? this.path : null,
		);
	}

	uncommitted(): Promise<string[]> {
		return this.git.porcelain(this.path);
	}

	/** When its branch's latest commit was made, or null without a branch. */
	committedAt(): Promise<string | null> {
		return this.git.committedAt(this.branch);
	}

	interruptedOps(): Promise<string[]> {
		return this.git.interruptedOps(this.path);
	}
}

export interface DiscardOptions {
	/** The tasks sharing the landing gate, leader first; absent for a solo merge. */
	batch?: string[];
	/**
	 * The `splates server` conversation working on it, when ended from the page
	 * rather than by the agent, whose env names it.
	 */
	conversation?: string;
	/**
	 * The message of each commit a merge lands, read before landing.
	 */
	commits?: string[];
	/** Why it was removed, as `splates remove --reason` gives it. */
	reason?: RemoveReason;
	/**
	 * Whether the queued task it started from goes back to available
	 * rather than the queue, as when the person removes it.
	 */
	unqueue?: boolean;
	/** The commit a merge landed it as. */
	commit?: string;
	/** Repository-relative paths in the diff that passed the merge gate. */
	changed?: string[];
	/** What a merge lands, read before landing. */
	size?: DiffSize;
	/** Each test the merge's passing gate run timed, from its JUnit report. */
	testTimes?: TimedTest[];
	/** How long the merge that lands it queued and ran, up to landing. */
	merge?: MergeTimes;
}

/**
 * How long a landing merge took: waiting its turn for the machine's premerge
 * lock, then the rest of it, the gate, its retests and landing.
 */
export interface MergeTimes {
	queuedMs: number;
	ranMs: number;
}

/** How big a change is, as its diff counts it. */
export interface DiffSize {
	files: number;
	added: number;
	removed: number;
}

/** Why a task can be closed without merging via `splates remove --reason`. */
export const DISCARD_REASONS = [
	"done",
	"nothing",
	"moot",
	"superseded",
] as const;

/** Why a task was closed without merging via `splates remove --reason`. */
export type DiscardReason = (typeof DISCARD_REASONS)[number];

/** True when removing a task with `reason` keeps and unblocks downstream tasks instead of cascading. */
export function keepsDependents(
	reason: RemoveReason | null | undefined,
): boolean {
	return reason === "done" || reason === "nothing";
}

/** Why a task can be removed rather than merged (including historical `redo` and `blocked`). */
export const REMOVE_REASONS = [...DISCARD_REASONS, "redo", "blocked"] as const;

/** Why a task was removed rather than merged. */
export type RemoveReason = (typeof REMOVE_REASONS)[number];

/** The status a task's own record carries. */
type RecordStatus = "working" | "merging";

/** Where a merge stands before it lands, as `TaskState.gate` keeps it. */
export type Gate = "queued" | "running";

/**
 * A step of a merge, in the order a merge takes them: rebasing onto its base
 * and squashing, running the checks that come before the line, waiting its
 * turn for the premerge lock, running the premerge, landing on the base, and
 * finishing up, its worktree removed.
 */
export type MergeStep =
	| "rebase"
	| "check"
	| "wait"
	| "test"
	| "land"
	| "finish";

/** Every step a merge may take, in order, for a page to list those to come. */
export const MERGE_STEPS: readonly MergeStep[] = [
	"rebase",
	"check",
	"wait",
	"test",
	"land",
	"finish",
];

/** A phase the premerge timed while it runs, from its `SPLATES_GATE_PHASES` lines. */
export interface LivePhase {
	phase: string;
	/** When it started; absent for a command that times its phases only once they end. */
	at?: string;
	/** How long it took, once it ended. */
	ms?: number;
	/** The phase it runs inside of, beside its siblings. */
	within?: string;
}

/** How far the merge under way has got, as `TaskState.mergeSteps` keeps it. */
export interface MergeProgress {
	/**
	 * Each step it reached, in order, with when it began; the last runs now.
	 * A step that runs a command names the file it prints to, `output`. A
	 * premerge run in another merge's batch, which split before it landed,
	 * is `dissolved`: the branch's own turn was still to come.
	 */
	steps: {
		step: MergeStep;
		at: string;
		output?: string;
		dissolved?: true;
	}[];
	/** The premerge's phases so far, while it tests. */
	phases?: LivePhase[];
}

/** What a task's record stores about who is driving it. */
interface LeaseState {
	pid: number;
	hostname: string;
	heartbeatAt: string;
	/**
	 * The `splates server` conversation whose agent took it, or its caller's for a
	 * subagent; absent for an agent outside the page, and in older records.
	 */
	conversation?: string;
}

/**
 * A hand-over to a person from before `splates escalate` was retired, which
 * old records still carry for the Stats page.
 */
interface Escalation {
	reason: string;
	at: string;
	/**
	 * Whether it was handed over to be approved rather than to answer
	 * questions; the reason then says what to look at.
	 */
	// Records from before reviews were a state hold the number of the
	// question that asked, `"4"`.
	review?: true | string;
	/**
	 * When `claim` took the task back up, ending the wait on a person; absent
	 * while it waits, and in records from before it was kept.
	 */
	resumedAt?: string;
}

/** Why a merge failed, as `merge` refuses it. */
export type MergeFailure =
	| "conflict"
	| "tests_failed"
	| "checks_failed"
	| "merge_failed";

/** A test the gate named as failing, and what it said, as far as the runner printed. */
export interface FailedTest {
	name: string;
	message: string;
	/** The test file, when the runner located it. */
	file?: string;
}

/** One time `merge` turned a task away, and what it said of why. */
export interface GateFailure {
	reason: MergeFailure | "budget_exhausted";
	at: string;
	/** The files the rebase conflicted in, for a conflict. */
	files?: string[];
	/** What git said, for a conflict that named no file: why the rebase failed. */
	output?: string;
	/** The tests the gate named as failing, for `tests_failed`. */
	tests?: string[];
	/** Those tests with what each said, for `tests_failed`. Absent in old records. */
	failures?: FailedTest[];
	/** What git said, for `merge_failed`. */
	error?: string;
	/** The base commit the gate ran on, for `tests_failed`. Absent in old records. */
	rebasedOnto?: string;
	/** Whether the failure spent a merge attempt, for `tests_failed`. Absent in old records. */
	charged?: boolean;
}

export interface TaskState {
	/** Its number, which it shares with the queued task it started from; absent until first saved. */
	id?: number;
	task: string;
	branch: string;
	worktree: string;
	/** The branch this task lands on. Absent in old records: trunk. */
	base?: string;
	/** The project of `splates.config.ts` it changes. Absent in old records. */
	scope?: string;
	status: RecordStatus;
	lease: LeaseState | null;
	mergeAttempts: number;
	/**
	 * Conflicted rebases since the last `retry`, spent from their own
	 * budget instead of `mergeAttempts`. Absent in old records: none.
	 */
	conflictAttempts?: number;
	/**
	 * How many merges failed in all, those before a `retry` gave the
	 * attempts back too. Absent in old records: none counted yet.
	 */
	mergeFailures?: number;
	/** `mergeFailures` by why each failed. Absent in old records. */
	mergeFailuresBy?: Partial<Record<MergeFailure, number>>;
	/**
	 * Each time the gate turned it away, oldest first, with what it named:
	 * every failed merge, and each refusal once its attempts ran out. Absent in
	 * old records.
	 */
	gateFailures?: GateFailure[];
	/** How many times `splates retry` granted it more attempts. Absent in old records. */
	retries?: number;
	/**
	 * Where a merge under way stands before it lands: waiting its turn for the
	 * machine's premerge lock, or holding it to test. Absent otherwise.
	 */
	gate?: Gate;
	/** When the merge under way was asked for, its wait for the lock included. Absent otherwise. */
	mergeSince?: string;
	/** Its place in line for the lock while it waits, 1 being next. Absent otherwise. */
	mergePlace?: number;
	/** The steps the merge under way has taken, and its premerge's phases. Absent otherwise. */
	mergeSteps?: MergeProgress;
	/**
	 * While a batch has the branch on its stack: `head` there, and `own`, its
	 * head on the base alone, which a merge cut off meanwhile puts it back on.
	 * Absent otherwise.
	 */
	mergeStack?: { own: string; head: string };
	createdAt: string;
	updatedAt: string;
	escalations?: Escalation[];
	/**
	 * The agent `splates server` handed the task to, for it to start.
	 */
	dispatch?: Dispatched;
	/**
	 * The `splates server` conversation whose agent added the task, which the page
	 * nests it under. Absent for one added outside a conversation, or before
	 * tasks remembered it.
	 */
	caller?: string;
	// What records from when tasks ran on remote workers may still hold: the
	// worker of a task's clone, the clones it left on others, and what was
	// pushed from them. Read with the rest, never acted on.
	machine?: string;
	stranded?: unknown[];
	rescued?: unknown[];
	/** The last Autopick for it, beside what it was queued as; for reading only. */
	autoPick?: Autopicked;
	/** Whether an agent queued it on its own, read from its queued record; never written back. */
	autoQueued?: true;
}

/**
 * The agent `splates server` handed a task to, as its queue starts each. `splates server` starts the agent in
 * the task's tree and writes down the conversation it started, so it starts
 * once.
 */
export interface Dispatched {
	agent: string;
	/** The model to pick, by the session's model setting; absent, the agent's own. */
	model?: string;
	/** The thinking level, by the session's thought_level setting; absent, the agent's own. */
	effort?: string;
	/** What the agent is told beyond claiming the task. */
	prompt?: string;
	/** The conversation `splates server` started, once it has. */
	conversation?: string;
	/**
	 * The conversation `splates server`'s queue held for the queued task,
	 * which takes the task rather than a new one; absent for none.
	 */
	held?: string;
	// Set from dispatch, so the task reads as handed over rather than an
	// external agent's.
	/** Whether the postCheckout hook is still readying the tree; `splates server` starts the agent once it is not. */
	pending?: true;
}

/**
 * Everything a name can turn out to be. The record's own status when the
 * task is intact, and otherwise the way in which it is not.
 */
type WorktreeStatus =
	| RecordStatus
	| "absent" // nothing under this name, and no memory of one
	| "removed" // discarded earlier; still remembered
	| "orphaned" // a record whose directory is gone
	| "stray" // a leftover branch, with no directory or record
	| "unrecorded" // a directory with no record
	| "unknown"; // a record that would not parse

/** What the service found on disk. */
interface WorktreeSnapshot {
	task: string;
	branch: string;
	path: string;
	state: TaskState | null;
	exists: boolean;
	hasBranch: boolean;
	removedAt: string | null;
	corrupt: boolean;
	/** As `Worktree.git`. */
	git: Git;
}
