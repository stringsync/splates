import { relative, resolve, sep } from "node:path";
import { type IdProvider, UuidProvider } from "core/id";
import type { Fs } from "core/system";
import { SystemWallClock } from "core/time";
import { Attachments } from "../artifacts";
import { fail } from "../exit";
import type { LocalMediaStore } from "../uploads";
import { BACKLOG_LANE } from "./backlog";
import type { BoardRecord } from "./boards";
import { changeLane } from "./change-lane";
import { distinct } from "./elsewhere-links";
import type { DropLaneOptions, LaneUpdateOptions } from "./lane";
import { cycle, type LaneRecord, misordered, settle } from "./lanes";
import { slot } from "./slot";
import {
	assigned,
	checkSlug,
	type Landed,
	staged,
	Task,
	type TaskNew,
	type TaskRecord,
	wording,
} from "./task";
import { parseTaskFile, TASK_FILE } from "./task-file";
import { type LaneQueueOptions, TaskLanes } from "./task-lanes";
import { startedOf, type TaskStore } from "./task-store";

const wallClock = new SystemWallClock();

/**
 * A project's board: add, find, link, place and remove its tasks and
 * lanes. Open it on the project's `TaskStore`.
 */
export class Tasks {
	private readonly ids: IdProvider;
	private readonly laneFiles: TaskLanes;
	private mediaStore: LocalMediaStore | null = null;
	private fs: Fs | null = null;

	constructor(
		/**
		 * Where the records are, whose lock is held while numbering a new
		 * task, so two agents never share an id, and while writing one, so a
		 * move renumbering the rest never loses to a write of a position it
		 * just changed.
		 */
		readonly store: TaskStore,
		opts: TasksOptions = {},
	) {
		this.ids = opts.ids ?? new UuidProvider();
		this.laneFiles = new TaskLanes(this);
	}

	/** Sets the local disk media store used for heavy queued task attachments. */
	setMedia(media: LocalMediaStore | null, fs: Fs | null = null): void {
		this.mediaStore = media;
		this.fs = fs;
	}

	get dir(): string {
		return this.store.storage.locate("tasks");
	}

	/** Where a queued task's files live, beside its record. */
	attachments(id: number): Attachments {
		return new Attachments(
			this.store.storage,
			this.store.filesKey(id),
			this.ids,
			this.mediaStore,
			this.fs,
		);
	}

	/**
	 * Whether `path` is a file some task holds, one level inside its folder:
	 * never a record, and not a way out of here.
	 */
	owns(path: string): boolean {
		const parts = relative(this.dir, resolve(path)).split(sep);
		if (parts.length === 2 && /^\d+$/.test(parts[0] ?? "")) {
			return true;
		}
		if (this.mediaStore !== null) {
			const mediaParts = relative(
				resolve(this.mediaStore.filesDir, "tasks"),
				resolve(path),
			).split(sep);
			return mediaParts.length === 2 && /^\d+$/.test(mediaParts[0] ?? "");
		}
		return false;
	}

	async add(
		subject: string,
		from: string | null,
		{
			slug,
			ship,
			text = "",
			files = [],
			position,
			blockedBy = [],
			blockedElsewhere = [],
			lane = null,
			assignee = null,
			origin,
			scope,
			closesOn,
			stagingCheck,
		}: TaskNew = {},
	): Promise<Task> {
		const words = wording(subject, text);
		if (words.subject === "") {
			fail("usage", "a task needs a subject: say what is left to do", {});
		}
		if (slug !== undefined) {
			checkSlug(slug, { subject: words.subject, slug });
		}
		return this.locked(async () => {
			const stored = await this.stored();
			// Nothing comes after a task yet to exist, so a new one cannot close
			// a loop: only what it names has to be there.
			for (const id of blockedBy) {
				if (!stored.some((other) => other.id === id)) {
					missing(id);
				}
			}
			const id = await this.store.next();
			const state: TaskRecord = {
				id,
				...(ship === undefined ? {} : { ship }),
				...words,
				...(slug === undefined ? {} : { slug }),
				position: 0,
				from,
				createdAt: new Date(wallClock.now()).toISOString(),
				takenBy: null,
				files: await this.attachments(id).store(files),
				blockedBy: [...new Set(blockedBy)].sort((left, right) => left - right),
				...(blockedElsewhere.length === 0
					? {}
					: { blockedElsewhere: distinct(blockedElsewhere) }),
				lane: BACKLOG_LANE,
				stage: "available",
				...(origin === undefined ? {} : { origin }),
				...(scope === undefined ? {} : { scope }),
				...(closesOn === undefined ? {} : { closesOn }),
				...(stagingCheck === undefined ? {} : { stagingCheck }),
			};
			const task = await this.save(
				assigned(
					{
						...state,
						lane: await this.laneFiles.laneId(lane, stored, [state]),
					},
					assignee,
				),
			);
			await this.place(task.state, position);
			return this.settled(task.id);
		});
	}

	/** Every task on the board, top of the list first, numbered from 1. */
	async all(): Promise<Task[]> {
		// A record that will not parse is skipped, and positions are counted
		// again as read, so a gap or tie left by a crash never shows.
		return (await this.stored()).map(
			(state, i) => new Task(this, { ...state, position: i + 1 }),
		);
	}

	async find(id: number): Promise<Task> {
		return (await this.all()).find((task) => task.id === id) ?? missing(id);
	}

	/** The queued tasks `task` has taken; what a merge or remove settles. */
	async takenBy(task: string): Promise<Task[]> {
		return (await this.all()).filter((each) => each.takenBy === task);
	}

	/**
	 * Puts a task at `position`, 1 at the top, past the bottom meaning the
	 * bottom, and numbers the rest around it. Refuses to put one above a task
	 * in its own lane that it comes after, or below one that comes after it.
	 */
	async move(id: number, position: number): Promise<Task> {
		return this.locked(async () => {
			const state = await this.state(id);
			this.ordered(slot(await this.stored(), state, position));
			return this.place(state, position);
		});
	}

	/**
	 * Says `id` comes after the tasks in `add`, and no longer after those in
	 * `drop`: it is not to be started until they merge. Refuses a link that
	 * would make a loop, naming the tasks in it, and moves a task down below
	 * anything in its own lane it now comes after.
	 */
	async link(
		id: number,
		{ add = [], drop = [] }: { add?: number[]; drop?: number[] },
	): Promise<Task> {
		return this.locked(async () => {
			const states = await this.stored();
			const state = states.find((other) => other.id === id) ?? missing(id);
			for (const before of add) {
				if (!states.some((other) => other.id === before)) {
					missing(before);
				}
				const loop = cycle(states, id, before);
				if (loop) {
					fail(
						"cycle",
						loop.length === 2
							? `task ${id} cannot come after itself`
							: `task ${id} cannot come after task ${before}: that makes a loop, ${loop.map((each) => `#${each}`).join(" → ")}, where each has to merge before the next`,
						{ number: id, blockedBy: before, cycle: loop },
					);
				}
			}
			const lost = state.blockersLost ?? [];
			const unknown = drop.find(
				(before) =>
					!state.blockedBy.includes(before) &&
					!lost.some((gone) => gone.id === before),
			);
			if (unknown !== undefined) {
				fail(
					"not_found",
					`task ${id} does not come after task ${unknown}: nothing was changed`,
					{ number: id, blockedBy: unknown },
				);
			}
			const { blockersLost: _, ...rest } = state;
			const kept = lost.filter((gone) => !drop.includes(gone.id));
			await this.save({
				...rest,
				blockedBy: [...new Set([...state.blockedBy, ...add])]
					.filter((before) => !drop.includes(before))
					.sort((left, right) => left - right),
				...(kept.length === 0 ? {} : { blockersLost: kept }),
			});
			return this.settled(id);
		});
	}

	/**
	 * Puts a task in a lane, or in none for null. `"new"` starts a lane of its
	 * own, called `name`, or after the task without one. With `before`, it goes just above that task; otherwise it goes
	 * below the rest of the lane, or keeps its place when that is in none or
	 * new. Refuses a place above a task in the lane that it comes after, or
	 * below one that comes after it.
	 */
	async arrange(
		id: number,
		lane: number | "new" | null,
		{ before, name }: { before?: number; name?: string } = {},
	): Promise<Task> {
		return this.locked(async () => {
			const states = await this.stored();
			const state = states.find((other) => other.id === id) ?? missing(id);
			const into = await this.laneFiles.laneId(lane, states, [state], name);
			const moved = {
				...state,
				lane: into,
			};
			const rest = states.filter((other) => other.id !== id);
			let at: number;
			if (before !== undefined) {
				at = rest.findIndex((other) => other.id === before);
				if (at === -1) {
					missing(before);
				}
			} else {
				const tail = rest.findLastIndex((other) => other.lane === moved.lane);
				at =
					tail === -1 ? states.findIndex((other) => other.id === id) : tail + 1;
			}
			const order = [...rest.slice(0, at), moved, ...rest.slice(at)];
			this.ordered(order);
			await this.save(moved);
			await this.renumber(order);
			return this.find(id);
		});
	}

	/** Every lane, in board order. */
	async lanes(): Promise<LaneRecord[]> {
		return this.laneFiles.records(await this.stored());
	}

	/**
	 * The whole board in one pass over the stored tasks: todos numbered from 1,
	 * boards, active lanes, and every lane name ever used.
	 */
	async board(): Promise<{
		todos: TaskRecord[];
		boards: BoardRecord[];
		lanes: LaneRecord[];
		laneNames: LaneRecord[];
	}> {
		const stored = await this.stored();
		const todos = stored.map((state, i) => ({ ...state, position: i + 1 }));
		return {
			todos,
			...(await this.laneFiles.snapshot(stored)),
		};
	}

	/** The project's boards, in order. */
	boards(): Promise<BoardRecord[]> {
		return this.laneFiles.boards();
	}

	/** Starts a board called `name`, after the others. */
	addBoard(name: string): Promise<BoardRecord> {
		return this.laneFiles.addBoard(name);
	}

	/** Calls board `id` by another name. */
	renameBoard(id: number, name: string): Promise<BoardRecord> {
		return this.laneFiles.renameBoard(id, name);
	}

	/** The name of every lane there has been, those on the board first. */
	async laneNames(): Promise<LaneRecord[]> {
		return this.laneFiles.names(await this.stored());
	}

	/** Starts an empty lane called `name`, after the others, on `board` or the default one. */
	addLane(name: string, board?: number): Promise<LaneRecord> {
		return this.laneFiles.addLane(name, board);
	}

	/** Calls lane `id` by another name. */
	renameLane(id: number, name: string): Promise<LaneRecord> {
		return this.laneFiles.renameLane(id, name);
	}

	/** Puts lane `id` at `position` among the lanes of `board`, as `moveLane` says. */
	moveLane(
		id: number,
		position?: number,
		board?: number,
	): Promise<LaneRecord[]> {
		return this.laneFiles.moveLane(id, position, board);
	}

	/** Puts board `id` at `position` among the boards, 1 the first. */
	moveBoard(id: number, position: number): Promise<BoardRecord[]> {
		return this.laneFiles.moveBoard(id, position);
	}

	/** Makes each change asked of lane `id`, as `changeLane` says. */
	changeLane(id: number, opts: LaneUpdateOptions) {
		return changeLane(this, id, opts);
	}

	/** Queues every task waiting in lane `id` once, or takes its queued ones out. */
	queueLane(
		id: number,
		queued: boolean,
		opts: LaneQueueOptions = {},
	): Promise<{ lane: LaneRecord; changed: TaskRecord[] }> {
		return this.laneFiles.queueLane(id, queued, opts);
	}

	/** Removes lane `id`, putting its tasks back in Backlog. */
	dropLane(id: number, opts: DropLaneOptions = {}): Promise<void> {
		return this.laneFiles.dropLane(id, opts);
	}

	/** @internal Removes each lane in `ids` that no task is in any more. */
	endLanes(ids: number[]): Promise<void> {
		return this.laneFiles.endLanes(ids);
	}

	/** Gives each tag that tasks were saved under a lane of its own, and moves those tasks into it. */
	moveTagsToLanes(): Promise<{ lane: LaneRecord; tasks: number[] }[]> {
		return this.laneFiles.moveTagsToLanes();
	}

	/**
	 * @internal Rewrites one task as it stands on disk now, under the lock, so
	 * a change to its words or who has it never undoes a move made meanwhile.
	 */
	async revise(
		id: number,
		change: (state: TaskRecord) => TaskRecord,
	): Promise<Task> {
		return this.locked(async () => this.save(change(await this.state(id))));
	}

	/**
	 * Marks task `id` as started by step `ship.step` of ship run `ship.run`, so
	 * that run shows it among its agents and nothing else starts it.
	 */
	async takeForShip(
		id: number,
		ship: { run: string; step: string },
	): Promise<Task> {
		return this.revise(id, (state) => ({ ...state, ship }));
	}

	/**
	 * @internal Writes one task, keeping what starting it added, which the
	 * list leaves to the task's worktree. Call it under the lock.
	 */
	async save(state: TaskRecord): Promise<Task> {
		const stored = await this.store.read(state.id);
		const started = stored === null ? null : startedOf(stored);
		const saved = staged(state, started !== null);
		await this.store.write({
			...saved,
			...started,
			...(started === null ? {} : { status: stored?.status ?? "working" }),
		});
		return new Task(this, saved);
	}

	/**
	 * @internal Removes one, moving those below it up to close the gap. What
	 * came after it no longer waits on it, so no task is left naming one that
	 * is gone. A merged blocker keeps the commit it landed as; one removed
	 * without merging is dropped as a link and kept as a note on what came
	 * after it, which holds nothing.
	 */
	async delete(id: number, landed?: Landed): Promise<boolean> {
		return this.locked(async () => {
			const gone = await this.read(id);
			const stored = await this.store.read(id);
			const kept = stored !== null && startedOf(stored) !== null;
			if (kept) {
				// Its task goes on, off the list.
				await this.store.write({ ...stored, takenBy: null, listed: false });
			} else {
				await this.store.remove(id);
			}
			const order: TaskRecord[] = [];
			for (const state of await this.stored()) {
				if (state.blockedBy.includes(id)) {
					const blocker = { id, subject: gone?.subject ?? "" };
					const removed = {
						...blocker,
						at: new Date(wallClock.now()).toISOString(),
					};
					const freed = {
						...state,
						blockedBy: state.blockedBy.filter((before) => before !== id),
						...(landed === undefined
							? { blockersLost: [...(state.blockersLost ?? []), removed] }
							: {
									blockersLanded: [
										...(state.blockersLanded ?? []),
										typeof landed === "string"
											? {
													...blocker,
													at: new Date(wallClock.now()).toISOString(),
													commit: landed,
												}
											: { ...blocker, at: landed.at, fired: landed },
									],
								}),
					};
					await this.save(freed);
					order.push(freed);
				} else {
					order.push(state);
				}
			}
			await this.renumber(order);
			return kept;
		});
	}

	/**
	 * @internal Removes one as `delete` does, keeping it and its files under
	 * `removed/` for `restore` to put back. Only the newest `REMOVED_KEPT` are
	 * kept, the older going for good.
	 */
	async discard(state: TaskRecord): Promise<void> {
		const kept: RemovedTask = {
			state,
			removedAt: new Date(wallClock.now()).toISOString(),
		};
		await this.store.removed.write(
			removedName(state.id),
			`${JSON.stringify(kept, null, "\t")}\n`,
		);
		await this.delete(state.id);
		const removed = await this.removed();
		for (const { state: old } of removed.slice(0, -REMOVED_KEPT)) {
			await this.store.removed.remove(removedName(old.id));
			// One still started keeps its files: its task holds them.
			if ((await this.store.read(old.id)) === null) {
				await this.attachments(old.id).clear();
			}
		}
	}

	/**
	 * Puts a task `discard` removed back under its id, where it stood in the
	 * list, untaken: in its lane while that lane is still on the board, after
	 * those it waited on that still are.
	 */
	async restore(id: number): Promise<Task> {
		return this.locked(async () => {
			const raw = await this.store.removed
				.read(removedName(id))
				.catch(() => null);
			if (raw === null) {
				fail(
					"not_found",
					`no removed task ${id} to put back: only the last ${REMOVED_KEPT} removed are kept`,
					{ number: id },
				);
			}
			const { state } = JSON.parse(raw) as RemovedTask;
			const stored = await this.stored();
			if (stored.some((other) => other.id === id)) {
				fail("exists", `task ${id} is on the list already`, { number: id });
			}
			const lanes = await this.laneFiles.records(stored);
			const restored = await this.save({
				...state,
				takenBy: null,
				lane: lanes.some((lane) => lane.id === state.lane)
					? state.lane
					: BACKLOG_LANE,
				blockedBy: state.blockedBy.filter((before) =>
					stored.some((other) => other.id === before),
				),
			});
			await this.store.removed.remove(removedName(id));
			// Those its removal left a note on wait on it again.
			for (const other of stored) {
				if (other.blockersLost?.some((gone) => gone.id === id)) {
					const { blockersLost: lost, ...rest } = other;
					const kept = lost.filter((gone) => gone.id !== id);
					await this.save({
						...rest,
						blockedBy: [...other.blockedBy, id].sort(
							(left, right) => left - right,
						),
						...(kept.length === 0 ? {} : { blockersLost: kept }),
					});
				}
			}
			await this.place(restored.state, state.position);
			return this.settled(id);
		});
	}

	/** @internal Runs `run` holding the lock every write goes through. */
	locked<T>(run: () => Promise<T>): Promise<T> {
		return this.store.locked(run);
	}

	/**
	 * Settles the list after a link or a lane changed, moving each task below
	 * what it comes after in its lane, and gives back `id` as it ends up.
	 * Call it under the lock.
	 */
	private async settled(id: number): Promise<Task> {
		await this.renumber(settle(await this.stored()));
		return this.find(id);
	}

	/** Refuses `order` when a lane in it puts a task above one it comes after. */
	private ordered(order: TaskRecord[]): void {
		const wrong = misordered(order);
		if (wrong) {
			fail(
				"usage",
				`task ${wrong.task.id} comes after task ${wrong.blockedBy.id} in lane ${wrong.task.lane}, so it cannot go above it: \`splates task update ${wrong.task.id} --remove-blocked-by ${wrong.blockedBy.id}\` first, or move it to another lane`,
				{
					number: wrong.task.id,
					blockedBy: wrong.blockedBy.id,
					lane: wrong.task.lane,
				},
			);
		}
	}

	/** One task as it stands on disk; call it under the lock. */
	private async state(id: number): Promise<TaskRecord> {
		const state = await this.read(id);
		return state ?? missing(id);
	}

	/**
	 * Slots `state` in at `position` among the rest and saves whichever moved.
	 * Call it under the lock.
	 */
	private async place(
		state: TaskRecord,
		position: number | undefined,
	): Promise<Task> {
		if (
			position !== undefined &&
			(!Number.isInteger(position) || position <= 0)
		) {
			fail("usage", `'${position}' is not a position: 1 is the top`, {
				number: state.id,
				position,
			});
		}
		await this.renumber(slot(await this.stored(), state, position));
		return this.find(state.id);
	}

	/**
	 * @internal Every task in list order, with the positions it has on disk. `tagged`
	 * are read though they still have tags, to move them into lanes.
	 */
	async stored(tagged: number[] = []): Promise<TaskRecord[]> {
		const entries = await this.store.records.list().catch(() => []);
		const states: TaskRecord[] = [];
		for (const entry of entries.filter((entry) => TASK_FILE.test(entry))) {
			const state = await this.read(Number.parseInt(entry, 10), tagged);
			if (state) {
				states.push(state);
			}
		}
		return states.sort(
			(left, right) =>
				(left.position || Infinity) - (right.position || Infinity) ||
				left.id - right.id,
		);
	}

	/** @internal Saves each task in `order` whose position on disk is not its place there. */
	async renumber(order: TaskRecord[]): Promise<void> {
		for (const [i, state] of order.entries()) {
			if (state.position !== i + 1) {
				await this.save({ ...state, position: i + 1 });
			}
		}
	}

	/** The tasks `discard` kept, the oldest removed first. */
	private async removed(): Promise<RemovedTask[]> {
		const entries = await this.store.removed.list().catch(() => []);
		const kept: RemovedTask[] = [];
		for (const entry of entries.filter((each) => each.endsWith(".json"))) {
			const raw = await this.store.removed.read(entry).catch(() => null);
			if (raw !== null) {
				kept.push(JSON.parse(raw) as RemovedTask);
			}
		}
		return kept.sort((left, right) =>
			left.removedAt.localeCompare(right.removedAt),
		);
	}

	/**
	 * One task, or null when it will not parse. One saved with tags is
	 * refused, unless it is one of `tagged`: dropping them unasked would lose
	 * what they grouped.
	 */
	private async read(
		id: number,
		tagged: number[] = [],
	): Promise<TaskRecord | null> {
		const raw = await this.store.records.read(`${id}.md`).catch(() => null);
		const parsed = raw === null ? null : parseTaskFile(raw);
		// A task started without being queued is not listed.
		const found = parsed?.listed ? parsed : null;
		if (
			found !== null &&
			found.tags.length > 0 &&
			!tagged.includes(found.state.id)
		) {
			fail(
				"outdated",
				[
					`task ${found.state.id} was saved with tags, and splates now groups tasks in lanes instead, so it reads no tasks until their tags are moved.`,
					"Run `splates update` in this repository: it puts each tag's tasks in a lane named after the tag, then splates works as before.",
				].join("\n"),
				{ number: found.state.id },
			);
		}
		// Tasks from before Backlog held the ungroomed ones wait in no lane.
		if (
			found !== null &&
			found.state.lane === null &&
			found.state.takenBy === null
		) {
			return { ...found.state, lane: BACKLOG_LANE };
		}
		return found?.state ?? null;
	}
}

/** How many removed tasks `Tasks.discard` keeps for `restore`. */
const REMOVED_KEPT = 50;

/** The name `discard` keeps removed task `id` under. */
function removedName(id: number): string {
	return `${id}.json`;
}

/** A removed task as `discard` keeps it. */
interface RemovedTask {
	state: TaskRecord;
	removedAt: string;
}

/** What `Tasks` is made with. */
interface TasksOptions {
	/** What names stored files apart; random ids by default. */
	ids?: IdProvider;
}

function missing(id: number): never {
	fail("not_found", `no task ${id}: run \`splates task list\``, { number: id });
}
