import { createContext } from "react";
import type { PendingMediaNote } from "./media-annotation";

/** A composer an image or media annotation found elsewhere on the page can be added to. */
export interface Composer {
	addAttachment(file: File): Promise<void>;
	/** Appends committed video/audio annotation notes as pending chips in the composer. */
	addMediaNotes?(notes: readonly PendingMediaNote[]): void;
}

/**
 * The composer of the conversation the page shows, for an image in its thread
 * to be marked up and sent back; null where no conversation is open.
 */
export const Composing = createContext<Composer | null>(null);
