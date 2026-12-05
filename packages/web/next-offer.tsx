import { createContext, useContext } from "react";

/**
 * The conversation Buddy offers to carry you to next, given by the page
 * around a thread: its title, and `go`, which opens it.
 */
export interface NextOffer {
	title: string;
	go: () => void;
}

/**
 * Provides the next conversation waiting on you to the open thread's Buddy
 * status line; null when nothing else waits on you or this one still does.
 */
export const NextOfferContext = createContext<NextOffer | null>(null);

/** The next conversation Buddy offers in the open thread, or null. */
export function useNextOffer(): NextOffer | null {
	return useContext(NextOfferContext);
}

let hopped = false;

/** Marks that Buddy carried you to the next conversation, so it lands with a hop there. */
export function hopOver(): void {
	hopped = true;
}

/** Whether Buddy just carried you here, once: the first call after `hopOver` is true. */
export function landedByHop(): boolean {
	const was = hopped;
	hopped = false;
	return was;
}
