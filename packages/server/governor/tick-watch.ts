import type { BreakerTrigger } from "./decisions";
import { mean, percent, quantile } from "./format";

/** Why the breaker should trip. */
export interface Trip {
	trigger: BreakerTrigger;
	reason: string;
}

/**
 * Watches the governor's own ticks for what trips its breaker: ticks
 * missed in a row, the event loop running late, and the governor's own
 * CPU. Each check returns the trip it calls for, or null.
 */
export class TickWatch {
	#misses = 0;
	#warmed = false;
	#warmupTicks = 0;
	#lags: number[] = [];
	#lagSince: number | null = null;
	#costs: number[] = [];

	/**
	 * A tick that could not run; the `MISSES`th in a row trips. While
	 * `waiting` is true (telemetry has not produced its first sample yet),
	 * up to `WARMUP_TICKS` ticks pass without counting as misses so server
	 * boot does not trip the breaker.
	 */
	missed(why: string, { waiting = false } = {}): Trip | null {
		if (waiting && !this.#warmed) {
			this.#warmupTicks++;
			if (this.#warmupTicks <= WARMUP_TICKS) {
				return null;
			}
			this.#warmed = true;
		}
		this.#misses++;
		if (this.#misses < (this.lagging ? LAGGING_MISSES : MISSES)) {
			return null;
		}
		this.#misses = 0;
		return {
			trigger: "missed-ticks",
			reason: `${MISSES} ticks in a row were missed: ${why}`,
		};
	}

	/** A tick that ran on a new sample. */
	ran(): void {
		this.#misses = 0;
		this.#warmed = true;
	}

	/** Clears the miss and lag windows, as leaving a deciding mode does. */
	reset(): void {
		this.#misses = 0;
		this.#lags = [];
		this.#lagSince = null;
	}

	/**
	 * A tick `lag` ms late at `at`; a rolling p99 over `LAG_LIMIT` for
	 * `LAG_FOR` trips, unless `trip` is false, when it only keeps the
	 * reading for `lagging`.
	 */
	late(lag: number, at: number, { trip = true } = {}): Trip | null {
		this.#lags.push(Math.max(0, lag));
		if (this.#lags.length > LAG_WINDOW) {
			this.#lags.splice(0, this.#lags.length - LAG_WINDOW);
		}
		const p99 = quantile(this.#lags, 0.99);
		this.#lagSince = p99 > LAG_LIMIT ? (this.#lagSince ?? at) : null;
		if (!trip || this.#lagSince === null || at - this.#lagSince < LAG_FOR) {
			return null;
		}
		this.#lagSince = null;
		this.#lags = [];
		return {
			trigger: "loop-lag",
			reason: `loop lag p99 ${Math.round(p99)} ms over ${LAG_LIMIT} ms for 30 s`,
		};
	}

	/**
	 * Whether the event loop is running late: the rolling p99 over
	 * `LAG_LIMIT`. Ticks then take longer and fall behind because the server
	 * is late, not because the governor did more work, so the cost check
	 * waits and missed ticks need `LAGGING_MISSES` in a row.
	 */
	get lagging(): boolean {
		return quantile(this.#lags, 0.99) > LAG_LIMIT;
	}

	/** A tick that took `ms` of the governor's own work. */
	spent(ms: number): void {
		this.#costs.push(ms);
		if (this.#costs.length > COST_FOR) {
			this.#costs.splice(0, this.#costs.length - COST_FOR);
		}
	}

	/** The ms per tick the governor spent over the last minute. */
	get cost(): number {
		return mean(this.#costs);
	}

	/**
	 * Trips when the governor's ticks plus the telemetry's `sampling` ms
	 * per sample, over the last minute, are over `COST_LIMIT` of one core.
	 */
	overCost(sampling: number[], tick: number): Trip | null {
		const recent = sampling.slice(-COST_FOR);
		if (
			recent.length < COST_FOR ||
			this.#costs.length < COST_FOR ||
			this.lagging
		) {
			return null;
		}
		const share = (mean(recent) + this.cost) / tick;
		if (share <= COST_LIMIT) {
			return null;
		}
		this.#costs = [];
		return {
			trigger: "cost",
			reason: `the governor used ${percent(share)} of one core for a minute, over its ${percent(COST_LIMIT)}`,
		};
	}
}

/** Consecutive missed ticks that trip the breaker. */
const MISSES = 3;
/** Consecutive missed ticks that trip it while the loop lags: 30 s with no tick. */
const LAGGING_MISSES = 30;
/**
 * Ticks after boot during which missing telemetry samples are ignored
 * while the server finishes starting up; the first sample ends warm-up
 * early.
 */
export const WARMUP_TICKS = 15;
/**
 * Loop lag whose rolling p99 trips the breaker once sustained for
 * `LAG_FOR`; over `LAG_WINDOW` ticks, so a lone pause is not the p99.
 */
const LAG_LIMIT = 1000;
const LAG_FOR = 30_000;
const LAG_WINDOW = 300;
/** The governor's own share of one core that trips the breaker once sustained for `COST_FOR` ticks. */
const COST_LIMIT = 0.02;
const COST_FOR = 60;
