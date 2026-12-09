import { Dispatcher, type Eventful } from "core/events";
import type { PendingMediaNote } from "./media-annotation";

export type PendingMediaNotesEvents = { changed: string };

/**
 * Holds pending media annotation chips per conversation key until the next
 * message is sent, mirroring how drafts stay scoped to each conversation.
 */
export class PendingMediaNotes implements Eventful<PendingMediaNotesEvents> {
	private readonly dispatcher = new Dispatcher<PendingMediaNotesEvents>();
	readonly events = this.dispatcher.events;
	private readonly byKey = new Map<string, PendingMediaNote[]>();

	read(key: string): readonly PendingMediaNote[] {
		return this.byKey.get(key) ?? [];
	}

	has(key: string): boolean {
		return (this.byKey.get(key)?.length ?? 0) > 0;
	}

	add(key: string, notes: readonly PendingMediaNote[]): void {
		if (notes.length === 0) {
			return;
		}
		const existing = this.byKey.get(key) ?? [];
		this.byKey.set(key, [...existing, ...notes]);
		this.dispatcher.dispatch("changed", key);
	}

	remove(key: string, id: string): void {
		const existing = this.byKey.get(key);
		if (existing === undefined) {
			return;
		}
		const next = existing.filter((each) => each.id !== id);
		if (next.length === existing.length) {
			return;
		}
		if (next.length === 0) {
			this.byKey.delete(key);
		} else {
			this.byKey.set(key, next);
		}
		this.dispatcher.dispatch("changed", key);
	}

	/** Removes and returns all pending notes for `key` when a message sends. */
	take(key: string): PendingMediaNote[] {
		const existing = this.byKey.get(key);
		if (existing === undefined || existing.length === 0) {
			return [];
		}
		this.byKey.delete(key);
		this.dispatcher.dispatch("changed", key);
		return existing;
	}

	/** Restores notes back into `key` (for example if sending failed). */
	restore(key: string, notes: readonly PendingMediaNote[]): void {
		if (notes.length === 0) {
			return;
		}
		const existing = this.byKey.get(key) ?? [];
		this.byKey.set(key, [...notes, ...existing]);
		this.dispatcher.dispatch("changed", key);
	}

	clear(key: string): void {
		if (!this.byKey.has(key)) {
			return;
		}
		this.byKey.delete(key);
		this.dispatcher.dispatch("changed", key);
	}
}

/** Shared singleton store of pending media notes across conversations in the browser session. */
export const pendingMediaNotes = new PendingMediaNotes();
