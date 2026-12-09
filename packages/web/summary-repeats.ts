import type { ConversationState } from "@splates/server/conversations";
import { listed } from "@splates/server/conversations/browser";

/**
 * Whether `listing`, a summary, only says again what `held`, read whole, holds.
 * Uses the server's monotonic `revision` in O(1) when present, falling back to
 * structural summary comparison for fixtures without a revision stamp.
 */
export function repeats(
	held: ConversationState | undefined,
	listing: ConversationState,
): boolean {
	if (held === undefined || held.summary === true || listing.summary !== true) {
		return false;
	}
	if (held.revision !== undefined && listing.revision !== undefined) {
		return held.revision === listing.revision;
	}
	return JSON.stringify(listed(held)) === JSON.stringify(listing);
}

/**
 * Whether `listing`'s summarized messages still match `held`'s, used only as a
 * fallback when revision stamps are absent so stale messages are never shown.
 */
export function sameSummaryMessages(
	held: ConversationState,
	listing: ConversationState,
): boolean {
	return (
		JSON.stringify(listed(held).messages) === JSON.stringify(listing.messages)
	);
}
