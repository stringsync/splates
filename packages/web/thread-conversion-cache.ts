import type { ThreadMessageLike } from "@assistant-ui/react";
import type { Message } from "@splates/server/conversations";

/** Match the desktop full-conversation cache so preloaded threads avoid reconverting on switch. */
export const CONVERSION_CACHE_LIMIT = 16;

type CachedConversion = { args: unknown[]; value: ThreadMessageLike };

// Bound retained conversions across unmounts, while allowing superseded source
// messages to be collected as streaming replaces them.
const conversions = new Map<string, WeakMap<Message, CachedConversion>>();

/** Returns (and marks MRU) the per-conversation message conversion cache. */
export function conversionCacheFor(
	conversation: string,
): WeakMap<Message, CachedConversion> {
	let cache = conversions.get(conversation);
	if (cache === undefined) {
		cache = new WeakMap();
	}
	conversions.delete(conversation);
	conversions.set(conversation, cache);
	if (conversions.size > CONVERSION_CACHE_LIMIT) {
		const oldest = conversions.keys().next().value;
		if (oldest !== undefined) {
			conversions.delete(oldest);
		}
	}
	return cache;
}

/** Drops cached converted messages for an evicted or deleted conversation. */
export function evictConversions(conversation: string): void {
	conversions.delete(conversation);
}
