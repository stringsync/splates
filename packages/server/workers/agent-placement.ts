import type { Resource } from "core/disposable";
import type { Logger } from "core/log";
import {
	SystemClock,
	SystemTimer,
	SystemWallClock,
	type WallClock,
} from "core/time";
import type { ConversationPlacer, PlaceRequest } from "../conversations";
import { RUNNING } from "../server/shared";
import type { ConnectedWorker } from "./connected-worker";
import { GoneWorkers } from "./gone-workers";
import { isHandoffWorker } from "./local-id";
import {
	type Pool,
	type PoolWorker,
	type QueueEntry,
	Scheduler,
	type SlotLimit,
} from "./scheduler";
import type { WorkerRecord } from "./worker-records";
import type { WorkerRegistry } from "./worker-registry";

/**
 * The machine's queue for workers, over the workers its registry
 * keeps: the agents other agents start, from every project, wait in one
 * line, and each starts on the worker it was placed on.
 */
export class AgentPlacement implements Resource {
	readonly scheduler: Scheduler;
	/** The soft limit on agents running at once; none caps nothing. */
	private readonly slots: SlotLimit | undefined;
	/** The workers placement sees. */
	readonly pool: Pool;
	private readonly unlisten: () => void;
	/** What frees the agents of a worker away too long; none without a log. */
	private readonly gone: GoneWorkers | null;

	constructor(
		readonly registry: WorkerRegistry,
		{
			wall = new SystemWallClock(),
			record = () => undefined,
			pooled = () => true,
			build = RUNNING,
			log = null,
			paused = () => false,
			slots,
		}: {
			wall?: WallClock;
			/** What was set on worker `id` by hand: whether it drains. */
			record?: (id: string) => WorkerRecord | undefined;
			/** Whether worker `id` takes agents at all: not this machine's own once it is removed. */
			pooled?: (id: string) => boolean;
			/** The build the server runs, which a worker on another waits to be updated to. */
			build?: string;
			/** Where it says a worker away too long lets go of its agents; with none, they wait for it. */
			log?: Logger | null;
			/** Whether everything splates starts on its own waits, the person's own agents alone placed. */
			paused?: () => boolean;
			/** The soft limit queued and automatic first starts wait at; none caps nothing. */
			slots?: SlotLimit;
		},
	) {
		this.pool = {
			paused,
			workers: () =>
				registry.workers
					// Agents run on this machine's own worker alone.
					.filter((worker) => worker.kind === "local" && pooled(worker.id))
					.map((worker) => poolWorker(worker, build, record(worker.id))),
		};
		this.slots = slots;
		this.scheduler = new Scheduler(this.pool, wall, slots);
		this.unlisten = registry.events.on("joined", () => this.scheduler.poke());
		this.gone =
			log === null
				? null
				: new GoneWorkers({
						workers: () =>
							registry.workers.filter((each) => each.kind !== "local"),
						scheduler: this.scheduler,
						timer: new SystemTimer(),
						clock: new SystemClock(),
						log,
					});
	}

	/** The queue as the agents of the project at `root` are placed from it. */
	project(root: string): ConversationPlacer {
		const { scheduler, registry } = this;
		const slots = this.slots;
		const request = ({ id, task, agent, automatic, capped }: PlaceRequest) => ({
			id,
			task,
			agent,
			project: root,
			automatic,
			...(capped === true ? { capped } : {}),
		});
		return {
			events: scheduler.events,
			take: async (asked, signal) => {
				const grant = await scheduler.take(request(asked), signal);
				const worker = registry.worker(grant.worker);
				if (worker === undefined) {
					grant.dispose();
					throw new Error(`worker ${grant.worker} is gone`);
				}
				return {
					worker: grant.worker,
					lost: grant.lost,
					drains: grant.drains,
					replaces: grant.replaces,
					dispose: grant.dispose,
					launch: worker.launch,
				};
			},
			// Known from its record from startup, a worker yet to rejoin keeps
			// what it is sent until it does.
			hold: (asked, id) => {
				const worker = registry.worker(id);
				if (worker === undefined) {
					throw new Error(`worker ${id} is gone`);
				}
				const grant = scheduler.hold(request(asked), id);
				return {
					worker: grant.worker,
					lost: grant.lost,
					drains: grant.drains,
					replaces: grant.replaces,
					dispose: grant.dispose,
					resume: (handle, held) => worker.resume(handle, held),
				};
			},
			...(slots === undefined
				? {}
				: {
						slots: () => ({
							active: scheduler.active(),
							limit: slots.limit(),
						}),
					}),
			spot: (id) => {
				const queue = scheduler.queue();
				const entry = queue.find((each) => each.id === id);
				return entry === undefined ? null : spotOf(entry, queue.length);
			},
		};
	}

	/** What runs on each worker, by its id: a task, or a conversation's id for one in no task. */
	used(): Map<string, string[]> {
		const used = new Map<string, string[]>();
		for (const held of this.scheduler.held()) {
			used.set(held.worker, [
				...(used.get(held.worker) ?? []),
				held.task ?? held.id,
			]);
		}
		return used;
	}

	dispose(): void {
		this.unlisten();
		this.gone?.dispose();
		this.scheduler.dispose();
	}
}

/** `entry` as the page shows it, among `of` waiting. */
function spotOf(entry: QueueEntry, of: number) {
	return {
		position: entry.position,
		of,
		since: new Date(entry.since).toISOString(),
		reason: entry.reason,
	};
}

/**
 * This machine's `worker` as placement sees it, from its last hello and
 * what was set on it: always awake, since what it is sent waits for it to
 * join, unless it drains, taking nothing new; one taking over while it
 * updates only while connected, since nothing starts it again. On another
 * build than `build`, it waits on an update.
 */
function poolWorker(
	worker: ConnectedWorker,
	build: string,
	record: WorkerRecord | undefined,
): PoolWorker {
	const { info } = worker;
	return {
		id: worker.id,
		awake:
			record?.draining !== true &&
			(!isHandoffWorker(worker.id) || worker.connected),
		draining: record?.draining === true,
		outdated: typeof info.build === "string" && info.build !== build,
		replacing: record?.updating === true,
	};
}
