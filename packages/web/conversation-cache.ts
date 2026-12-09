import type { ConversationState } from "@splates/server/conversations";
import { Dispatcher, type Eventful } from "core/events";
import { repeats } from "./summary-repeats";

/** Matches `WIDE` in `app-nav.tsx` without pulling UI components into the data layer. */
const WIDE_VIEWPORT = "(min-width: 768px)";

/** Upper bounds for the in-memory full-conversation LRU cache. */
export interface CacheLimits {
	/** Maximum number of full conversations kept in memory at once. */
	maxEntries: number;
	/** Maximum estimated raw JSON bytes kept across cached conversations. */
	maxBytes: number;
}

/** Desktop cap: ~16 MB JSON ≈ ~50 MB V8 heap across up to 16 conversations. */
export const DESKTOP_CACHE_LIMITS: CacheLimits = {
	maxEntries: 16,
	maxBytes: 16 * 1024 * 1024,
};

/** Phone cap: ~6 MB JSON ≈ ~20 MB V8 heap across up to 8 conversations, avoiding iOS OOM kills. */
export const PHONE_CACHE_LIMITS: CacheLimits = {
	maxEntries: 8,
	maxBytes: 6 * 1024 * 1024,
};

/** Selects desktop or phone cache limits from the viewport media query. */
export function defaultCacheLimits(): CacheLimits {
	return typeof matchMedia === "function" && !matchMedia(WIDE_VIEWPORT).matches
		? PHONE_CACHE_LIMITS
		: DESKTOP_CACHE_LIMITS;
}

export type ConversationCacheEvents = {
	evicted: { scope: string; id: string };
};

interface CacheEntry {
	scope: string;
	id: string;
	state: ConversationState;
	bytes: number;
}

/**
 * Shared LRU cache of full conversation states bounded by both entry count and
 * raw JSON byte budget, keyed by `(project scope, conversation id)`.
 * Never evicts the currently pinned (open) conversation and immediately drops
 * entries whose server revision falls behind a newer summary.
 */
export class ConversationCache implements Eventful<ConversationCacheEvents> {
	private readonly dispatcher = new Dispatcher<ConversationCacheEvents>();
	readonly events = this.dispatcher.events;

	private readonly entries = new Map<string, CacheEntry>();
	private pinnedKey: string | null = null;
	private totalBytes = 0;

	constructor(private readonly limits: CacheLimits = defaultCacheLimits()) {}

	/** Number of full conversations currently retained. */
	get size(): number {
		return this.entries.size;
	}

	/** Total estimated raw JSON bytes currently retained. */
	get bytes(): number {
		return this.totalBytes;
	}

	/** Whether `(scope, id)` is currently pinned as the open conversation. */
	isPinned(scope: string, id: string): boolean {
		return this.pinnedKey === entryKey(scope, id);
	}

	/** Protects `(scope, id)` from LRU eviction while open, and marks it most recently used. */
	pin(scope: string, id: string | null): void {
		this.pinnedKey = id === null ? null : entryKey(scope, id);
		if (this.pinnedKey !== null) {
			this.touchKey(this.pinnedKey);
		}
		this.enforce();
	}

	/** Releases eviction protection only if `(scope, id)` is still the pinned entry. */
	unpin(scope: string, id: string): void {
		if (this.pinnedKey === entryKey(scope, id)) {
			this.pinnedKey = null;
			this.enforce();
		}
	}

	/** Returns the retained full state for `(scope, id)` without checking freshness. */
	get(scope: string, id: string): ConversationState | undefined {
		return this.entries.get(entryKey(scope, id))?.state;
	}

	/**
	 * Returns the retained full state for `summary` only when it provably matches
	 * the summary's latest revision (or full listed shape when revision is absent).
	 * Drops and returns `undefined` if the cached entry is behind `summary`.
	 */
	fresh(
		scope: string,
		summary: ConversationState,
	): ConversationState | undefined {
		const key = entryKey(scope, summary.id);
		const entry = this.entries.get(key);
		if (entry === undefined) {
			return undefined;
		}
		if (repeats(entry.state, summary)) {
			this.touchKey(key);
			return entry.state;
		}
		// Keep a pinned open conversation's retained body while its reconnect
		// fetch is in flight so the open thread does not blank mid-edit.
		if (this.pinnedKey !== key) {
			this.removeKey(key);
		}
		return undefined;
	}

	/**
	 * Stores a complete (non-summary) `state` under `scope`, refreshing recency
	 * and evicting oldest unpinned entries until both count and byte caps hold.
	 */
	put(scope: string, state: ConversationState, bytes?: number): void {
		if (state.summary === true) {
			return;
		}
		const key = entryKey(scope, state.id);
		const size = bytes ?? estimateConversationBytes(state);
		const existing = this.entries.get(key);
		if (existing !== undefined) {
			this.totalBytes -= existing.bytes;
			this.entries.delete(key);
		}
		this.entries.set(key, { scope, id: state.id, state, bytes: size });
		this.totalBytes += size;
		this.enforce();
	}

	/** Removes `(scope, id)` from the cache, returning whether it was present. */
	delete(scope: string, id: string): boolean {
		return this.removeKey(entryKey(scope, id));
	}

	/** Removes entries in `scope` whose ids are no longer listed in `keepIds`. */
	prune(scope: string, keepIds: ReadonlySet<string>): void {
		for (const [key, entry] of this.entries) {
			if (entry.scope === scope && !keepIds.has(entry.id)) {
				this.removeKey(key);
			}
		}
	}

	/** Clears every cached entry, or only those under `scope`. */
	clear(scope?: string): void {
		if (scope === undefined) {
			this.entries.clear();
			this.totalBytes = 0;
			return;
		}
		for (const [key, entry] of this.entries) {
			if (entry.scope === scope) {
				this.removeKey(key);
			}
		}
	}

	/**
	 * Moves entries from `fromScope` to `toScope` (e.g., once the focused
	 * project `""` learns its canonical slug), preserving LRU order and pin.
	 */
	migrateScope(fromScope: string, toScope: string): void {
		if (fromScope === toScope || toScope === "") {
			return;
		}
		const fromPrefix = `${fromScope}\0`;
		if (this.pinnedKey?.startsWith(fromPrefix)) {
			this.pinnedKey = entryKey(
				toScope,
				this.pinnedKey.slice(fromPrefix.length),
			);
		}
		const snapshot = [...this.entries.entries()];
		for (const [oldKey, entry] of snapshot) {
			if (entry.scope !== fromScope) {
				continue;
			}
			const nextKey = entryKey(toScope, entry.id);
			const existing = this.entries.get(nextKey);
			if (existing !== undefined) {
				this.totalBytes -= existing.bytes;
				this.entries.delete(nextKey);
			}
			this.entries.delete(oldKey);
			this.entries.set(nextKey, { ...entry, scope: toScope });
		}
		this.enforce();
	}

	private touchKey(key: string): void {
		const entry = this.entries.get(key);
		if (entry === undefined) {
			return;
		}
		this.entries.delete(key);
		this.entries.set(key, entry);
	}

	private removeKey(key: string): boolean {
		const existing = this.entries.get(key);
		if (existing === undefined) {
			return false;
		}
		this.entries.delete(key);
		this.totalBytes = Math.max(0, this.totalBytes - existing.bytes);
		return true;
	}

	private enforce(): void {
		while (
			this.entries.size > this.limits.maxEntries ||
			this.totalBytes > this.limits.maxBytes
		) {
			let victim: [string, CacheEntry] | undefined;
			for (const pair of this.entries) {
				if (pair[0] !== this.pinnedKey) {
					victim = pair;
					break;
				}
			}
			if (victim === undefined) {
				// Only the pinned open conversation remains; never evict it while open.
				return;
			}
			const [key, entry] = victim;
			this.removeKey(key);
			this.dispatcher.dispatch("evicted", { scope: entry.scope, id: entry.id });
		}
	}
}

function entryKey(scope: string, id: string): string {
	return `${scope}\0${id}`;
}

/**
 * Fast, allocation-free approximation of a conversation's JSON byte footprint
 * so cache eviction stays within its memory budget without `JSON.stringify`.
 */
export function estimateConversationBytes(state: ConversationState): number {
	let bytes = 512;
	for (const message of state.messages) {
		bytes += 128;
		for (const part of message.parts) {
			if (part.type === "text" || part.type === "thought") {
				bytes += part.text.length + 48;
			} else if (part.type === "tool") {
				bytes +=
					part.title.length +
					part.output.length +
					(part.command?.length ?? 0) +
					(part.target?.length ?? 0) +
					256;
				for (const edit of part.edits) {
					bytes +=
						edit.path.length + (edit.old?.length ?? 0) + edit.new.length + 64;
				}
			} else if (part.type === "compaction") {
				bytes += (part.summary?.length ?? 0) + 128;
			} else {
				bytes += part.name.length + 96;
			}
		}
	}
	for (const event of state.events) {
		bytes += 256;
		if ("failedTests" in event && Array.isArray(event.failedTests)) {
			for (const failed of event.failedTests) {
				bytes +=
					(failed.name?.length ?? 0) + (failed.message?.length ?? 0) + 64;
			}
		}
	}
	if (state.evals !== undefined) {
		for (const run of state.evals) {
			bytes += 512 + (run.report === null ? 0 : 512);
			for (const line of run.lines) {
				bytes += line.text.length + 32;
			}
		}
	}
	bytes += state.commands.length * 96 + state.settings.length * 160;
	return bytes;
}
