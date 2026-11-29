import type { Bands } from "./settings";

/**
 * Where smoothed host CPU sits against the target: Green well under it,
 * Near just under, Over once it stays at the target, Hot once it stays
 * well past.
 */
export type Band = "green" | "near" | "over" | "hot";

/**
 * The CPU control law's band, with hysteresis: Near, Over and Hot are
 * entered only once smoothed CPU has stayed past their line for their time,
 * and left only once it has stayed under a lower line for theirs, so a
 * reading that hovers at a line never flaps. Leaving Over lands in Near,
 * and Green follows once Near's own leave has held.
 */
export class CpuBands {
	#band: Band = "green";
	/** Since when each condition has held without a break, as epoch ms; null when it does not hold. */
	#nearSince: number | null = null;
	#nearClearSince: number | null = null;
	#overSince: number | null = null;
	#hotSince: number | null = null;
	#overClearSince: number | null = null;
	#hotClearSince: number | null = null;
	#changedAt: number | null = null;

	get band(): Band {
		return this.#band;
	}

	/** When the band last changed, as epoch ms; null before any change. */
	get changedAt(): number | null {
		return this.#changedAt;
	}

	/** How long smoothed CPU has stayed at the target, in ms; 0 when under it. */
	overFor(at: number): number {
		return this.#overSince === null ? 0 : at - this.#overSince;
	}

	/** Reads `smoothed`, the share of all cores, at `at`, returning the band after it. */
	read(smoothed: number, at: number, bands: Bands): Band {
		this.#nearSince = since(
			this.#nearSince,
			smoothed >= bands.near.enter.at,
			at,
		);
		this.#nearClearSince = since(
			this.#nearClearSince,
			smoothed <= bands.near.leave.at,
			at,
		);
		this.#overSince = since(
			this.#overSince,
			smoothed >= bands.over.enter.at,
			at,
		);
		this.#hotSince = since(this.#hotSince, smoothed >= bands.hot.enter.at, at);
		this.#overClearSince = since(
			this.#overClearSince,
			smoothed <= bands.over.leave.at,
			at,
		);
		this.#hotClearSince = since(
			this.#hotClearSince,
			smoothed <= bands.hot.leave.at,
			at,
		);
		const held = (start: number | null, seconds: number) =>
			start !== null && at - start >= seconds * 1000;
		let band = this.#band;
		if (band === "hot" && held(this.#hotClearSince, bands.hot.leave.for)) {
			band = "over";
		}
		if (band === "over" && held(this.#overClearSince, bands.over.leave.for)) {
			band = "near";
		}
		if (held(this.#hotSince, bands.hot.enter.for)) {
			band = "hot";
		} else if (band !== "hot" && held(this.#overSince, bands.over.enter.for)) {
			band = "over";
		}
		if (band === "near" && held(this.#nearClearSince, bands.near.leave.for)) {
			band = "green";
		} else if (
			band === "green" &&
			held(this.#nearSince, bands.near.enter.for)
		) {
			band = "near";
		}
		if (band !== this.#band) {
			this.#band = band;
			this.#changedAt = at;
		}
		return band;
	}
}

function since(
	start: number | null,
	holds: boolean,
	at: number,
): number | null {
	return holds ? (start ?? at) : null;
}
