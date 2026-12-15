import { basename } from "node:path";
import { SystemWallClock } from "core/time";
import type { Attachment, Attachments } from "../artifacts";
import type { Autopicked } from "../autopick";
import { fail } from "../exit";
import type { AgentPick } from "../models";
import type { Deferral, DeferralAsk } from "./deferral";
import { ElsewhereLinks } from "./elsewhere-links";
import { type ElsewhereBlocker, sameBlocker } from "./elsewhere-standing";
import type { ChainRoot, QueuedBy } from "./queued-by";
import type { Tasks } from "./tasks";

const wallClock = new SystemWallClock();

export type { ChainRoot, QueuedBy };

/**
 * One numbered task on the board: read its words and links, and take,
 * update, defer or remove it. Get one from `Tasks`.
 */
export class Task {
	// Kept under the shared `.git`, which every worktree reads.
	constructor(
		private readonly tasks: Tasks,
		readonly state: TaskRecord,
	) {}

	get id(): number {
		return this.state.id;
	}

	get subject(): string {
		return this.state.subject;
	}

	get text(): string {
		return this.state.text;
	}

	get position(): number {
		return this.state.position;
	}

	get from(): string | null {
		return this.state.from;
	}

	/** The project it changes, or null for a task recorded without one. */
	get scope(): string | null {
		return this.state.scope ?? null;
	}

	get takenBy(): string | null {
		return this.state.takenBy;
	}

	get createdAt(): Date {
		return new Date(this.state.createdAt);
	}

	/** How long it has waited, in milliseconds. */
	get waited(): number {
		return wallClock.now() - this.createdAt.getTime();
	}

	/**
	 * The tasks blocking it that have yet to merge, leaving out those `task`
	 * has or takes in the same breath, among `together`: what it should not be
	 * started before.
	 */
	async blockers(task: string, together: number[] = []): Promise<Task[]> {
		if (this.takenBy === task) {
			return [];
		}
		return (await this.tasks.all()).filter(
			(other) =>
				this.blockedBy.includes(other.id) &&
				other.takenBy !== task &&
				!together.includes(other.id),
		);
	}

	/** Marks it as the work of `task`, refusing one another task already has. */
	async take(task: string): Promise<Task> {
		return this.tasks.revise(this.id, (state) => {
			if (state.takenBy !== null && state.takenBy !== task) {
				fail(
					"exists",
					`task ${this.id} is already taken by '${state.takenBy}': pick another from \`splates task list\``,
					{ number: this.id, takenBy: state.takenBy },
				);
			}
			return {
				...state,
				takenBy: task,
			};
		});
	}

	/**
	 * Puts it back on the list, as when the task that took it is removed;
	 * `unqueue`, out of the queue too; `queue`, in the queue so it starts once
	 * its blockers clear (unless it is a ship or signal-closing task).
	 */
	release({ unqueue = false, queue = false } = {}): Promise<Task> {
		return this.tasks.revise(this.id, (state) => {
			const next =
				unqueue && state.stage === "queued"
					? unqueued(state)
					: queue &&
							state.stage !== "queued" &&
							state.ship === undefined &&
							state.stagingCheck === undefined &&
							state.closesOn === undefined
						? enqueued(state, { by: "person" })
						: state;
			return { ...next, takenBy: null };
		});
	}

	get files(): string[] {
		return this.state.files;
	}

	/** The tasks that have to merge before it starts. */
	get blockedBy(): number[] {
		return this.state.blockedBy;
	}

	/** The tasks of other projects that have to merge before it starts. */
	get blockedElsewhere(): ElsewhereBlocker[] {
		return this.state.blockedElsewhere ?? [];
	}

	get lane(): number | null {
		return this.state.lane;
	}

	get attachments(): Attachments {
		return this.tasks.attachments(this.id);
	}

	/**
	 * Says what is left to do in other words, with other files, or higher or
	 * lower in the list, keeping its id and history.
	 */
	async update({
		subject,
		slug,
		text,
		position,
		files = [],
		keep,
		blockedBy,
		blockedElsewhere,
		lane,
		assignee,
		closesOn,
	}: TaskChange): Promise<Task> {
		const words = wording(subject ?? this.subject, text ?? this.text);
		if (words.subject === "") {
			fail("usage", "a task needs a subject: say what is left to do", {
				number: this.id,
			});
		}
		if (slug !== undefined) {
			checkSlug(slug, { number: this.id, slug });
		}
		const kept =
			keep === undefined
				? this.files
				: this.files.filter((path) => keep.includes(path));
		await this.attachments.remove(
			this.files.filter((path) => !kept.includes(path)),
		);
		const added = await this.attachments.store(files);
		const updated = await this.tasks.revise(this.id, (state) =>
			assigned(
				{
					...state,
					...words,
					...(slug === undefined ? {} : { slug }),
					files: [...kept, ...added],
					...(closesOn === undefined ? {} : closesOnOf(closesOn)),
				},
				assignee === undefined ? state.assignee : assignee,
			),
		);
		let linked = updated;
		if (blockedBy !== undefined) {
			linked = await this.tasks.link(this.id, {
				add: blockedBy.filter((id) => !updated.blockedBy.includes(id)),
				drop: updated.blockedBy.filter((id) => !blockedBy.includes(id)),
			});
		}
		if (blockedElsewhere !== undefined) {
			linked = await new ElsewhereLinks(this.tasks).link(
				this.id,
				blockedElsewhere,
			);
		}
		if (lane !== undefined && lane !== linked.lane) {
			linked = await this.tasks.arrange(this.id, lane);
		}
		return position === undefined ? linked : this.tasks.move(this.id, position);
	}

	/**
	 * Records why the work of `task` was set aside and what it waits on,
	 * linking each task it names, and with `detail`, rewrites its detail for
	 * whoever takes it next. Refuses a task named that is not on the board.
	 */
	async defer(
		ask: DeferralAsk,
		{
			task,
			conversation,
			detail,
		}: { task: string; conversation?: string; detail?: string },
	): Promise<Task> {
		const ids = [...new Set(ask.blockedBy)];
		const named = await Promise.all(ids.map((id) => this.tasks.find(id)));
		const add = ids.filter((id) => !this.blockedBy.includes(id));
		if (add.length > 0) {
			await this.tasks.link(this.id, { add });
		}
		const elsewhere = ask.blockedElsewhere ?? [];
		if (elsewhere.length > 0) {
			await new ElsewhereLinks(this.tasks).link(this.id, [
				...this.blockedElsewhere,
				...elsewhere.filter(
					(blocker) =>
						!this.blockedElsewhere.some((each) => sameBlocker(each, blocker)),
				),
			]);
		}
		const deferred: Deferral = {
			why: ask.why.trim(),
			at: new Date(wallClock.now()).toISOString(),
			task,
			...(conversation === undefined ? {} : { conversation }),
			tasks: [
				...named.map(({ id, subject }) => ({ id, subject })),
				...elsewhere.map(({ project, id, subject }) => ({
					project,
					id,
					subject,
				})),
			],
			...(ask.destination === undefined
				? {}
				: { destination: ask.destination }),
			...(ask.fallback === undefined ? {} : { fallback: ask.fallback }),
		};
		return this.tasks.revise(this.id, (state) => ({
			...state,
			...(detail === undefined || detail.trim() === ""
				? {}
				: { text: detail.trim() }),
			deferred,
		}));
	}

	/**
	 * Removes it for good. `landed` is the commit it merged as, or the firing
	 * it closed on, written on each task it blocked; without one, it was dropped
	 * unmerged, so every task that declared it a blocker goes too (and the tasks
	 * blocked by those in turn), unless `keepDependents` is set, as when a
	 * non-code task finishes (`done` / `nothing`) and its dependents should
	 * remain and unblock with a note.
	 */
	async remove(
		landed?: Landed,
		{ keepDependents = false }: { keepDependents?: boolean } = {},
	): Promise<void> {
		if (landed === undefined && !keepDependents) {
			const dependents = (await this.tasks.all()).filter((other) =>
				other.blockedBy.includes(this.id),
			);
			for (const each of dependents) {
				await each.remove();
			}
		}
		if (await this.tasks.delete(this.id, landed)) {
			// Its task goes on, holding its own files beside these.
			await this.attachments.remove(this.files);
		} else {
			await this.attachments.clear();
		}
	}

	/** Removes it, as the person did, keeping it for `Tasks.restore` to put back. */
	discard(): Promise<void> {
		return this.tasks.discard(this.state);
	}
}

/** Everything a task holds: its words, place, links and how far it has come. */
export interface TaskRecord {
	// One file apiece on disk, so two agents never rewrite one.
	id: number;
	/** Owned and started exclusively by this ship step. */
	ship?: { run: string; step: string; prepared?: boolean };
	/** What is left to do, in a line. */
	subject: string;
	/** Whatever more there is to say about it, or empty when the line is enough. */
	text: string;
	/** Where it stands in the list, 1 at the top: the one to pick up first. */
	position: number;
	/** The task it came up in, or null when a person added it from the main tree. */
	from: string | null;
	createdAt: string;
	slug?: string;
	/** The task working on it now, or null while it waits to be picked up. */
	takenBy: string | null;
	/** The files attached to it, by absolute path, to read or show. */
	files: string[];
	/** The tasks here that have to merge before this one starts, by number. */
	blockedBy: number[];
	/** The lane it runs in, or null for none. */
	lane: number | null;
	/** How far it has come: available, queued or running. */
	stage: TaskStage;
	/** The agent, and model, that should work it, over its lane's; absent for none. */
	assignee?: AgentPick;
	/** The other project it was added from; absent for one added here. */
	origin?: TaskOrigin;
	/**
	 * The project of `splates.config.ts` it changes, which the task that takes
	 * it inherits; absent for one added before tasks had one.
	 */
	scope?: string;
	/**
	 * Tasks it was blocked by that merged, and the commit each landed as (or,
	 * for one that closed on a signal, the firing), so whoever starts it can
	 * read what it builds on; absent for none.
	 */
	blockersLanded?: LandedBlocker[];
	/**
	 * The signal it closes on, for a task nobody works: the queue never starts
	 * it, and it ends as if merged when the signal fires after `since`;
	 * absent for any other task.
	 */
	closesOn?: ClosesOn;
	/**
	 * The ship target it checks, for a staging check: the queue never starts
	 * it, and the next ship of that target that carries its change starts it
	 * through `splates ships checks`; absent for any other task.
	 */
	stagingCheck?: StagingCheck;
	/**
	 * Tasks it was blocked by that were removed without merging. Each holds
	 * nothing: the link is gone and the task is free to start, so this is
	 * only the note that a prerequisite never landed. Absent for none.
	 */
	blockersLost?: GoneBlocker[];
	/**
	 * Tasks of other projects that have to merge before this one starts,
	 * kept once they merge, with the commit each landed as; absent for none.
	 */
	blockedElsewhere?: ElsewhereBlocker[];
	/** Its last Autopick, with what the judge said of its words; absent for none. */
	autoPick?: Autopicked;
	/** Who queued it, kept while it is queued or running; absent for one never queued. */
	queuedBy?: QueuedBy | { by: "ship"; project: string };
	/** When it was last queued, kept while it is queued or running; absent for one never queued. */
	queuedAt?: string;
	/**
	 * The blockers that must be resolved before this task can run again.
	 * Absent when no blocker caused it to leave the queue.
	 */
	unqueuedFor?: number[];
	/**
	 * Why its work was last set aside and what it waits on, kept once it is
	 * taken again, so the page can follow it; absent for one never deferred.
	 */
	deferred?: Deferral;
}

/**
 * `state` put in the queue by `by`, now, with why the queue last let it go
 * forgotten.
 */
export function enqueued<T extends TaskRecord>(state: T, by: QueuedBy): T {
	if (state.ship !== undefined) {
		fail("usage", "a ship task is started by its ship alone");
	}
	if (state.stagingCheck !== undefined) {
		fail(
			"usage",
			`a staging check is started by the next ship of ${state.stagingCheck.target} alone`,
		);
	}
	const { unqueuedFor: _, ...rest } = state;
	return {
		...rest,
		stage: "queued",
		queuedBy: by,
		queuedAt: new Date(wallClock.now()).toISOString(),
	} as T;
}

/**
 * `state` taken out of the queue, available again. The queue lets one go
 * itself, saying why in `unqueuedFor`.
 */
export function unqueued<T extends TaskRecord>(
	state: T,
): T & { stage: "available" } {
	const { queuedBy: _, queuedAt: __, ...rest } = state;
	return { ...rest, stage: "available" } as T & { stage: "available" };
}

/**
 * `state` as it is to be saved: pass whether it has started, which makes it
 * `running`.
 */
export function staged(state: TaskRecord, running: boolean): TaskRecord {
	const stage = running
		? "running"
		: state.stage === "running"
			? unqueued(state).stage
			: state.stage;
	return {
		...state,
		stage,
	};
}

/** What sets or, for null, clears the signal a record closes on. */
function closesOnOf(closesOn: ClosesOn | null): Partial<TaskRecord> {
	return { closesOn: closesOn ?? undefined };
}

/** A task's words, place or files changed: new ones added, some of the old kept. */
interface TaskChange {
	/** A new line; the old one stays when this is absent. */
	subject?: string;
	/** A new name for the task that takes it; the old stays when this is absent. */
	slug?: string;
	/** New detail, empty for none; the old stays when this is absent. */
	text?: string;
	/** Where to move it in the list; it stays put when this is absent. */
	position?: number;
	/** Files to add. */
	files?: Attachment[];
	/** The paths of the files it has now to keep; absent keeps them all. */
	keep?: string[];
	/** Every task blocking it from now on; the old stay when this is absent. */
	blockedBy?: number[];
	/** Every task of another project blocking it from now on; the old stay when this is absent. */
	blockedElsewhere?: ElsewhereBlocker[];
	/** The lane it runs in, `"new"` for one of its own, null for none; it stays when absent. */
	lane?: number | "new" | null;
	/** The agent that should work it, null for none; it stays when absent. */
	assignee?: AgentPick | null;
	/** The signal it closes on, null for none; it stays when absent. */
	closesOn?: ClosesOn | null;
}

/**
 * Where a task came up, as a list shows it: the task started here, or for one added
 * from another project, `<project>/<task>`, the project by its directory's
 * name; null for one a person added from the main tree.
 */
export function cameFrom({ from, origin }: TaskRecord): string | null {
	if (origin === undefined) {
		return from;
	}
	const project = basename(origin.project);
	return origin.task === null ? project : `${project}/${origin.task}`;
}

/** The other project a task was added from, and the started task there it came up in. */
export interface TaskOrigin {
	/** That project's main tree. */
	project: string;
	/** The started task it came up in, or null for its main tree. */
	task: string | null;
}

/** What a new task has besides its subject, all of it optional. */
export interface TaskNew {
	ship?: { run: string; step: string; prepared?: boolean };
	/**
	 * The name the task that takes it starts under, its branch, worktree and
	 * conversation's; absent, the queue names it from its subject.
	 */
	slug?: string;
	/** Whatever more there is to say about it. */
	text?: string;
	files?: Attachment[];
	/** Where it goes in the list, pushing those from there down; the bottom by default. */
	position?: number;
	/** The tasks blocking it: each has to merge before it starts. */
	blockedBy?: number[];
	/** The tasks of other projects blocking it, each to merge there first. */
	blockedElsewhere?: ElsewhereBlocker[];
	/** The lane it goes in, `"new"` for one of its own; none by default. */
	lane?: number | "new" | null;
	/** The agent that should work it; none by default. */
	assignee?: AgentPick | null;
	/** The other project it is added from; none by default. */
	origin?: TaskOrigin;
	/** The project of `splates.config.ts` it changes; none by default. */
	scope?: string;
	/** The signal it closes on; none by default, an ordinary task. */
	closesOn?: ClosesOn;
	/** The ship target it checks; none by default, an ordinary task. */
	stagingCheck?: StagingCheck;
}

/** What a staging check waits for: a ship of `target` that carries its change. */
export interface StagingCheck {
	/** The ship target whose release it checks, such as a staging deploy. */
	target: string;
	/**
	 * The commit that holds the change it checks, for one added from the main
	 * tree; absent for one added in a task, whose merge is that commit.
	 */
	commit?: string;
}

/** `state` worked by `assignee`, or by nobody in particular for null. */
export function assigned<State extends { assignee?: AgentPick }>(
	state: State,
	assignee: AgentPick | null | undefined,
): State {
	const { assignee: _, ...rest } = state;
	return (assignee == null ? rest : { ...rest, assignee }) as State;
}

/** What a task's name may be: lowercase words and digits, joined by dashes. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Refuses `slug` unless `SLUG` allows it, saying so with `facts`. */
export function checkSlug(slug: string, facts: Record<string, unknown>): void {
	if (!SLUG.test(slug)) {
		fail(
			"usage",
			`invalid task name '${slug}': use lowercase letters, digits and dashes`,
			facts,
		);
	}
}

/**
 * A subject and its detail, trimmed, the subject kept to one line, so the
 * list shows one line a task: the rest of a longer one leads the detail.
 */
export function wording(
	subject: string,
	text: string,
): { subject: string; text: string } {
	const [first = "", ...rest] = subject.trim().split("\n");
	return {
		subject: first.trim(),
		text: [rest.join("\n").trim(), text.trim()].filter(Boolean).join("\n\n"),
	};
}

/** `tasks` as an event names them: each by its id and subject. */
export function tasksNamed(
	tasks: readonly Task[],
): { id: number; subject: string }[] {
	return tasks.map(({ id, subject }) => ({ id, subject }));
}

/** A task that blocked another and has left the list. */
export interface GoneBlocker {
	id: number;
	subject: string;
	/** When it was removed without merging, for a note; absent for a merged one or an older record. */
	at?: string;
	/** The other project's main tree, for a task of another project; absent for one here. */
	project?: string;
}

/** Why a signal-closing gate task stalled (its probe timed out or broke). */
export interface StalledGate {
	/** When it stalled, as an ISO time. */
	at: string;
	/** Why the probe failed (for example `probe timed out` or `probe exited 2`). */
	reason: string;
}

/** The signal a task closes on, and the time from which a firing counts. */
export interface ClosesOn {
	/** The signal's name, `<project>.<name>`. */
	signal: string;
	/** A firing after this time, as an ISO time, closes the task. */
	since: string;
	/**
	 * Mutually exclusive gate group: when any gate task in this group closes on
	 * a firing, every other open gate task in the same group is removed unmerged
	 * (dropping its blocked downstream tasks too). Absent for an independent gate.
	 */
	group?: string;
	/**
	 * Set when the signal's probe timed out or exited broken: excludes the gate
	 * from active signal subscriptions and idle-cleanup holds while keeping it
	 * and its blocked downstream tasks on the board. Cleared when `--closes-on`
	 * is updated or a new probe starts on the signal.
	 */
	stalled?: StalledGate;
}

/** One firing of a signal, as it closed a task. */
export interface Firing {
	signal: string;
	/** When it was fired, as an ISO time. */
	at: string;
	payload: unknown;
}

/** How a task ended as merged: as a commit, or as the firing it closed on. */
export type Landed = string | Firing;

/** A blocker that merged, as the commit it landed as, or the firing it closed on. */
export interface LandedBlocker extends GoneBlocker {
	commit?: string;
	fired?: Firing;
}

/**
 * Where a task stands: `available` until the person puts it in the queue,
 * whether or not it names an agent, which is picked when it runs otherwise;
 * `queued` for a worker to start; and `running` while an agent works it in
 * a worktree. Whether it was groomed is where it sits: one in Backlog
 * untaken is still to be groomed.
 */
export type TaskStage = "available" | "queued" | "running";

/** The stages a task waits in before it starts, which it goes back to if let go. */
export type WaitingStage = Exclude<TaskStage, "running">;
