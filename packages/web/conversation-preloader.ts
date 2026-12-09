import type { ConversationState } from "@splates/server/conversations";
import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { answered, scoped } from "./api";
import type { ConversationCache } from "./conversation-cache";
import type { InProject } from "./everywhere-feed";
import { LANDED } from "./landed-outcomes";

/** Maximum concurrent opportunistic preload fetches so turn bursts never saturate a tunnel. */
const MAX_CONCURRENT = 2;

/** Minimal everywhere feed surface watched for cross-project turn completions. */
export interface EverywhereSource extends Eventful<{ changed: undefined }> {
	readonly conversations: readonly InProject<ConversationState>[];
}

interface Observed {
	status: ConversationState["status"];
	askId: string | null;
}

interface QueuedPreload {
	project: string;
	id: string;
	revision: string | undefined;
}

export type ConversationPreloaderEvents = {
	loaded: { project: string; state: ConversationState };
};

/**
 * Opportunistically preloads full conversation payloads and report outcomes
 * across all sidebar projects whenever an active turn finishes or yields for
 * an ask. Never preloads already-idle conversations on initial load and
 * discards any response whose revision fell behind a newer summary mid-fetch.
 */
export class ConversationPreloader
	implements Eventful<ConversationPreloaderEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<ConversationPreloaderEvents>();
	readonly events = this.dispatcher.events;
	private readonly seen = new Map<string, Observed>();
	private readonly queued = new Map<string, QueuedPreload>();
	private readonly inflight = new Set<string>();
	private active = 0;
	private disposed = false;
	private unlisten: (() => void) | null = null;

	constructor(
		private readonly everywhere: EverywhereSource,
		private readonly cache: ConversationCache,
	) {}

	/** Starts watching `everywhere` for turn completions; dispose the returned resource to stop. */
	start(): Resource {
		if (this.unlisten !== null) {
			return { dispose: () => this.stop() };
		}
		this.disposed = false;
		this.seedObserved();
		this.unlisten = this.everywhere.events.on("changed", () => this.scan());
		return { dispose: () => this.stop() };
	}

	/** Stops listening and drops pending background preload work. */
	stop(): void {
		this.unlisten?.();
		this.unlisten = null;
		this.queued.clear();
		this.seen.clear();
	}

	dispose(): void {
		this.disposed = true;
		this.stop();
	}

	private seedObserved(): void {
		for (const each of this.everywhere.conversations) {
			this.seen.set(keyOf(each.project, each.id), {
				status: each.status,
				askId: each.ask?.id ?? null,
			});
		}
	}

	private scan(): void {
		const present = new Set<string>();
		for (const each of this.everywhere.conversations) {
			const key = keyOf(each.project, each.id);
			present.add(key);

			// Immediately evict any cached full copy whose revision fell behind the live summary.
			const cached = this.cache.get(each.project, each.id);
			if (
				cached !== undefined &&
				cached.revision !== undefined &&
				each.revision !== undefined &&
				cached.revision !== each.revision
			) {
				this.cache.delete(each.project, each.id);
			}

			const prev = this.seen.get(key);
			const next: Observed = {
				status: each.status,
				askId: each.ask?.id ?? null,
			};
			this.seen.set(key, next);

			if (prev === undefined || each.archived) {
				continue;
			}
			const turnFinished =
				(prev.status === "running" || prev.status === "starting") &&
				(next.status === "idle" || next.status === "stopped");
			const askOpened = next.askId !== null && next.askId !== prev.askId;
			if (!turnFinished && !askOpened) {
				continue;
			}
			const fresh = this.cache.fresh(each.project, each);
			if (fresh !== undefined) {
				// Already fresh (e.g. streamed full on active project); warm outcomes/conversions only.
				void LANDED.preload(fresh.messages, each.project);
				this.dispatcher.dispatch("loaded", {
					project: each.project,
					state: fresh,
				});
				continue;
			}
			this.enqueue({
				project: each.project,
				id: each.id,
				revision: each.revision,
			});
		}
		for (const key of this.seen.keys()) {
			if (!present.has(key)) {
				this.seen.delete(key);
				this.queued.delete(key);
			}
		}
	}

	private enqueue(job: QueuedPreload): void {
		const key = keyOf(job.project, job.id);
		if (this.inflight.has(key)) {
			// Record newer revision so a follow-up fetch runs once the current one settles if needed.
			this.queued.set(key, job);
			return;
		}
		this.queued.set(key, job);
		this.pump();
	}

	private pump(): void {
		while (!this.disposed && this.active < MAX_CONCURRENT) {
			const first = this.queued.entries().next();
			if (first.done) {
				return;
			}
			const [key, job] = first.value;
			this.queued.delete(key);
			if (this.inflight.has(key)) {
				continue;
			}
			this.active++;
			this.inflight.add(key);
			void this.run(key, job).finally(() => {
				this.inflight.delete(key);
				this.active--;
				this.pump();
			});
		}
	}

	private async run(key: string, job: QueuedPreload): Promise<void> {
		const currentSummary = this.findSummary(job.project, job.id);
		if (currentSummary === undefined || currentSummary.archived) {
			return;
		}
		if (this.cache.fresh(job.project, currentSummary) !== undefined) {
			return;
		}
		try {
			const response = await answered(
				scoped(`/api/conversations/${encodeURIComponent(job.id)}`, job.project),
			);
			if (!response.ok || this.disposed) {
				return;
			}
			let state: ConversationState;
			let rawBytes: number | undefined;
			if (typeof response.text === "function") {
				const raw = await response.text();
				rawBytes = raw.length;
				state = JSON.parse(raw) as ConversationState;
			} else {
				state = (await response.json()) as ConversationState;
			}
			if (
				this.disposed ||
				state.id !== job.id ||
				state.summary === true ||
				!Array.isArray(state.messages)
			) {
				return;
			}
			// Never cache a fetched payload if the live summary already moved to a newer revision.
			const latest = this.findSummary(job.project, job.id);
			if (
				latest === undefined ||
				latest.archived ||
				(latest.revision !== undefined &&
					state.revision !== undefined &&
					latest.revision !== state.revision)
			) {
				return;
			}
			await LANDED.preload(state.messages, job.project);
			if (this.disposed) {
				return;
			}
			const afterPreload = this.findSummary(job.project, job.id);
			if (
				afterPreload === undefined ||
				afterPreload.archived ||
				(afterPreload.revision !== undefined &&
					state.revision !== undefined &&
					afterPreload.revision !== state.revision)
			) {
				return;
			}
			this.cache.put(job.project, state, rawBytes);
			this.dispatcher.dispatch("loaded", { project: job.project, state });
		} catch {
			// Opportunistic preloads fail silently; opening the conversation retries with UI feedback.
		} finally {
			// If a newer revision queued while this key was inflight, `pump` picks it up next.
			void key;
		}
	}

	private findSummary(
		project: string,
		id: string,
	): InProject<ConversationState> | undefined {
		return this.everywhere.conversations.find(
			(each) => each.project === project && each.id === id,
		);
	}
}

function keyOf(project: string, id: string): string {
	return `${project}\0${id}`;
}
