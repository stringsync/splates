import type { RunState, Waiting } from "@splates/server/ship";
import type { Resource } from "core/disposable";
import { Duration, SystemTimer } from "core/time";
import { useSyncExternalStore } from "react";
import { shipRuns, shipWaiting } from "./api/ship";
import { shownProject } from "./project-places";
import { SHIP_BUS } from "./ship-run-bus";

/** How often the nav asks what ship prompts are open. */
const EVERY = Duration.secs(5);

const NONE: Waiting[] = [];

/** Every prompt a ship run has open, for a nav to count; none until the server says. */
export function useShipsWaiting(): Waiting[] {
	// Every caller shares one poll.
	return useSyncExternalStore(SHARED.subscribe, SHARED.current, () => NONE);
}

/** Whether a ship run is under way, for a nav to spin; false until the server says. */
export function useShipsRunning(): boolean {
	return useSyncExternalStore(SHARED.subscribe, SHARED.isRunning, () => false);
}

/** Whether the newest ship run stopped on a failure, still the active ship. */
export function useShipFailed(): boolean {
	return useSyncExternalStore(SHARED.subscribe, SHARED.isFailed, () => false);
}

/** Whether opening Ships will show the newest successful run's unread recap. */
export function useShipRecapReady(): boolean {
	return useSyncExternalStore(SHARED.subscribe, SHARED.recapReady, () => false);
}

/** Every ship run kept for the shown project, newest first, or null until read. */
export function useShipRuns(): readonly RunState[] | null {
	return useSyncExternalStore(SHARED.subscribe, SHARED.knownRuns, () => null);
}

/** The runs the nav poll already read for the shown project, or null until read. */
export function knownShipRuns(): readonly RunState[] | null {
	return SHARED.knownRuns();
}

/**
 * The ship opening `#ships` should land on right away from what the nav poll
 * already knows (running, failed, or an unread successful recap), or null.
 */
export function knownActiveShip(): RunState | null {
	const runs = SHARED.knownRuns();
	if (runs === null) {
		return null;
	}
	const running = runs.find((run) => run.status === "running");
	if (running !== undefined) {
		return running;
	}
	const latest = runs.at(0);
	if (
		latest?.status === "failed" ||
		(latest?.status === "done" && latest.recapSeen === undefined)
	) {
		return latest;
	}
	return null;
}

/** The running or failed ship shown under "Shipping now", if already known. */
export function knownShippedActive(): RunState | null {
	const runs = SHARED.knownRuns();
	if (runs === null) {
		return null;
	}
	const running = runs.find((run) => run.status === "running");
	if (running !== undefined) {
		return running;
	}
	const latest = runs.at(0);
	return latest?.status === "failed" ? latest : null;
}

/** The ship prompts open, asked every few seconds while anything listens. */
class ShipsWaiting {
	// A poll, not a stream: the page's streams already take most of the few
	// connections a browser keeps to one server, and a request queued behind
	// them never goes out.
	private waiting = NONE;
	private said = "[]";
	private runsSaid = "";
	private running = false;
	private recap = false;
	private failed = false;
	private runs: readonly RunState[] | null = null;
	private project: string | null = null;
	private readonly listeners = new Set<() => void>();
	private tick: Resource | null = null;
	private offBus: (() => void) | null = null;

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		if (this.tick === null) {
			void this.read();
			this.tick = new SystemTimer().setInterval(() => void this.read(), EVERY);
			this.offBus = SHIP_BUS.on("run", ({ state }) => this.moved(state));
		}
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size === 0) {
				this.tick?.dispose();
				this.tick = null;
				this.offBus?.();
				this.offBus = null;
				this.runs = null;
				this.runsSaid = "";
				this.project = null;
			}
		};
	};

	readonly current = (): Waiting[] => this.waiting;

	readonly isRunning = (): boolean => this.running;

	readonly isFailed = (): boolean => this.failed;

	readonly recapReady = (): boolean => !this.running && this.recap;

	readonly knownRuns = (): readonly RunState[] | null =>
		this.project === shownProject() ? this.runs : null;

	private moved(state: RunState): void {
		const project = shownProject();
		const prior = this.project === project ? (this.runs ?? []) : [];
		const index = prior.findIndex((each) => each.id === state.id);
		const next =
			index === -1
				? [...prior, state].sort((one, other) => other.started - one.started)
				: prior.map((each, at) => (at === index ? state : each));
		this.applyRuns(project, next, null);
	}

	private async read(): Promise<void> {
		if (globalThis.document?.visibilityState === "hidden") {
			return;
		}
		const project = shownProject();
		const [fresh, runs] = await Promise.all([
			shipWaiting().catch(() => null),
			shipRuns().catch(() => null),
		]);
		if (project !== shownProject() || this.listeners.size === 0) {
			return;
		}
		this.applyRuns(project, runs, fresh);
	}

	private applyRuns(
		project: string | null,
		runs: readonly RunState[] | null,
		fresh: Waiting[] | null,
	): void {
		const said = fresh === null ? this.said : JSON.stringify(fresh);
		const runsSaid = runs === null ? this.runsSaid : JSON.stringify(runs);
		const runsChanged =
			runs !== null &&
			(this.project !== project ||
				this.runs === null ||
				runsSaid !== this.runsSaid);
		const running =
			runs === null
				? this.running
				: runs.some((run) => run.status === "running");
		const latest = runs?.at(0);
		const recap =
			runs === null
				? this.recap
				: latest?.status === "done" && latest.recapSeen === undefined;
		const failed = runs === null ? this.failed : latest?.status === "failed";
		const waitingChanged = fresh !== null && said !== this.said;
		if (
			!runsChanged &&
			!waitingChanged &&
			running === this.running &&
			recap === this.recap &&
			failed === this.failed
		) {
			return;
		}
		if (runsChanged && runs !== null) {
			this.runs = runs;
			this.runsSaid = runsSaid;
			this.project = project;
		}
		if (fresh !== null) {
			this.waiting = fresh;
			this.said = said;
		}
		this.running = running;
		this.recap = recap;
		this.failed = failed;
		for (const listener of this.listeners) {
			listener();
		}
	}
}

const SHARED = new ShipsWaiting();
