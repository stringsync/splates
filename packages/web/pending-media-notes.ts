import { Dispatcher, type Eventful } from "core/events";
import {
	groupPendingMediaNotes,
	type MediaKind,
	type MediaMarkupGroup,
	mediaGroupKey,
	type PendingMediaNote,
} from "./media-annotation";

export type PendingMediaNotesEvents = { changed: string };

/**
 * Holds pending media annotation notes per conversation key until the next
 * message is sent, mirroring how drafts stay scoped to each conversation.
 */
export class PendingMediaNotes implements Eventful<PendingMediaNotesEvents> {
	private readonly dispatcher = new Dispatcher<PendingMediaNotesEvents>();
	readonly events = this.dispatcher.events;
	private readonly byKey = new Map<string, PendingMediaNote[]>();
	/** Standalone asset group keys whose inline composer chip has already been written. */
	private readonly chipped = new Map<string, Set<string>>();

	read(key: string): readonly PendingMediaNote[] {
		return this.byKey.get(key) ?? [];
	}

	/** Standalone annotated video/audio assets for `key`, grouped and numbered per kind. */
	groups(key: string): MediaMarkupGroup[] {
		return groupPendingMediaNotes(this.read(key));
	}

	/** Pending notes bound to a specific composer attachment file. */
	notesForAttachment(key: string, file: File): PendingMediaNote[] {
		return this.read(key).filter((each) => each.attachmentFile === file);
	}

	/**
	 * Whether standalone group `groupKey` in `key` wants its inline composer chip
	 * written once; subsequent calls return false until removed or cleared.
	 */
	wantsChip(key: string, groupKey: string): boolean {
		let seen = this.chipped.get(key);
		if (seen?.has(groupKey)) {
			return false;
		}
		if (seen === undefined) {
			seen = new Set();
			this.chipped.set(key, seen);
		}
		seen.add(groupKey);
		return true;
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

	/** Replaces all standalone notes belonging to `groupKey` in place (or removes them if empty). */
	replaceGroup(
		key: string,
		groupKey: string,
		notes: readonly PendingMediaNote[],
	): void {
		const existing = this.byKey.get(key) ?? [];
		const kept: PendingMediaNote[] = [];
		let inserted = false;
		for (const each of existing) {
			const matches =
				each.attachmentFile === undefined && mediaGroupKey(each) === groupKey;
			if (matches) {
				if (!inserted && notes.length > 0) {
					kept.push(...notes);
					inserted = true;
				}
				continue;
			}
			kept.push(each);
		}
		if (!inserted && notes.length > 0) {
			kept.push(...notes);
		}
		if (kept.length === 0) {
			this.byKey.delete(key);
			this.chipped.get(key)?.delete(groupKey);
		} else {
			this.byKey.set(key, kept);
			if (notes.length === 0) {
				this.chipped.get(key)?.delete(groupKey);
			}
		}
		this.dispatcher.dispatch("changed", key);
	}

	/** Removes all standalone notes for the `at`-th (1-based) asset of `kind`. */
	removeGroup(key: string, kind: MediaKind, at: number): void {
		const target = this.groups(key).find(
			(each) => each.kind === kind && each.at === at,
		);
		if (target === undefined) {
			return;
		}
		this.replaceGroup(key, target.groupKey, []);
	}

	/** Replaces all notes bound to composer attachment `file`. */
	replaceAttachmentNotes(
		key: string,
		file: File,
		notes: readonly PendingMediaNote[],
	): void {
		const existing = this.byKey.get(key) ?? [];
		const tagged = notes.map((each) => ({ ...each, attachmentFile: file }));
		const kept: PendingMediaNote[] = [];
		let inserted = false;
		for (const each of existing) {
			if (each.attachmentFile === file) {
				if (!inserted && tagged.length > 0) {
					kept.push(...tagged);
					inserted = true;
				}
				continue;
			}
			kept.push(each);
		}
		if (!inserted && tagged.length > 0) {
			kept.push(...tagged);
		}
		if (kept.length === 0) {
			this.byKey.delete(key);
		} else {
			this.byKey.set(key, kept);
		}
		this.dispatcher.dispatch("changed", key);
	}

	/** Removes all notes bound to composer attachment `file`. */
	removeAttachmentNotes(key: string, file: File): void {
		if (!this.read(key).some((each) => each.attachmentFile === file)) {
			return;
		}
		this.replaceAttachmentNotes(key, file, []);
	}

	remove(key: string, id: string): void {
		const existing = this.byKey.get(key);
		if (existing === undefined) {
			return;
		}
		const removed = existing.find((each) => each.id === id);
		const next = existing.filter((each) => each.id !== id);
		if (next.length === existing.length) {
			return;
		}
		if (next.length === 0) {
			this.byKey.delete(key);
			this.chipped.delete(key);
		} else {
			this.byKey.set(key, next);
			if (removed !== undefined && removed.attachmentFile === undefined) {
				const gk = mediaGroupKey(removed);
				if (
					!next.some(
						(each) =>
							each.attachmentFile === undefined && mediaGroupKey(each) === gk,
					)
				) {
					this.chipped.get(key)?.delete(gk);
				}
			}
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
		this.chipped.delete(key);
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
		// Mark restored groups as chipped already since their chips return with the text.
		let seen = this.chipped.get(key);
		if (seen === undefined) {
			seen = new Set();
			this.chipped.set(key, seen);
		}
		for (const each of notes) {
			if (each.attachmentFile === undefined) {
				seen.add(mediaGroupKey(each));
			}
		}
		this.dispatcher.dispatch("changed", key);
	}

	clear(key: string): void {
		if (!this.byKey.has(key)) {
			return;
		}
		this.byKey.delete(key);
		this.chipped.delete(key);
		this.dispatcher.dispatch("changed", key);
	}
}

/** Shared singleton store of pending media notes across conversations in the browser session. */
export const pendingMediaNotes = new PendingMediaNotes();
