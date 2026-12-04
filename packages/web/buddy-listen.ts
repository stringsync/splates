import { useAui, useAuiState } from "@assistant-ui/react";
import { Duration, SystemTimer, SystemWallClock } from "core/time";
import { useEffect, useState, useSyncExternalStore } from "react";

const wallClock = new SystemWallClock();

/** How long Buddy's nod lasts after the user sends. */
export const NOD = Duration.ms(700);

const COMPOSER = ".aui-composer-root";

/**
 * Whether the user is writing a reply: the thread's composer has focus and
 * holds a draft. Call inside a thread's assistant-ui scope.
 */
export function useListening(active: boolean): boolean {
	const drafting = useAuiState((state) => !state.thread.composer.isEmpty);
	const focused = useComposerFocused(active && drafting);
	return active && drafting && focused;
}

function useComposerFocused(watch: boolean): boolean {
	const [focused, setFocused] = useState(false);
	useEffect(() => {
		if (!watch) {
			return;
		}
		const check = () =>
			setFocused(document.activeElement?.closest(COMPOSER) != null);
		check();
		document.addEventListener("focusin", check);
		document.addEventListener("focusout", check);
		return () => {
			document.removeEventListener("focusin", check);
			document.removeEventListener("focusout", check);
		};
	}, [watch]);
	return watch && focused;
}

// When the user last sent, kept outside any row: the reply that heard it
// gives way to a new one as the send lands, and the new live Buddy nods.
let sentAt = Number.NEGATIVE_INFINITY;
const listeners = new Set<() => void>();

/** Records each send from the thread's composer, so the live Buddy nods. */
export function useNoteSends(active: boolean): void {
	const aui = useAui();
	useEffect(() => {
		if (!active) {
			return;
		}
		return aui.on("composer.send", () => noteSend(wallClock.now()));
	}, [aui, active]);
}

/** Marks a send at `at` (epoch ms). */
export function noteSend(at: number): void {
	sentAt = at;
	for (const listener of listeners) {
		listener();
	}
}

/** Whether a Buddy should be nodding now, at the end of a send. */
export function useNodding(active: boolean): boolean {
	const sent = useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		() => sentAt,
		() => Number.NEGATIVE_INFINITY,
	);
	const [, setTick] = useState(0);
	const nodding = active && sent + NOD.ms > wallClock.now();
	useEffect(() => {
		if (!nodding) {
			return;
		}
		const timer = new SystemTimer().setTimeout(
			() => setTick((tick) => tick + 1),
			Duration.ms(sent + NOD.ms - wallClock.now()),
		);
		return () => timer.dispose();
	}, [nodding, sent]);
	return nodding;
}
