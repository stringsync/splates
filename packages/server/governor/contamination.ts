import type { Pressure } from "./probe";
import type { HostSample } from "./telemetry";

/** A rule a run broke, naming what was wrong with the machine during it. */
export type Rule =
	| "other-cpu"
	| "other-cpu-peak"
	| "performance-cores"
	| "memory-pressure"
	| "swap"
	| "thermal"
	| "battery"
	| "breaker"
	| "drain-timeout"
	| "lease-timeout"
	| "governor-stopped"
	| "heartbeat-lost"
	| "no-telemetry";

/** One rule a run broke: which, when first, and the sample it broke on. */
export interface Contamination {
	rule: Rule;
	at: number;
	detail: string;
	sample: LeaseSample | null;
}

/**
 * What one second of an exclusive run looked like, as the contamination
 * rules read it.
 */
export interface LeaseSample {
	at: number;
	/** Every other workload's CPU, as a share of all cores, 0 to 1. */
	other: number;
	/** The benchmark's own CPU, in cores. */
	cpu: number;
	/** The benchmark's CPU on performance cores, in cores; null where unknown. */
	performance: number | null;
	pressure: Pressure | null;
	/** Swap-outs a second since the sample before; null where unknown. */
	swapouts: number | null;
	/** Whether a thermal or performance warning is recorded; null where unknown. */
	thermal: boolean | null;
	/** Whether the Mac runs on battery; null where unknown. */
	battery: boolean | null;
}

/** The machine's thermal state and power source, as last read. */
export interface Environment {
	thermal: boolean | null;
	battery: boolean | null;
}

export const UNKNOWN_ENVIRONMENT: Environment = {
	thermal: null,
	battery: null,
};

/**
 * `sample` as the rules read it, the benchmark being `benchmark` (a
 * workload id) and the machine's thermal state and power source `env`.
 */
export function leaseSampleOf(
	sample: HostSample,
	benchmark: string,
	env: Environment,
): LeaseSample {
	const own = sample.workloads?.find((each) => each.id === benchmark);
	const cores = Math.max(1, sample.cores.length);
	const cpu = own?.cpu ?? 0;
	return {
		at: sample.at,
		other: Math.max(0, sample.cpu - cpu / cores),
		cpu,
		performance: own?.performance ?? null,
		pressure: sample.memory.pressure,
		swapouts: sample.rates?.swapouts ?? null,
		thermal: env.thermal,
		battery: env.battery,
	};
}

/** The rules, as the design settles them. */
export const RULES = {
	/** Other work's CPU over this share... */
	otherOver: 0.1,
	/** ...in more than this share of samples, contaminates. */
	otherOverShare: 0.05,
	/** Any sample with other work's CPU over this share contaminates. */
	otherPeak: 0.25,
	/** The benchmark's share of its CPU on performance cores under this contaminates. */
	performanceShare: 0.9,
	/** Under this much CPU, in cores, the performance share is not judged. */
	performanceMinCpu: 0.05,
} as const;

/** A run's verdict: clean, or inconclusive with every rule it broke. */
export interface RunVerdict {
	verdict: "clean" | "inconclusive";
	reasons: Contamination[];
	samples: number;
	summary: {
		/** Other work's CPU share: mean, highest, and the share of samples over 10%. */
		other: { mean: number; max: number; overShare: number } | null;
		/** The benchmark's share of its CPU on performance cores; null where unknown. */
		performance: number | null;
	};
}

/**
 * Judges `samples`, one run's, by the contamination rules, adding
 * `extra` (a breaker trip, a timeout) the lease itself recorded.
 */
export function judge(
	samples: readonly LeaseSample[],
	extra: readonly Contamination[] = [],
): RunVerdict {
	const reasons: Contamination[] = [...extra];
	if (samples.length === 0) {
		reasons.push({
			rule: "no-telemetry",
			at: extra[0]?.at ?? 0,
			detail: "no telemetry was read during the run",
			sample: null,
		});
		return {
			verdict: "inconclusive",
			reasons,
			samples: 0,
			summary: { other: null, performance: null },
		};
	}
	const over = samples.filter((each) => each.other > RULES.otherOver);
	const overShare = over.length / samples.length;
	if (overShare > RULES.otherOverShare) {
		const first = over[0] as LeaseSample;
		reasons.push({
			rule: "other-cpu",
			at: first.at,
			detail: `other work's CPU was over ${pct(RULES.otherOver)} in ${pct(overShare)} of samples`,
			sample: first,
		});
	}
	const peak = samples.find((each) => each.other > RULES.otherPeak);
	if (peak !== undefined) {
		reasons.push({
			rule: "other-cpu-peak",
			at: peak.at,
			detail: `other work's CPU reached ${pct(peak.other)}`,
			sample: peak,
		});
	}
	const performance = performanceShare(samples);
	if (performance !== null && performance < RULES.performanceShare) {
		reasons.push({
			rule: "performance-cores",
			at: samples[0]?.at ?? 0,
			detail: `only ${pct(performance)} of the benchmark's CPU ran on performance cores`,
			sample: null,
		});
	}
	const pressed = samples.find(
		(each) => each.pressure === "warn" || each.pressure === "critical",
	);
	if (pressed !== undefined) {
		reasons.push({
			rule: "memory-pressure",
			at: pressed.at,
			detail: `memory pressure reached ${pressed.pressure}`,
			sample: pressed,
		});
	}
	const swapped = samples.find((each) => (each.swapouts ?? 0) > 0);
	if (swapped !== undefined) {
		reasons.push({
			rule: "swap",
			at: swapped.at,
			detail: "the machine swapped out",
			sample: swapped,
		});
	}
	const hot = samples.find((each) => each.thermal === true);
	if (hot !== undefined) {
		reasons.push({
			rule: "thermal",
			at: hot.at,
			detail: "a thermal warning was recorded",
			sample: hot,
		});
	}
	const unplugged = samples.find((each) => each.battery === true);
	if (unplugged !== undefined) {
		reasons.push({
			rule: "battery",
			at: unplugged.at,
			detail: "the Mac ran on battery",
			sample: unplugged,
		});
	}
	reasons.sort((one, other) => one.at - other.at);
	const others = samples.map((each) => each.other);
	return {
		verdict: reasons.length === 0 ? "clean" : "inconclusive",
		reasons,
		samples: samples.length,
		summary: {
			other: {
				mean: round(
					others.reduce((sum, each) => sum + each, 0) / others.length,
				),
				max: round(Math.max(...others)),
				overShare: round(overShare),
			},
			performance: performance === null ? null : round(performance),
		},
	};
}

/** The benchmark's share of its CPU on performance cores, over the samples that knew it. */
function performanceShare(samples: readonly LeaseSample[]): number | null {
	let cpu = 0;
	let performance = 0;
	for (const each of samples) {
		if (each.performance !== null && each.cpu > 0) {
			cpu += each.cpu;
			performance += each.performance;
		}
	}
	// Too little CPU to judge where it ran: a benchmark mostly waiting on I/O.
	if (cpu / samples.length < RULES.performanceMinCpu) {
		return null;
	}
	return Math.min(1, performance / cpu);
}

/** Which side of a comparison a run measured. */
export type Arm = "run" | "baseline" | "candidate";

/** One run in a lease: its arm, how long it took, how it exited, and its verdict. */
export interface RunRecord {
	arm: Arm;
	start: number;
	end: number;
	ms: number;
	exitCode: number;
	verdict: RunVerdict;
}

/** The fewest clean pairs a comparison is judged on. */
export const MIN_CLEAN_PAIRS = 3;

/** A baseline-versus-candidate comparison over the clean pairs of one lease. */
export interface Comparison {
	verdict: "clean" | "inconclusive";
	/** Why it is inconclusive; null when clean. */
	reason: string | null;
	pairs: number;
	cleanPairs: number;
	/** Each pair in order: whether it was clean, and candidate less baseline in ms. */
	each: {
		clean: boolean;
		baselineMs: number;
		candidateMs: number;
		diffMs: number;
	}[];
	/** Over the clean pairs: the median candidate less baseline in ms, and as a ratio of baseline. */
	medianDiffMs: number | null;
	medianRatio: number | null;
	/** The clean pairs' smallest and largest difference in ms. */
	spread: { min: number; max: number } | null;
}

/**
 * Pairs `runs`, alternating baseline and candidate, in order: each pair is
 * clean only when both of its runs are and both exited 0, and only clean
 * pairs are compared. Inconclusive under `MIN_CLEAN_PAIRS` clean pairs.
 */
export function compare(runs: readonly RunRecord[]): Comparison {
	const baselines = runs.filter((run) => run.arm === "baseline");
	const candidates = runs.filter((run) => run.arm === "candidate");
	const each: Comparison["each"] = [];
	for (let i = 0; i < Math.min(baselines.length, candidates.length); i++) {
		const baseline = baselines[i] as RunRecord;
		const candidate = candidates[i] as RunRecord;
		each.push({
			clean: [baseline, candidate].every(
				(run) => run.verdict.verdict === "clean" && run.exitCode === 0,
			),
			baselineMs: baseline.ms,
			candidateMs: candidate.ms,
			diffMs: candidate.ms - baseline.ms,
		});
	}
	const clean = each.filter((pair) => pair.clean);
	const diffs = clean.map((pair) => pair.diffMs);
	const ratios = clean.map((pair) =>
		pair.baselineMs === 0 ? 0 : pair.diffMs / pair.baselineMs,
	);
	const enough = clean.length >= MIN_CLEAN_PAIRS;
	return {
		verdict: enough ? "clean" : "inconclusive",
		reason: enough
			? null
			: `${clean.length} of ${each.length} pairs were clean; ${MIN_CLEAN_PAIRS} are needed`,
		pairs: each.length,
		cleanPairs: clean.length,
		each,
		medianDiffMs: diffs.length === 0 ? null : round(median(diffs)),
		medianRatio: ratios.length === 0 ? null : round(median(ratios)),
		spread:
			diffs.length === 0
				? null
				: { min: Math.min(...diffs), max: Math.max(...diffs) },
	};
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((one, other) => one - other);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? (sorted[mid] as number)
		: ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

function round(value: number): number {
	return Math.round(value * 1000) / 1000;
}

function pct(share: number): string {
	return `${Math.round(share * 100)}%`;
}
