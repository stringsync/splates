import type { AsyncResource } from "core/disposable";
import { messageOf } from "core/error";
import type { Logger } from "core/log";
import type { Fs } from "core/system";
import { z } from "zod";
import { RUNNING, refuse } from "../server/shared";
import { AgentPlacement } from "./agent-placement";
import type { ConnectedWorker } from "./connected-worker";
import { CoordinatorIdentity } from "./coordinator-identity";
import type { HeldListing, WorkerPool } from "./list";
import { workerList } from "./list";
import { isHandoffWorker, isLocalWorker, LOCAL_WORKER } from "./local-id";
import { LocalWorkerUpdate } from "./local-worker-update";
import { queueListing } from "./queue";
import type { SlotLimit } from "./scheduler";
import { UnixWorkerListener } from "./unix-worker-listener";
import { WorkerRecords } from "./worker-records";
import { WorkerRegistry } from "./worker-registry";

/** What `PUT /api/queue/:id/position` is sent. */
const QueueMove = z.object({ position: z.number().int() });

/** What `PUT /api/workers/:id` is sent: what to set on a worker. */
const Settings = z.object({
	draining: z.boolean().optional(),
	/** Whether everything splates starts on its own waits; this machine's own alone. */
	paused: z.boolean().optional(),
});

/** Accepts this machine's worker over its private Unix socket and places agents on it. */
export class DevWorkers implements AsyncResource {
	readonly registry: WorkerRegistry;
	readonly records: WorkerRecords;
	/** What proves this server to its workers. */
	readonly identity: CoordinatorIdentity;
	/** Where agents are placed on a worker, and where they wait while paused. */
	readonly placement: AgentPlacement;
	/**
	 * This machine's worker, which the page's shells and task ports run on,
	 * and agents too while it is on; work waits for it to join.
	 */
	readonly local: ConnectedWorker;
	/** What brings this machine's worker to the server's build. */
	readonly updater: LocalWorkerUpdate;
	private listener: UnixWorkerListener | null = null;
	/** Whether a worker may join: not while what the last run let go of is being taken back. */
	private ready = true;

	constructor(
		private readonly log: Logger,
		{
			session,
			protocol,
			records = WorkerRecords.memory(),
			identity,
			startWorker,
			slots,
		}: DevWorkersOptions = {},
	) {
		this.records = records;
		this.identity = identity ?? CoordinatorIdentity.generate();
		// Acked by hand: an agent's frame is acked once its log holds it, so
		// a restart replays from where the log leaves off.
		this.registry = new WorkerRegistry(log, {
			identity: this.identity,
			session: {
				...(session === undefined ? {} : { id: session }),
				...(protocol === undefined ? {} : { resumedProtocol: protocol }),
				acks: "manual",
			},
		});
		this.local = this.registry.expect(LOCAL_WORKER, "local");
		// Taking over while this machine's own updated when the last run
		// stopped, each is known again so what it runs is taken back.
		for (const record of records.all) {
			if (isHandoffWorker(record.id)) {
				this.registry.expect(record.id, "local");
			}
		}
		this.placement = new AgentPlacement(this.registry, {
			record: (id) => records.of(id),
			pooled: (id) => this.pooled(id),
			log,
			paused: () => records.paused,
			...(slots === undefined ? {} : { slots }),
		});
		this.placement.scheduler.events.on("changed", () => {
			void this.removeIdle().catch((error: unknown) => {
				this.log.error(`could not remove idle workers: ${messageOf(error)}`);
			});
		});
		this.updater = new LocalWorkerUpdate({
			registry: this.registry,
			records,
			build: RUNNING,
			used: () => this.used(),
			pooled: (id) => this.pooled(id),
			poke: () => this.placement.scheduler.poke(),
			forget: (id) => this.forgetHandoff(id),
			...(startWorker === undefined ? {} : { start: startWorker }),
			log,
		});
		this.placement.scheduler.events.on("changed", () => {
			void this.updater.look().catch((error: unknown) => {
				this.log.error(
					`could not check local worker update: ${messageOf(error)}`,
				);
			});
		});
	}

	/** What runs on each worker: the tasks its agents run, a conversation's id for one in no task. */
	private used(): Map<string, string[]> {
		return this.placement.used();
	}

	/** Whether this machine's worker takes agents, or one taking over while it updates. */
	private pooled(id: string): boolean {
		return (
			this.records.localOn &&
			(id === LOCAL_WORKER ||
				(isHandoffWorker(id) && this.records.of(id) !== undefined))
		);
	}

	/** Hangs up on handoff worker `id`, once it is empty and told to stop, and forgets its record. */
	private async forgetHandoff(id: string): Promise<void> {
		this.registry.forget(id);
		await this.records.drop(id);
		this.placement.scheduler.poke();
	}

	/**
	 * Turns workers away until `serving`, while the conversations the last
	 * run let go of take their processes back, since a worker's hello
	 * settles which channels live on.
	 */
	takingBack(): void {
		this.ready = false;
	}

	/** Lets workers join again. */
	serving(): void {
		this.ready = true;
	}

	/** Hangs up on every worker for a restart, keeping what each runs (see `WorkerRegistry.detach`). */
	detach(): Promise<void> {
		return this.registry.detach();
	}

	/**
	 * Listens at `path`, logging rather than failing when it cannot, as when
	 * another `splates server` with the same home already does: the page works
	 * without workers.
	 */
	async listen(path: string, fs: Fs): Promise<void> {
		try {
			const listener = await UnixWorkerListener.listen(path, fs);
			listener.events.on("socket", (socket) => {
				if (!this.ready) {
					socket.dispose();
					return;
				}
				void this.registry
					.accept(socket, "local", isLocalWorker)
					.catch((error: unknown) => {
						this.log.error(
							`could not accept local worker: ${messageOf(error)}`,
						);
					});
			});
			this.listener = listener;
		} catch (error) {
			this.log.error(`no local worker socket: ${String(error)}`);
		}
	}

	/**
	 * `GET /api/workers`: each worker and each refusal, as `splates worker
	 * list` shows them, the build this server runs, whether it is paused,
	 * and every agent placed.
	 */
	readonly list = async (): Promise<Response> =>
		Response.json({
			...workerList(
				this.registry,
				this.used(),
				(id) => this.records.of(id),
				(id) => this.pooled(id),
			),
			build: RUNNING,
			paused: this.records.paused,
			held: this.placement.scheduler.held().map(
				(held): HeldListing => ({
					id: held.id,
					project: held.project,
					task: held.task,
					automatic: held.automatic,
					since: new Date(held.since).toISOString(),
				}),
			),
		} satisfies WorkerPool);

	/**
	 * `PUT /api/workers/:id`: sets whether worker `id` drains, taking no new
	 * agents.
	 * Taking new agents again turns this machine's own back on, removed or
	 * being removed. `paused`, on this machine's own alone, holds back
	 * everything splates starts on its own, the person's agents still
	 * starting; it is set whether or not the worker is in the pool, since it
	 * stands for the server rather than the worker.
	 */
	readonly update = async (request: Request): Promise<Response> => {
		const id = workerId(request);
		const body = Settings.safeParse(await request.json().catch(() => null));
		if (!body.success) {
			return refuse(
				400,
				"usage",
				"say whether it drains or whether it is paused",
			);
		}
		const { draining, paused } = body.data;
		const local = id === LOCAL_WORKER;
		if (paused !== undefined && !local) {
			return refuse(400, "usage", "only this machine's worker is paused");
		}
		if (this.registry.worker(id) === undefined) {
			return refuse(404, "not_found", `no worker ${id}`);
		}
		if (paused !== undefined) {
			await this.records.pause(paused);
			this.log.info(paused ? "paused" : "resumed");
			if (draining === undefined) {
				// Poked so a resume places those waiting at once and the task
				// queue, which sweeps on the scheduler's change, starts its own.
				this.placement.scheduler.poke();
				return this.list();
			}
		}
		if (local && !this.records.localOn) {
			if (draining !== false) {
				return refuse(
					404,
					"not_found",
					`no worker ${id}: add it back with \`splates worker drain local --undo\``,
				);
			}
			await this.records.turnLocal(true);
			this.log.info(`worker ${id} added back`);
		}
		await this.records.set(id, {
			...(draining === undefined ? {} : { draining }),
			...(local ? { removing: false } : {}),
		});
		this.placement.scheduler.poke();
		return this.list();
	};

	/**
	 * `DELETE /api/workers/:id`: removes worker `id`, revoking its key. One
	 * with agents on it drains and is removed once they end, unless
	 * `?force`, which ends them now and frees their places. This machine's
	 * own is only taken out of the pool, its process kept for the page's
	 * shells and task ports, until `PUT` turns it on again.
	 */
	readonly remove = async (request: Request): Promise<Response> => {
		const id = workerId(request);
		const force = new URL(request.url).searchParams.has("force");
		if (this.registry.worker(id) === undefined || !this.pooled(id)) {
			return refuse(404, "not_found", `no worker ${id}`);
		}
		if (id === LOCAL_WORKER && force) {
			return refuse(
				400,
				"usage",
				"this machine's own agents run to their end once it is removed: remove it without --force",
			);
		}
		const running = this.used().get(id) ?? [];
		if (running.length > 0 && !force) {
			await this.records.set(id, { draining: true, removing: true });
			this.placement.scheduler.poke();
			return Response.json({ id, removed: false, running });
		}
		await this.forget(id);
		return Response.json({ id, removed: true, running });
	};

	/** Removes each worker waiting to be once its last agent has ended. */
	private async removeIdle(): Promise<void> {
		const used = this.used();
		for (const record of this.records.all) {
			if (record.removing && (used.get(record.id) ?? []).length === 0) {
				await this.forget(record.id);
			}
		}
	}

	/**
	 * Revokes worker `id`'s key and service token, hangs up on it, and frees
	 * what its agents held.
	 * This machine's own is turned off instead, keeping its settings for
	 * when it is back.
	 */
	private async forget(id: string): Promise<void> {
		if (id === LOCAL_WORKER) {
			await this.records.set(id, { draining: false, removing: false });
			await this.records.turnLocal(false);
			this.placement.scheduler.poke();
			this.log.info(`worker ${id} removed: this machine only coordinates`);
			return;
		}
	}

	/**
	 * `GET /api/queue`: every agent waiting for a worker, first in line first,
	 * from every project, as `splates worker queue list` shows them.
	 */
	readonly queue = async (): Promise<Response> =>
		Response.json({ queue: queueListing(this.placement.scheduler.queue()) });

	/**
	 * `PUT /api/queue/:id/position`: moves the agent of conversation `id` to
	 * `position` in the queue, from 1, answering the queue as it stands.
	 */
	readonly moveQueued = async (request: Request): Promise<Response> => {
		const id = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		const body = QueueMove.safeParse(await request.json().catch(() => null));
		if (!body.success) {
			return refuse(400, "usage", "say the position to move it to, from 1");
		}
		if (!this.placement.scheduler.move(id, body.data.position)) {
			return refuse(404, "not_found", `conversation ${id} is not in the queue`);
		}
		return this.queue();
	};

	/** Local worker settings, guarded like the page's other writes. */
	readonly manage = (
		request: Request,
		guard: (
			handle: (request: Request) => Promise<Response>,
		) => (request: Request) => Promise<Response>,
	): Promise<Response> => {
		const [, , , what] = new URL(request.url).pathname.split("/");
		if (what !== LOCAL_WORKER) {
			return Promise.resolve(
				refuse(404, "not_found", "only this machine's worker is available"),
			);
		}
		if (request.method === "PUT") {
			return guard(this.update)(request);
		}
		if (request.method === "DELETE") {
			return guard(this.remove)(request);
		}
		return Promise.resolve(refuse(404, "not_found", "not found"));
	};

	async disposeAsync(): Promise<void> {
		this.updater.dispose();
		this.placement.dispose();
		this.registry.dispose();
		await this.listener?.disposeAsync();
	}
}

/** The worker `/api/workers/:id` names. */
function workerId(request: Request): string {
	return decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
}

/** Keep the local worker’s session and settings across server restarts. */
interface DevWorkersOptions {
	/**
	 * The session id every worker hears in its welcome: the same across
	 * restarts, so a worker keeps what it runs for the next run to take
	 * back; new by default, which ends what the worker held.
	 */
	session?: string;
	/** The protocol the last run spoke, which a worker's channels are taken back by only when its major is this one's. */
	protocol?: string;
	/** The local worker’s settings; kept in memory alone by default. */
	records?: WorkerRecords;
	/** What signs a worker's challenge, so it knows this server from one answering for its host; new, and kept nowhere, by default. */
	identity?: CoordinatorIdentity;
	/**
	 * Starts a worker known by `id` beside this machine's own, to take new
	 * agents while its own updates, answering whether it could; with none,
	 * this machine's own takes none while it updates.
	 */
	startWorker?: (id: string) => boolean;
	/** The soft limit on agents running at once; none caps nothing. */
	slots?: SlotLimit;
}
