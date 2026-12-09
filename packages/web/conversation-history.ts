import type { ConversationState } from "@splates/server/conversations";
import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { ApiError, answered, scoped } from "./api";
import { ConversationCache } from "./conversation-cache";
import type { ConversationFeed } from "./conversation-feed";
import { LANDED } from "./landed-outcomes";
import { repeats, sameSummaryMessages } from "./summary-repeats";
import { evictConversions } from "./thread-conversion-cache";

/** Options for reading a conversation's full history. */
export interface ReadHistoryOptions {
	/** Fetch from the server even when a local full copy is already held. */
	force?: boolean;
}

/** Dependencies for `ConversationHistory`. */
export interface ConversationHistoryOptions {
	cache?: ConversationCache;
	scope?: () => string;
}

/** Complete history kept across refreshes, and the selected histories being read. */
export class ConversationHistory
	implements Eventful<{ changed: undefined }>, Resource
{
	private readonly dispatcher = new Dispatcher<{ changed: undefined }>();
	readonly events = this.dispatcher.events;
	private readonly cache: ConversationCache;
	private readonly ownsCache: boolean;
	private readonly resolveScope: (() => string) | undefined;
	private readonly unlistenEvict: () => void;
	private readonly errors = new Map<string, string>();
	private readonly reading = new Map<string, Promise<void>>();
	private generation = 0;

	constructor(
		private readonly feed: ConversationFeed,
		private readonly project: string | null,
		opts: ConversationHistoryOptions = {},
	) {
		this.cache = opts.cache ?? new ConversationCache();
		this.ownsCache = opts.cache === undefined;
		this.resolveScope = opts.scope;
		this.unlistenEvict = this.cache.events.on("evicted", ({ scope, id }) => {
			if (scope === this.scope()) {
				evictConversions(id);
				this.feed.demote(id);
			}
		});
	}

	/** Canonical project scope key in the shared cache. */
	scope(): string {
		return this.resolveScope?.() ?? this.project ?? "";
	}

	/** Protects `id` from LRU eviction while open in a thread. */
	pin(id: string): void {
		this.cache.pin(this.scope(), id);
	}

	/** Releases eviction protection when `id`'s thread unmounts. */
	unpin(id: string): void {
		this.cache.unpin(this.scope(), id);
	}

	/** The last complete copy, if still retained in the bounded cache. */
	kept(id: string): ConversationState | undefined {
		return this.cache.get(this.scope(), id);
	}

	/**
	 * Upgrades a summary to its cached full state when provably current against
	 * the summary's server revision, so project switches and refreshes draw at once.
	 */
	hydrate(state: ConversationState): ConversationState {
		if (state.summary !== true) {
			return state;
		}
		return this.cache.fresh(this.scope(), state) ?? state;
	}

	/**
	 * Keeps the complete body while controls and messages on their way still
	 * update immediately, never painting stale messages when the server's
	 * revision (or summarized messages, when revision is absent) has moved on.
	 */
	shown(state: ConversationState): ConversationState {
		if (state.summary !== true) {
			return state;
		}
		const scope = this.scope();
		const kept = this.cache.get(scope, state.id);
		if (kept === undefined) {
			return state;
		}
		const fresh =
			kept.revision !== undefined && state.revision !== undefined
				? kept.revision === state.revision
				: repeats(kept, state) || sameSummaryMessages(kept, state);
		// Keep an already-open (pinned) thread mounted while its reconnect read
		// runs so typing/cards never blank; never paint stale history on switch.
		if (!fresh && !this.cache.isPinned(scope, state.id)) {
			this.cache.delete(scope, state.id);
			return state;
		}
		const { summary: _, ...latest } = state;
		return {
			...latest,
			messages: kept.messages,
			events: kept.events,
			evals: kept.evals,
			...(kept.slots === undefined ? {} : { slots: kept.slots }),
			// An archived listing leaves these out, though it was read whole.
			...(state.archived
				? { settings: kept.settings, commands: kept.commands }
				: {}),
		};
	}

	/** Why this history could not be read; cleared when it arrives or is retried. */
	failure(id: string): string | null {
		return this.errors.get(id) ?? null;
	}

	/** Drops `id` from cache and errors when the server deletes the conversation. */
	forget(id: string): void {
		this.cache.delete(this.scope(), id);
		this.errors.delete(id);
		evictConversions(id);
	}

	/**
	 * Updates cached entries from `states`, dropping any cached entry whose
	 * newer summary revision proves it stale, and pruning deleted ids.
	 */
	remember(states: ConversationState[]): void {
		const scope = this.scope();
		const ids = new Set(states.map((each) => each.id));
		if (this.ownsCache || states.length > 0) {
			this.cache.prune(scope, ids);
		}
		for (const id of this.errors.keys()) {
			if (!ids.has(id)) {
				this.errors.delete(id);
			}
		}
		for (const state of states) {
			if (state.summary !== true) {
				// Skip unchanged references and entries already demoted during this pass.
				if (
					this.feed.current(state.id) === state &&
					this.cache.get(scope, state.id) !== state
				) {
					this.cache.put(scope, state);
				}
				this.errors.delete(state.id);
			} else {
				const kept = this.cache.get(scope, state.id);
				if (
					kept !== undefined &&
					!this.cache.isPinned(scope, state.id) &&
					kept.revision !== undefined &&
					state.revision !== undefined &&
					kept.revision !== state.revision
				) {
					this.cache.delete(scope, state.id);
				}
			}
		}
		this.dispatcher.dispatch("changed");
	}

	/** Warms report stats for an already-loaded conversation so cards open whole. */
	warmOutcomes(state: ConversationState): void {
		if (state.summary !== true) {
			void LANDED.preload(state.messages, this.project);
		}
	}

	/**
	 * Reads a requested summary (or revalidates when `force` is true), sharing
	 * its in-flight request and exposing failure for retry.
	 */
	read(id: string, { force = false }: ReadHistoryOptions = {}): Promise<void> {
		const pending = this.reading.get(id);
		if (pending !== undefined) {
			return pending;
		}
		const current = this.feed.current(id);
		if (!force && current?.summary !== true) {
			if (current !== undefined) {
				this.warmOutcomes(current);
			}
			return Promise.resolve();
		}
		this.errors.delete(id);
		const generation = this.generation;
		const reading = this.fetch(id, generation, force)
			.catch((error: unknown) => {
				if (
					generation === this.generation &&
					this.feed.current(id)?.summary === true
				) {
					this.errors.set(
						id,
						error instanceof Error
							? error.message
							: "Couldn't load conversation history.",
					);
				}
			})
			.finally(() => {
				if (this.reading.get(id) === reading) {
					this.reading.delete(id);
				}
				this.dispatcher.dispatch("changed");
			});
		this.reading.set(id, reading);
		this.dispatcher.dispatch("changed");
		return reading;
	}

	/** A summary received mid-read is newer; bounded retries leave a busy thread recoverable. */
	private async fetch(
		id: string,
		generation: number,
		force: boolean,
	): Promise<void> {
		for (let attempt = 0; attempt < 3; attempt++) {
			const revision = this.feed.revision(id);
			const response = await answered(
				scoped(`/api/conversations/${encodeURIComponent(id)}`, this.project),
			);
			if (!response.ok) {
				throw new ApiError(
					response.status === 404 ? "not_found" : "error",
					response.status === 404
						? "This conversation is no longer available."
						: "Couldn't load conversation history.",
				);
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
			if (generation !== this.generation) {
				return;
			}
			if (
				state.id !== id ||
				state.summary === true ||
				!Array.isArray(state.messages)
			) {
				throw new Error("Couldn't load complete conversation history.");
			}
			// Its merged cards open whole, not growing as their stats arrive.
			await LANDED.preload(state.messages, this.project);
			if (generation !== this.generation) {
				return;
			}
			if (this.feed.revision(id) === revision) {
				this.cache.put(this.scope(), state, rawBytes);
				this.feed.put(state);
				return;
			}
			if (!force && this.feed.current(id)?.summary !== true) {
				return;
			}
		}
		throw new Error("Conversation history changed while loading. Try again.");
	}

	dispose(): void {
		this.generation++;
		this.unlistenEvict();
		this.reading.clear();
		this.errors.clear();
		if (this.ownsCache) {
			this.cache.clear();
			LANDED.clear();
		}
	}
}
