import type { MemoryReading } from "./probe";
import { DEFAULT_MEMORY_GUARDRAILS, type MemoryGuardrails } from "./settings";
import type { HostSample, MemoryTrends } from "./telemetry";

/** How tight memory is, from roomy to dangerous. */
export type MemoryState = "normal" | "watch" | "constrained" | "critical";

const ORDER: MemoryState[] = ["normal", "watch", "constrained", "critical"];

/** Swap growth over `SWAP_WINDOW` that makes memory Critical. */
const SWAP_JUMP = 2 ** 30;
const SWAP_WINDOW = 5 * 60_000;
/** Swapouts sustained this long make memory Constrained. */
const SWAPOUTS_FOR = 60_000;
/** Minutes within which available memory reaching 10% makes it Watch. */
const TREND_MINUTES = 10;

/**
 * The memory state machine: a state is entered as soon as its condition
 * holds and left one step at a time, once the condition has stayed clear
 * for `clearFor` seconds, so a reading at a threshold never flaps.
 */
export class MemoryStates {
	#state: MemoryState = "normal";
	#clearSince: number | null = null;
	#swapoutsSince: number | null = null;
	#swap: [number, number][] = [];
	#changedAt: number | null = null;
	#why: string | null = null;

	get state(): MemoryState {
		return this.#state;
	}

	get changedAt(): number | null {
		return this.#changedAt;
	}

	/** How much swap grew over the last 5 minutes, in bytes. */
	get swapGrowth(): number {
		const oldest = this.#swap[0];
		const newest = this.#swap.at(-1);
		return oldest !== undefined && newest !== undefined
			? Math.max(0, newest[1] - oldest[1])
			: 0;
	}

	/** The condition that last raised the state, in plain words; null while Normal. */
	get why(): string | null {
		return this.#state === "normal" ? null : this.#why;
	}

	/** Reads one sample, returning the state after it. */
	read(
		sample: Pick<HostSample, "at" | "memory" | "rates">,
		trends: MemoryTrends | null,
		clearFor: number,
		guardrails: MemoryGuardrails = DEFAULT_MEMORY_GUARDRAILS,
	): MemoryState {
		const { at, memory } = sample;
		this.#swapoutsSince =
			sample.rates !== null && sample.rates.swapouts > 0
				? (this.#swapoutsSince ?? at)
				: null;
		if (memory.swap !== null) {
			this.#swap.push([at, memory.swap.used]);
			this.#swap = this.#swap.filter(([when]) => at - when <= SWAP_WINDOW);
		}
		const [level, why] = this.#level(at, memory, trends, guardrails);
		const current = ORDER.indexOf(this.#state);
		let next = current;
		if (level > current) {
			next = level;
			this.#why = why;
		}
		if (level >= current) {
			this.#clearSince = null;
		} else {
			this.#clearSince ??= at;
			if (at - this.#clearSince >= clearFor * 1000) {
				next = current - 1;
				this.#clearSince = level < next ? at : null;
			}
		}
		const state = ORDER[next] ?? "normal";
		if (state !== this.#state) {
			this.#state = state;
			this.#changedAt = at;
		}
		return state;
	}

	/** The highest state whose condition holds now, and why. */
	#level(
		at: number,
		memory: MemoryReading,
		trends: MemoryTrends | null,
		guardrails: MemoryGuardrails,
	): [number, string] {
		const share = memory.available / memory.total;
		const oldest = this.#swap[0];
		const newest = this.#swap.at(-1);
		const swapGrew =
			oldest !== undefined && newest !== undefined ? newest[1] - oldest[1] : 0;
		if (memory.pressure === "critical") {
			return [3, "the kernel reports critical memory pressure"];
		}
		if (swapGrew >= SWAP_JUMP) {
			return [3, "swap grew by 1 GB or more in 5 minutes"];
		}
		if (share < guardrails.criticalAvailable) {
			return [
				3,
				`under ${Math.round(guardrails.criticalAvailable * 100)}% of memory is available`,
			];
		}
		if (memory.pressure === "warn") {
			return [2, "the kernel warns of memory pressure"];
		}
		if (
			this.#swapoutsSince !== null &&
			at - this.#swapoutsSince >= SWAPOUTS_FOR
		) {
			return [2, "memory has been swapping out for a minute"];
		}
		if (share < guardrails.constrainedAvailable) {
			return [
				2,
				`under ${Math.round(guardrails.constrainedAvailable * 100)}% of memory is available`,
			];
		}
		if (memory.compressed !== null && memory.compressed >= memory.total * 0.1) {
			return [1, "the compressor holds 10% or more of memory"];
		}
		if (share < guardrails.watchAvailable) {
			return [
				1,
				`under ${Math.round(guardrails.watchAvailable * 100)}% of memory is available`,
			];
		}
		if (
			trends?.tenPercentIn !== null &&
			trends?.tenPercentIn !== undefined &&
			trends.tenPercentIn <= TREND_MINUTES
		) {
			return [1, "available memory reaches 10% within 10 minutes at this rate"];
		}
		return [0, ""];
	}
}
