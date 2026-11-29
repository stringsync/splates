import {
	ewma,
	type HostSample,
	type SampledWorkload,
	SMOOTHING,
} from "./telemetry";

/** Performance-core headroom the governor offers a merge check. */
export interface PerformanceHeadroom {
	/** Logical performance cores on the host. */
	cores: number;
	/** Smoothed performance cores not used by Protected or Normal trees. */
	headroom: number;
}

/** What `GovernorHeadroom` asks of the governor. */
export interface HeadroomGovernor {
	readonly admission: { readonly governing: boolean };
}

/** What `GovernorHeadroom` reads from the host telemetry. */
export interface HeadroomTelemetry {
	samples(): readonly HostSample[];
	performanceCores(): number | null;
}

/**
 * Reads the governor's smoothed performance-core headroom for merge check
 * sizing while `admission` governs; returns null when the flag is off, the
 * governor is not active, the breaker trips, or no workload sample exists yet.
 */
export class GovernorHeadroom {
	constructor(
		private readonly governor: HeadroomGovernor,
		private readonly telemetry: HeadroomTelemetry,
	) {}

	/** Performance cores and smoothed free performance cores, or null to fall back. */
	headroom(): PerformanceHeadroom | null {
		if (!this.governor.admission.governing) {
			return null;
		}
		const cores = this.telemetry.performanceCores();
		if (cores === null || cores <= 0) {
			return null;
		}
		const headroom = smoothedHeadroom(this.telemetry.samples(), cores);
		if (headroom === null) {
			return null;
		}
		return { cores, headroom };
	}
}

/**
 * Smoothed performance-core headroom across `samples` (EWMA with `SMOOTHING`):
 * `cores` less the performance-core CPU used by Protected and Normal trees, or
 * null when no sample carries workload readings or `cores` is not positive.
 */
export function smoothedHeadroom(
	samples: readonly HostSample[],
	cores: number,
): number | null {
	if (cores <= 0) {
		return null;
	}
	let smoothed: number | null = null;
	let previousAt = 0;
	for (const sample of samples) {
		if (sample.workloads === null) {
			continue;
		}
		const free = Math.max(0, cores - protectedAndNormalCores(sample.workloads));
		smoothed =
			smoothed === null
				? free
				: ewma(smoothed, free, sample.at - previousAt, SMOOTHING.ms);
		previousAt = sample.at;
	}
	return smoothed;
}

function protectedAndNormalCores(
	workloads: readonly SampledWorkload[],
): number {
	let used = 0;
	for (const use of workloads) {
		if (use.class === "protected" || use.class === "normal") {
			used += use.performance ?? use.cpu;
		}
	}
	return used;
}
