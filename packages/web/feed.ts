import type { Snapshot } from "@splates/server/tasks";
import type { WorkflowStreamEvent } from "@splates/server/workflows/browser";
import type { Resource } from "core/disposable";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { Duration, SystemTimer, type Timer } from "core/time";
import { scoped } from "./api";
import { EARLY_READS } from "./early-reads";
import type { SnapshotExpecter } from "./expecting";
import { LiveStream } from "./live-stream";
import { type KeptCopy, NoopPageCopy } from "./noop-page-copy";
import { SHIP_BUS, type ShipBusEvents } from "./ship-run-bus";
import { WORKFLOW_BUS } from "./workflow-bus";

export type FeedEvents = { changed: undefined };

/** How long the server stays unreachable before the page says it is offline. */
export const OFFLINE_AFTER = Duration.mins(2);

/**
 * The page's copy of the repo, kept current as the server says it moves. Keep
 * one for the page's life: `start` opens it, `dispose` closes it, and a
 * disposed feed can be started again.
 */
export class Feed implements Eventful<FeedEvents>, SnapshotExpecter, Resource {
	private readonly dispatcher = new Dispatcher<FeedEvents>();
	readonly events = this.dispatcher.events;

	/** The server's last word on the repo; a write on its way shows as `pending`. */
	snapshot: Snapshot | null = null;
	/**
	 * Set once the server has stayed unreachable for `offlineAfter`, so a
	 * stale page says so instead of lying.
	 */
	offline = false;
	/** What the last read failed with, to say why the page is offline; null once the server answers. */
	failure: string | null = null;
	/**
	 * What the server says when a newer splates has moved the repo's records on,
	 * past what it understands: it refuses until it is updated.
	 */
	outdated: string | null = null;
	/**
	 * What the server says when it has no project to show: none added yet,
	 * or the one the address names is gone.
	 */
	missing: string | null = null;
	/**
	 * What the server says when this project's records could not move to the
	 * format it reads: it put them back, and refuses them until a retry passes.
	 */
	failed: string | null = null;
	/**
	 * Whether `snapshot` is the one `seed` gave, standing in until the
	 * project's own arrives.
	 */
	seeded = false;
	/**
	 * Whether the server has answered since the stream last opened, so
	 * `snapshot` is its word now rather than a kept copy, or one from before
	 * a sleep or a dropped stream.
	 */
	fresh = false;

	private stream: LiveStream | null = null;
	/** The writes pending, in the order made (see `expect`). */
	private expected: Expected[] = [];
	/** As the server last said, without what is on its way. */
	private recorded: Snapshot | null = null;
	/** How many snapshot reads have started, so a read knows which writes it follows. */
	private reads = 0;
	/** The snapshot read in flight, if any. */
	private loading: Promise<void> | null = null;
	/** Whether a call came while it was, so another read follows. */
	private trailing = false;
	/** Counting down to `offline` while the server is unreachable. */
	private unreachable: Resource | null = null;

	readonly offlineAfter: Duration;
	private readonly timer: Timer;
	private readonly project: string | null;
	private readonly copy: KeptCopy<Snapshot>;

	constructor({
		offlineAfter = OFFLINE_AFTER,
		timer = new SystemTimer(),
		copy = new NoopPageCopy<Snapshot>(),
		project = null,
	}: {
		offlineAfter?: Duration;
		timer?: Timer;
		/** The last snapshot kept, which the page draws from until the server answers. */
		copy?: KeptCopy<Snapshot>;
		/**
		 * The project it reads, a slug or "" for the focused one, whatever the
		 * address goes on to name; the address's own by default.
		 */
		project?: string | null;
	} = {}) {
		this.offlineAfter = offlineAfter;
		this.timer = timer;
		this.project = project;
		this.copy = copy;
	}

	start(): void {
		// React runs a mount effect twice in StrictMode, and a second stream would
		// leak the first.
		if (this.stream !== null) {
			return;
		}
		this.stream = new LiveStream(scoped("/events", this.project), {
			message: () => void this.load(),
			named: {
				// A ship run moved: the run on view takes the state it now stands in.
				ship: (event) =>
					SHIP_BUS.dispatch(
						"run",
						JSON.parse(event.data) as ShipBusEvents["run"],
					),
				// A workflow run or template moved: conversation steppers and views refresh.
				workflow: (event) =>
					WORKFLOW_BUS.dispatch(
						"changed",
						JSON.parse(event.data) as WorkflowStreamEvent,
					),
			},
			// Back after the stream dropped, or gave way to another as stale, what
			// moved meanwhile was never said; the first read, still on its way, says it.
			open: (again) => {
				SHIP_BUS.dispatch("open", again);
				WORKFLOW_BUS.dispatch("open", again);
				return again || (!this.fresh && this.loading === null)
					? void this.load()
					: this.reached({});
			},
			// The stream reconnects on its own, so this is a notice rather than
			// an error to recover from: `open` clears it when the server comes
			// back.
			error: () => {
				// A server that refuses the project refuses its stream too.
				if (this.missing === null && this.failed === null) {
					this.set({ fresh: false });
				}
				this.lost();
			},
			dropped: () => {
				SHIP_BUS.dispatch("dropped");
				this.set({ fresh: false });
			},
		});
		void this.paint();
		void this.load();
	}

	/** Reads the snapshot again now, as after a retry the server took. */
	reload(): Promise<void> {
		return this.load();
	}

	/** Opens the stream again now and reads afresh, as when the person asks. */
	retry(): void {
		this.stream?.reopen();
		void this.load();
	}

	dispose(): void {
		// Leaves the feed usable rather than spent: `useReactive` subscribes to
		// the instance it saw on its first render, so a feed rebuilt after a
		// remount would leave the page listening to the old one.
		this.stream?.dispose();
		this.stream = null;
		this.unreachable?.dispose();
		this.unreachable = null;
		this.expected = [];
		this.fresh = false;
		this.copy.dispose();
	}

	/**
	 * Shows the snapshot last kept, unless the server has said something
	 * since. Over a seed, it gives the rest of the project, under the seed's
	 * tasks, which are newer.
	 */
	private async paint(): Promise<void> {
		const kept = await this.copy.load();
		if (
			kept === null ||
			(this.recorded !== null && !this.seeded) ||
			this.missing !== null ||
			this.outdated !== null
		) {
			return;
		}
		const seed = this.seeded ? this.recorded : null;
		this.seeded = false;
		this.show(
			seed === null
				? kept
				: { ...kept, tasks: seed.tasks, laneNames: seed.laneNames },
		);
	}

	/**
	 * Shows `snapshot`, made from what the page already holds of the
	 * project, until the server's own arrives, so a project the page has not
	 * read yet draws at once. With `whole`, it is one the server gave, under
	 * another address, and stands for all of the project. Ignored once it has
	 * a snapshot.
	 */
	seed(snapshot: Snapshot, { whole = false }: { whole?: boolean } = {}): void {
		if (this.recorded !== null) {
			return;
		}
		this.seeded = !whole;
		// What the page holds of it from the server's streams, not a kept copy.
		this.fresh = true;
		this.show(snapshot);
	}

	/**
	 * Whether a write is pending, as `expect` holds: on its way, or landed
	 * and not yet shown by the snapshot. With `key`, only a write made under
	 * that key (the task, todo or lane it touches).
	 */
	pending(key?: string): boolean {
		return this.expected.some((each) => key === undefined || each.key === key);
	}

	/** Calls `changed` when the snapshot or its pending writes change. */
	subscribe(changed: () => void): () => void {
		return this.events.on("changed", changed);
	}

	/**
	 * Holds `key`, what a write touches, as pending while `write` is on its way
	 * and until the server's snapshot holds `expectation`, how the write turns
	 * the snapshot. Rejects as `write` does, for the caller to say why.
	 */
	async expect(
		expectation: (snapshot: Snapshot) => Snapshot,
		write: Promise<unknown>,
		key?: string,
	): Promise<void> {
		const expected: Expected = {
			patch: expectation,
			landed: null,
			key: key ?? (expectation as { key?: string }).key,
		};
		this.expected = [...this.expected, expected];
		this.show(this.recorded);
		try {
			await write;
		} catch (error) {
			this.unexpect(expected);
			throw error;
		}
		expected.landed = this.reads;
		if (this.recorded === null || holds(this.recorded, expectation)) {
			this.unexpect(expected);
		}
	}

	/** Stops holding `expected` as pending. */
	private unexpect(expected: Expected): void {
		this.expected = this.expected.filter((each) => each !== expected);
		this.show(this.recorded);
	}

	/**
	 * Shows `recorded`, the server's word alone: a write on its way is
	 * pending (see `pending`), never drawn.
	 */
	private show(recorded: Snapshot | null): void {
		this.recorded = recorded;
		this.snapshot = recorded;
		this.dispatcher.dispatch("changed");
	}

	/**
	 * Reads the snapshot, one read at a time: a call while one is in flight
	 * leaves a single trailing read, which asks after the move that called it.
	 */
	private load(): Promise<void> {
		if (this.loading !== null) {
			this.trailing = true;
			return this.loading;
		}
		const loading = (async () => {
			do {
				this.trailing = false;
				await this.read();
			} while (this.trailing && this.stream !== null);
		})().finally(() => {
			this.loading = null;
		});
		this.loading = loading;
		return loading;
	}

	private async read(): Promise<void> {
		const read = this.reads++;
		try {
			const response = await EARLY_READS.fetch(
				scoped("/api/snapshot", this.project),
			);
			if (!response.ok) {
				const refusal = (await response.json().catch(() => null)) as {
					reason?: string;
					message?: string;
				} | null;
				if (refusal?.reason === "not_found") {
					// Nothing of a project the server has not got to stand in for.
					const seeded = this.seeded ? { snapshot: null } : {};
					this.seeded = false;
					this.reached({ missing: refusal.message ?? "", ...seeded });
					return;
				}
				if (refusal?.reason === "migration_failed") {
					// Nothing of records the server will not read stays on screen.
					this.seeded = false;
					this.reached({ failed: refusal.message ?? "", snapshot: null });
					return;
				}
				if (refusal?.reason !== "outdated") {
					throw new Error(
						`snapshot ${response.status}${refusal?.message ? ` ${refusal.message}` : ""}`,
					);
				}
				this.reached({ outdated: refusal.message ?? "" });
				return;
			}
			const snapshot = (await response.json()) as Snapshot;
			// What landed before this read began, or this read holds, is the
			// server's word now.
			this.expected = this.expected.filter(
				(each) =>
					each.landed === null ||
					(each.landed > read && !holds(snapshot, each.patch)),
			);
			this.seeded = false;
			this.reached({ snapshot, outdated: null, missing: null, failed: null });
			this.copy.keep(() => snapshot);
		} catch (error) {
			// The last good snapshot stays, for the page to say it is stale.
			this.set({
				fresh: false,
				failure: messageOf(error),
			});
			this.lost();
		}
	}

	/** Starts counting down to `offline`, unless already counting. */
	private lost(): void {
		// Its stream is refused too, by a server that answers.
		if (
			this.offline ||
			this.unreachable !== null ||
			this.missing !== null ||
			this.failed !== null
		) {
			return;
		}
		this.unreachable = this.timer.setTimeout(() => {
			this.unreachable = null;
			this.set({ offline: true });
		}, this.offlineAfter);
	}

	/**
	 * The server answered with `next`, or only opened its stream with none:
	 * the countdown to `offline` stops.
	 */
	private reached(
		next: Partial<Pick<Feed, "snapshot" | "outdated" | "missing" | "failed">>,
	): void {
		this.unreachable?.dispose();
		this.unreachable = null;
		const answered =
			Object.keys(next).length > 0 ? { fresh: true, failure: null } : {};
		this.set({ ...next, ...answered, offline: false });
	}

	private set(
		next: Partial<
			Pick<
				Feed,
				| "snapshot"
				| "offline"
				| "outdated"
				| "missing"
				| "failed"
				| "fresh"
				| "failure"
			>
		>,
	): void {
		const { snapshot, ...rest } = next;
		Object.assign(this, rest);
		if (snapshot === undefined) {
			this.dispatcher.dispatch("changed");
		} else {
			this.show(snapshot);
		}
	}
}

/** A write `expect` holds as pending: what it changes, and when it landed. */
interface Expected {
	patch: (snapshot: Snapshot) => Snapshot;
	/** What the write touches, for `pending(key)`. */
	key?: string;
	/** `reads` as its write landed; null while it is on its way. */
	landed: number | null;
}

/** Whether `snapshot` already holds what `patch` would change of it. */
function holds(
	snapshot: Snapshot,
	patch: (snapshot: Snapshot) => Snapshot,
): boolean {
	return same(patch(snapshot), snapshot);
}

/**
 * Whether `left` and `right` hold the same, by value. A patch keeps what it leaves
 * alone as it was, so most of a snapshot compares by reference.
 */
function same(left: unknown, right: unknown): boolean {
	if (left === right) {
		return true;
	}
	if (
		typeof left !== "object" ||
		typeof right !== "object" ||
		left === null ||
		right === null ||
		Array.isArray(left) !== Array.isArray(right)
	) {
		return false;
	}
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every((key) =>
			same(
				(left as Record<string, unknown>)[key],
				(right as Record<string, unknown>)[key],
			),
		)
	);
}
