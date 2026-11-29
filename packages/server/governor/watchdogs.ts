import type { MergeFact } from "./merges";
import { MinuteSeries } from "./minute-series";
import type { Scorecard } from "./scorecard";
import {
	armOf,
	type GovernorTag,
	median,
	percentile,
	STARVED_AFTER_MS,
	STARVED_CPU,
	type Tick,
} from "./windows";

/**
 * The regression watchdogs. `page-api` and `starvation` trip the breaker
 * (`trips`); `loop-lag`, `merge-check`, `merges-per-hour` and `failures`
 * report on the scorecard and are settled by the health watch (#4797) over
 * matched pairs against the legacy arm. `merge-check` stopped tripping at
 * Checkpoint B: merge checks run about 20 s or 140 s by project, so the
 * median of one window's 5 gates passed 1.5× legacy's on about 27% of
 * windows drawn from legacy alone.
 */
export const WATCHDOGS = [
	"loop-lag",
	"page-api",
	"starvation",
	"merge-check",
	"merges-per-hour",
	"failures",
] as const;

export type WatchdogName = (typeof WATCHDOGS)[number];

/** Loop lag p99 over this, in each of the last `LAG_MINUTES` minutes. */
export const LAG_P99_MS = 250;
export const LAG_MINUTES = 5;
/** Page API p95 over this many times the legacy median, in each of the last `API_MINUTES` minutes. */
export const API_FACTOR = 2;
export const API_MINUTES = 10;
/** Merge check median over this many times legacy's, across at least `CHECK_GATES` gates in the governor window. */
export const CHECK_FACTOR = 1.5;
export const CHECK_GATES = 5;
/** Merges per hour this much below legacy, with at least `MERGES_PER_ARM` merges in each arm. */
export const MERGES_DROP = -0.1;
export const MERGES_PER_ARM = 20;
/** Refused merges per hour at least this many times legacy's, with at least `FAILURES_MIN` refusals under the governor. */
export const FAILURES_FACTOR = 2;
export const FAILURES_MIN = 3;

/** How one watchdog stands now. */
export interface WatchdogVerdict {
	name: WatchdogName;
	/** It trips the breaker, as against being a regression the health watch settles. */
	trips: boolean;
	/** `idle` outside `active`, `waiting` without enough to judge, else `ok` or `fired`. */
	state: "idle" | "waiting" | "ok" | "fired";
	/** What it measured, in its own unit, and the line it is held to; null when unknown. */
	value: number | null;
	threshold: number | null;
	detail: string;
}

/**
 * Keeps the last few minutes of loop lag and page API times while the
 * governor is active, and judges every watchdog from those, the current
 * window's merges and the scorecard. It only reports: nothing it says
 * changes what runs.
 */
export class Watchdogs {
	readonly #lag = new MinuteSeries(LAG_MINUTES);
	readonly #api = new MinuteSeries(API_MINUTES);
	#active = false;
	/** The longest-held start under CPU or memory pressure at the last tick, while CPU was low. */
	#starved: { ms: number; cpu: number } | null = null;

	/** Folds in one sample, starting the trailing series over whenever `active` begins. */
	observe(tick: Tick, tag: GovernorTag): void {
		const active = armOf(tag.mode) === "governor";
		if (active !== this.#active) {
			this.#lag.clear();
			this.#api.clear();
			this.#active = active;
		}
		if (!active) {
			this.#starved = null;
			return;
		}
		this.#lag.add(tick.at, tick.lagMs);
		for (const ms of tick.apiMs) {
			this.#api.add(tick.at, ms);
		}
		const held = tick.holds
			.filter((hold) => hold.hold === "cpu" || hold.hold === "memory")
			.map((hold) => tick.at - hold.since);
		const longest = Math.max(0, ...held);
		this.#starved =
			tick.machine === null ? null : { ms: longest, cpu: tick.machine.cpu };
	}

	/**
	 * Every watchdog's verdict at `now`, given the scorecard and the merges
	 * of the governor window under way.
	 */
	verdicts({
		now,
		card,
		windowMerges,
	}: {
		now: number;
		card: Scorecard;
		windowMerges: readonly MergeFact[];
	}): WatchdogVerdict[] {
		if (!this.#active) {
			return WATCHDOGS.map((name) => ({
				name,
				trips: trips(name),
				state: "idle",
				value: null,
				threshold: null,
				detail: "Watches only while the governor is active.",
			}));
		}
		return [
			this.#lagVerdict(now),
			this.#apiVerdict(now, card.legacy.apiP95Ms),
			this.#starvationVerdict(),
			checkVerdict(windowMerges, card.legacy.mergeCheck.medianMs),
			mergesVerdict(card),
			failuresVerdict(card),
		];
	}

	#lagVerdict(now: number): WatchdogVerdict {
		const minutes = this.#lag.last(now, LAG_MINUTES);
		const p99s = minutes.map((values) => percentile(values, 0.99));
		const worst = Math.min(...p99s.map((each) => each ?? 0));
		if (p99s.some((each) => each === null)) {
			return verdict(
				"loop-lag",
				"waiting",
				null,
				LAG_P99_MS,
				`Needs ${LAG_MINUTES} minutes active.`,
			);
		}
		return verdict(
			"loop-lag",
			worst > LAG_P99_MS ? "fired" : "ok",
			worst,
			LAG_P99_MS,
			`Lowest one-minute loop lag p99 over the last ${LAG_MINUTES} minutes.`,
		);
	}

	#apiVerdict(now: number, legacy: number | null): WatchdogVerdict {
		if (legacy === null) {
			return verdict(
				"page-api",
				"waiting",
				null,
				null,
				"No legacy page API p95 yet.",
			);
		}
		const line = legacy * API_FACTOR;
		const minutes = this.#api.last(now, API_MINUTES);
		if (!this.#api.covers(now, API_MINUTES)) {
			return verdict(
				"page-api",
				"waiting",
				null,
				line,
				`Needs ${API_MINUTES} minutes active.`,
			);
		}
		const p95s = minutes.map((values) => percentile(values, 0.95));
		// A minute with no reads is one the page was not slow in.
		const lowest = Math.min(...p95s.map((each) => each ?? 0));
		return verdict(
			"page-api",
			lowest > line ? "fired" : "ok",
			lowest,
			line,
			`Lowest one-minute page API p95 over the last ${API_MINUTES} minutes, against ${API_FACTOR}× legacy's median.`,
		);
	}

	#starvationVerdict(): WatchdogVerdict {
		const seen = this.#starved;
		if (seen === null) {
			return verdict(
				"starvation",
				"waiting",
				null,
				STARVED_AFTER_MS,
				"No machine reading yet.",
			);
		}
		const fired = seen.ms > STARVED_AFTER_MS && seen.cpu < STARVED_CPU;
		return verdict(
			"starvation",
			fired ? "fired" : "ok",
			seen.ms,
			STARVED_AFTER_MS,
			`Longest start held for CPU or memory, in ms, while CPU is under ${STARVED_CPU * 100}%.`,
		);
	}
}

function checkVerdict(
	merges: readonly MergeFact[],
	legacy: number | null,
): WatchdogVerdict {
	const checks = merges.flatMap((merge) =>
		merge.landed && merge.checkMs !== null ? [merge.checkMs] : [],
	);
	if (legacy === null || checks.length < CHECK_GATES) {
		return verdict(
			"merge-check",
			"waiting",
			median(checks),
			legacy === null ? null : legacy * CHECK_FACTOR,
			`Needs ${CHECK_GATES} gates in this window and a legacy median.`,
		);
	}
	const value = median(checks) ?? 0;
	const line = legacy * CHECK_FACTOR;
	return verdict(
		"merge-check",
		value > line ? "fired" : "ok",
		value,
		line,
		`Merge check median this window, against ${CHECK_FACTOR}× legacy's.`,
	);
}

function mergesVerdict(card: Scorecard): WatchdogVerdict {
	const change = card.deltas.mergesPerHour;
	if (
		card.legacy.merges < MERGES_PER_ARM ||
		card.governor.merges < MERGES_PER_ARM ||
		change === null
	) {
		return verdict(
			"merges-per-hour",
			"waiting",
			change,
			MERGES_DROP,
			`Needs ${MERGES_PER_ARM} merges in each arm.`,
		);
	}
	return verdict(
		"merges-per-hour",
		change <= MERGES_DROP ? "fired" : "ok",
		change,
		MERGES_DROP,
		"Change in validated merges per hour, governor against legacy.",
	);
}

function failuresVerdict(card: Scorecard): WatchdogVerdict {
	const governor = card.governor.refusalsPerHour;
	const legacy = card.legacy.refusalsPerHour;
	const refused =
		governor === null ? 0 : Math.round(governor * card.governor.hours);
	if (governor === null || legacy === null || refused < FAILURES_MIN) {
		return verdict(
			"failures",
			"waiting",
			governor,
			legacy === null ? null : legacy * FAILURES_FACTOR,
			`Needs ${FAILURES_MIN} refused merges under the governor and a legacy rate.`,
		);
	}
	const line = Math.max(legacy * FAILURES_FACTOR, Number.EPSILON);
	return verdict(
		"failures",
		governor >= line ? "fired" : "ok",
		governor,
		line,
		`Refused merges per hour, against ${FAILURES_FACTOR}× legacy's.`,
	);
}

function verdict(
	name: WatchdogName,
	state: WatchdogVerdict["state"],
	value: number | null,
	threshold: number | null,
	detail: string,
): WatchdogVerdict {
	return { name, trips: trips(name), state, value, threshold, detail };
}

function trips(name: WatchdogName): boolean {
	return name === "page-api" || name === "starvation";
}
