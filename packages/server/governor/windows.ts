import type { QueueDemand } from "../queue";
import { ATTRIBUTIONS, type Attribution } from "./attribution";
import type { QueueHold } from "./observe";
import { ShareSeries } from "./share-series";

/** The governor's mode, as `governor.json` (#4781) sets it. */
export type GovernorMode = "off" | "observe" | "simulate" | "active";

/** What a window's numbers are compared as: legacy behavior, or the governor acting. */
export type Arm = "legacy" | "governor";

/** The mode and flags in force, which tag every window. */
export interface GovernorTag {
	mode: GovernorMode;
	/** The flags that are on, sorted. */
	flags: string[];
}

/** Only `active` acts; `off`, `observe` and `simulate` all behave as legacy. */
export function armOf(mode: GovernorMode): Arm {
	return mode === "active" ? "governor" : "legacy";
}

/** One live task in one sample. */
export interface TaskTick {
	/** The project it is in, by slug. */
	project: string;
	task: string;
	attribution: Attribution;
	/** Its card asks to run a command only because the machine is busy. */
	busyCard: boolean;
	/** The conversation and reply the busy card is in, so one card counts once. */
	cardKey?: string;
}

/** One queued start held back in one sample. */
export interface HoldTick {
	/** Its held conversation. */
	id: string;
	hold: QueueHold;
	/** When it began waiting, as epoch ms. */
	since: number;
}

/** What the host showed at one sampled second, across every project. */
export interface Tick {
	/** As epoch ms. */
	at: number;
	/** The wall time this sample stands for, in seconds: the gap since the last, capped. */
	seconds: number;
	tasks: TaskTick[];
	holds: HoldTick[];
	/** The queue's demand at its last check; null when the project has no queue. */
	demand: QueueDemand | null;
	/** Host CPU and memory shares, from 0 to 1; null when unread. */
	machine: { cpu: number; memory: number } | null;
	/** How late this sample's tick fired, in ms: the server's loop lag. */
	lagMs: number;
	/** How long each page API read answered since the last sample took, in ms. */
	apiMs: number[];
	/** How long each start the governor's gate let through since the last sample waited, in ms. */
	admissionWaitsMs?: number[];
}

/** A start held this long while CPU sits under `STARVED_CPU` counts as starved. */
export const STARVED_AFTER_MS = 20 * 60_000;
export const STARVED_CPU = 0.7;

/** A window never spans more than this; a mode or flag change closes it sooner. */
export const WINDOW_MS = 60 * 60_000;

/** How many live tasks count as the machine being in real use, for #4797's matching. */
export const BUSY_TASKS = 2;

/** The host's telemetry over one stretch under one governor mode and flag set. */
export interface BottleneckWindow {
	version: 1;
	/** ISO times it began and ended. */
	start: string;
	end: string;
	mode: GovernorMode;
	flags: string[];
	arm: Arm;
	/** Samples taken. */
	samples: number;
	/** Wall seconds covered. */
	seconds: number;
	/** Task-seconds in each category, unattributed included; they sum to `taskSeconds`. */
	attributed: Record<Attribution, number>;
	taskSeconds: number;
	/** The same task-seconds, by project slug. */
	projects: Record<string, Record<Attribution, number>>;
	/** Live tasks per sample. */
	live: { mean: number; peak: number };
	/** Seconds with at least `BUSY_TASKS` live tasks. */
	busySeconds: number;
	queue: {
		/** Start-seconds held, by why. */
		heldSeconds: Record<QueueHold, number>;
		/** Start-seconds held for CPU or memory: resource-related queue latency. */
		resourceSeconds: number;
		/** Per sample: work that wanted to run (live, ready and reserve-held) against what ran (live and starting). */
		wanted: { mean: number; peak: number };
		admitted: { mean: number; peak: number };
		/** Seconds in which more wanted to run than was admitted. */
		constrainedSeconds: number;
		/**
		 * Starts the governor's admission gate let through, and how long they
		 * waited there; absent from windows kept before it.
		 */
		admission?: { count: number; meanWaitMs: number; p95WaitMs: number };
	};
	utilization: {
		cpu: Utilization;
		memory: Utilization;
	};
	lag: { p99Ms: number; maxMs: number };
	/** Page API reads answered, and their p95. */
	api: { count: number; p95Ms: number };
	/** Distinct held starts that went past `STARVED_AFTER_MS` with CPU under `STARVED_CPU`. */
	starved: number;
	interventions: {
		/** Distinct `Reason: busy` run-command cards seen, and task-seconds spent waiting on them. */
		busyCards: number;
		busyCardSeconds: number;
		/** Times the queue began holding for a busy machine, and seconds it held. */
		busyHolds: number;
		busyHoldSeconds: number;
	};
}

/** Peak and sustained use: the highest sample, and the highest one-minute mean. */
export interface Utilization {
	peak: number;
	sustained: number;
	mean: number;
}

/**
 * Sums one project's samples into windows: each closes once `WINDOW_MS`
 * has passed since it began, or when the mode or flags change, so a window
 * holds one governor tag only. Purely additive bookkeeping.
 */
export class WindowAccumulator {
	#open: Building | null = null;
	/** Held starts already counted as starved, by held conversation, across windows. */
	readonly #starved = new Set<string>();
	/** Busy cards already counted, across windows. */
	readonly #cards = new Set<string>();
	/** Whether the queue held for a busy machine at the last sample. */
	#wasBusy = false;

	/**
	 * Adds `tick` under `tag`, returning the window it closed first, if the
	 * tag changed or the window ran its length.
	 */
	add(tick: Tick, tag: GovernorTag): BottleneckWindow | null {
		let closed: BottleneckWindow | null = null;
		if (
			this.#open !== null &&
			(!sameTag(this.#open.tag, tag) || tick.at - this.#open.start >= WINDOW_MS)
		) {
			closed = this.close(tick.at);
		}
		this.#open ??= begun(tick.at, tag);
		this.#fold(this.#open, tick);
		return closed;
	}

	/** The window under way, as it would close now; null before the first sample. */
	peek(at: number): BottleneckWindow | null {
		return this.#open === null ? null : finish(this.#open, at);
	}

	/** Closes the window under way at `at`, returning it; null when none is open. */
	close(at: number): BottleneckWindow | null {
		const current = this.#open;
		this.#open = null;
		return current === null ? null : finish(current, at);
	}

	#fold(window: Building, tick: Tick): void {
		const seconds = tick.seconds;
		window.samples += 1;
		window.seconds += seconds;
		window.end = tick.at;
		for (const task of tick.tasks) {
			window.attributed[task.attribution] += seconds;
			window.taskSeconds += seconds;
			const project = window.projects[task.project] ?? zeroes();
			project[task.attribution] += seconds;
			window.projects[task.project] = project;
			if (task.busyCard) {
				window.busyCardSeconds += seconds;
				const key = task.cardKey ?? `${task.project}/${task.task}`;
				if (!this.#cards.has(key)) {
					this.#cards.add(key);
					window.busyCards += 1;
				}
			}
		}
		const live = tick.tasks.length;
		window.live.push(live);
		if (live >= BUSY_TASKS) {
			window.busySeconds += seconds;
		}
		for (const hold of tick.holds) {
			window.held[hold.hold] += seconds;
			if (
				(hold.hold === "cpu" || hold.hold === "memory") &&
				tick.at - hold.since >= STARVED_AFTER_MS &&
				tick.machine !== null &&
				tick.machine.cpu < STARVED_CPU &&
				!this.#starved.has(hold.id)
			) {
				this.#starved.add(hold.id);
				window.starved += 1;
			}
		}
		const ids = new Set(tick.holds.map((hold) => hold.id));
		for (const id of this.#starved) {
			if (!ids.has(id)) {
				this.#starved.delete(id);
			}
		}
		const busy = tick.demand?.busy === true;
		if (busy) {
			window.busyHoldSeconds += seconds;
			if (!this.#wasBusy) {
				window.busyHolds += 1;
			}
		}
		this.#wasBusy = busy;
		const demand = tick.demand;
		const wanted =
			live + (demand === null ? 0 : demand.ready + demand.reserved);
		const admitted = live + (demand === null ? 0 : demand.starting);
		window.wanted.push(wanted);
		window.admitted.push(admitted);
		if (wanted > admitted) {
			window.constrainedSeconds += seconds;
		}
		if (tick.machine !== null) {
			window.cpu.add(tick.at, tick.machine.cpu);
			window.memory.add(tick.at, tick.machine.memory);
		}
		window.lags.push(tick.lagMs);
		window.api.push(...tick.apiMs);
		window.admissionWaits.push(...(tick.admissionWaitsMs ?? []));
	}
}

interface Building {
	tag: GovernorTag;
	start: number;
	end: number;
	samples: number;
	seconds: number;
	attributed: Record<Attribution, number>;
	taskSeconds: number;
	projects: Record<string, Record<Attribution, number>>;
	live: number[];
	busySeconds: number;
	held: Record<QueueHold, number>;
	wanted: number[];
	admitted: number[];
	constrainedSeconds: number;
	admissionWaits: number[];
	cpu: ShareSeries;
	memory: ShareSeries;
	lags: number[];
	api: number[];
	starved: number;
	busyCards: number;
	busyCardSeconds: number;
	busyHolds: number;
	busyHoldSeconds: number;
}

function begun(at: number, tag: GovernorTag): Building {
	return {
		tag,
		start: at,
		end: at,
		samples: 0,
		seconds: 0,
		attributed: zeroes(),
		taskSeconds: 0,
		projects: {},
		live: [],
		busySeconds: 0,
		held: { cpu: 0, memory: 0, paused: 0, starting: 0 },
		wanted: [],
		admitted: [],
		constrainedSeconds: 0,
		admissionWaits: [],
		cpu: new ShareSeries(),
		memory: new ShareSeries(),
		lags: [],
		api: [],
		starved: 0,
		busyCards: 0,
		busyCardSeconds: 0,
		busyHolds: 0,
		busyHoldSeconds: 0,
	};
}

function finish(window: Building, at: number): BottleneckWindow {
	return {
		version: 1,
		start: new Date(window.start).toISOString(),
		end: new Date(
			Math.max(window.end, Math.min(at, window.start + WINDOW_MS)),
		).toISOString(),
		mode: window.tag.mode,
		flags: window.tag.flags,
		arm: armOf(window.tag.mode),
		samples: window.samples,
		seconds: round(window.seconds),
		attributed: mapValues(window.attributed, round),
		taskSeconds: round(window.taskSeconds),
		projects: Object.fromEntries(
			Object.entries(window.projects).map(([slug, seconds]) => [
				slug,
				mapValues(seconds, round),
			]),
		),
		live: spread(window.live),
		busySeconds: round(window.busySeconds),
		queue: {
			heldSeconds: mapValues(window.held, round),
			resourceSeconds: round(window.held.cpu + window.held.memory),
			wanted: spread(window.wanted),
			admitted: spread(window.admitted),
			constrainedSeconds: round(window.constrainedSeconds),
			admission: {
				count: window.admissionWaits.length,
				meanWaitMs: Math.round(
					window.admissionWaits.length === 0
						? 0
						: window.admissionWaits.reduce((total, each) => total + each, 0) /
								window.admissionWaits.length,
				),
				p95WaitMs: Math.round(percentile(window.admissionWaits, 0.95) ?? 0),
			},
		},
		utilization: { cpu: window.cpu.summary(), memory: window.memory.summary() },
		lag: {
			p99Ms: Math.round(percentile(window.lags, 0.99) ?? 0),
			maxMs: Math.round(Math.max(0, ...window.lags)),
		},
		api: {
			count: window.api.length,
			p95Ms: Math.round(percentile(window.api, 0.95) ?? 0),
		},
		starved: window.starved,
		interventions: {
			busyCards: window.busyCards,
			busyCardSeconds: round(window.busyCardSeconds),
			busyHolds: window.busyHolds,
			busyHoldSeconds: round(window.busyHoldSeconds),
		},
	};
}

function zeroes(): Record<Attribution, number> {
	const all = {} as Record<Attribution, number>;
	for (const category of ATTRIBUTIONS) {
		all[category] = 0;
	}
	return all;
}

function sameTag(one: GovernorTag, other: GovernorTag): boolean {
	return (
		one.mode === other.mode &&
		one.flags.length === other.flags.length &&
		one.flags.every((flag, at) => other.flags[at] === flag)
	);
}

function spread(values: number[]): { mean: number; peak: number } {
	return values.length === 0
		? { mean: 0, peak: 0 }
		: {
				mean: round3(
					values.reduce((sum, each) => sum + each, 0) / values.length,
				),
				peak: Math.max(...values),
			};
}

/** The `quantile` of `values` by nearest rank; null for none. */
export function percentile(
	values: readonly number[],
	quantile: number,
): number | null {
	if (values.length === 0) {
		return null;
	}
	const sorted = [...values].sort((left, right) => left - right);
	const rank = Math.min(
		sorted.length - 1,
		Math.max(0, Math.ceil(quantile * sorted.length) - 1),
	);
	return sorted[rank] ?? null;
}

/** The median of `values`; null for none. */
export function median(values: readonly number[]): number | null {
	if (values.length === 0) {
		return null;
	}
	const sorted = [...values].sort((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? (sorted[middle] ?? null)
		: ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function mapValues<K extends string>(
	record: Record<K, number>,
	map: (value: number) => number,
): Record<K, number> {
	const out = {} as Record<K, number>;
	for (const key of Object.keys(record) as K[]) {
		out[key] = map(record[key]);
	}
	return out;
}

function round(value: number): number {
	return Math.round(value * 10) / 10;
}

function round3(value: number): number {
	return Math.round(value * 1000) / 1000;
}
