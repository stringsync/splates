import type { SuggestedRelease } from "@splates/server/ship";
import type { Resource } from "core/disposable";
import { Duration, SystemTimer } from "core/time";
import { useSyncExternalStore } from "react";
import { shipSuggestedRelease } from "./api/ship";
import { shownProject } from "./project-places";

/** How often the nav asks whether a suggested release bundle is ready. */
const EVERY = Duration.mins(1);

/** Current suggested release bundle for the shown project, or null until read. */
export function useSuggestedRelease(): SuggestedRelease | null {
	return useSyncExternalStore(SHARED.subscribe, SHARED.current, () => null);
}

/** Re-reads the suggested release bundle immediately (e.g. after shipping). */
export function refreshSuggestedRelease(): Promise<void> {
	return SHARED.read();
}

/** Marks `key` dismissed locally so the tray and nav badge clear immediately. */
export function markSuggestedReleaseDismissed(key: string): void {
	SHARED.markDismissed(key);
}

/** Resets cached state, for tests starting from none. */
export function forgetSuggestedRelease(): void {
	SHARED.forget();
}

class SuggestedReleaseStore {
	private value: SuggestedRelease | null = null;
	private said = "";
	private project: string | null = null;
	private readonly listeners = new Set<() => void>();
	private tick: Resource | null = null;
	private generation = 0;

	readonly forget = (): void => {
		this.generation++;
		this.value = null;
		this.said = "";
		this.project = null;
	};

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		if (this.tick === null) {
			void this.read();
			this.tick = new SystemTimer().setInterval(() => void this.read(), EVERY);
		}
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size === 0) {
				this.tick?.dispose();
				this.tick = null;
			}
		};
	};

	readonly current = (): SuggestedRelease | null =>
		this.project === shownProject() ? this.value : null;

	readonly markDismissed = (key: string): void => {
		if (this.value === null || this.value.key !== key || this.value.dismissed) {
			return;
		}
		const next: SuggestedRelease = { ...this.value, dismissed: true };
		this.value = next;
		this.said = JSON.stringify(next);
		this.notify();
	};

	readonly read = async (): Promise<void> => {
		if (globalThis.document?.visibilityState === "hidden") {
			return;
		}
		const project = shownProject();
		const generation = ++this.generation;
		const fresh = await shipSuggestedRelease().catch(() => null);
		if (
			generation !== this.generation ||
			project !== shownProject() ||
			this.listeners.size === 0 ||
			fresh === null
		) {
			return;
		}
		const said = JSON.stringify(fresh);
		if (this.project === project && said === this.said) {
			return;
		}
		this.project = project;
		this.value = fresh;
		this.said = said;
		this.notify();
	};

	private notify(): void {
		for (const listener of this.listeners) {
			listener();
		}
	}
}

const SHARED = new SuggestedReleaseStore();
