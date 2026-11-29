import { ATTRIBUTIONS, type Attribution, UNATTRIBUTED } from "./attribution";
import type { MergeFact } from "./merges";
import { type Arm, type BottleneckWindow, median, percentile } from "./windows";

/** Scores `windows` by arm against the merges each covers. */
export function scorecard(
	windows: readonly BottleneckWindow[],
	merges: readonly MergeFact[],
	now: number,
): Scorecard {
	const legacy = score("legacy", windows, merges);
	const governor = score("governor", windows, merges);
	return {
		at: new Date(now).toISOString(),
		legacy,
		governor,
		deltas: {
			mergesPerHour: delta(governor.mergesPerHour, legacy.mergesPerHour),
			cpuWaitSecondsPerMerge: delta(
				governor.cpuWaitSecondsPerMerge,
				legacy.cpuWaitSecondsPerMerge,
			),
			mergeCheckMedian: delta(
				governor.mergeCheck.medianMs,
				legacy.mergeCheck.medianMs,
			),
			lagP99: delta(governor.lagP99Ms, legacy.lagP99Ms),
			apiP95: delta(governor.apiP95Ms, legacy.apiP95Ms),
			starvedPerHour: delta(governor.starvedPerHour, legacy.starvedPerHour),
			refusalsPerHour: delta(governor.refusalsPerHour, legacy.refusalsPerHour),
		},
	};
}

/** What one arm's windows add up to. */
export interface ArmScore {
	windows: number;
	hours: number;
	/** Validated merges, and per hour. */
	merges: number;
	mergesPerHour: number | null;
	/** Refused merges per hour. */
	refusalsPerHour: number | null;
	claimToMergeMedianMs: number | null;
	mergeCheck: { medianMs: number | null; p90Ms: number | null };
	/** Task-seconds lost to CPU contention, plus starts held for CPU, per validated merge. */
	cpuWaitSecondsPerMerge: number | null;
	/** Share of task-seconds in each category, from 0 to 1; they sum to 1. */
	shares: Record<Attribution, number>;
	/** Share of task-seconds that matched one of the eight categories. */
	attributedShare: number | null;
	demand: { wanted: number; admitted: number; constrainedShare: number | null };
	/** Start-seconds held for CPU or memory, per hour. */
	resourceQueueSecondsPerHour: number | null;
	starvedPerHour: number | null;
	interventionsPerHour: number | null;
	utilization: {
		cpuPeak: number;
		cpuSustained: number;
		memoryPeak: number;
		memorySustained: number;
	};
	/** The median window's loop lag p99 and page API p95. */
	lagP99Ms: number | null;
	apiP95Ms: number | null;
	/** Starts the governor's admission gate let through, and the median window's p95 wait there. */
	admission: { count: number; p95WaitMs: number | null };
}

/** How the governor arm compares with legacy: each `(governor − legacy) / legacy`, null when either is unknown. */
export interface Deltas {
	mergesPerHour: number | null;
	cpuWaitSecondsPerMerge: number | null;
	mergeCheckMedian: number | null;
	lagP99: number | null;
	apiP95: number | null;
	starvedPerHour: number | null;
	refusalsPerHour: number | null;
}

export interface Scorecard {
	/** ISO time it was worked out. */
	at: string;
	legacy: ArmScore;
	governor: ArmScore;
	deltas: Deltas;
}

/** The merges that fall inside `window`. */
export function mergesIn(
	window: Pick<BottleneckWindow, "start" | "end">,
	merges: readonly MergeFact[],
): MergeFact[] {
	const start = Date.parse(window.start);
	const end = Date.parse(window.end);
	return merges.filter((merge) => merge.at >= start && merge.at < end);
}

function score(
	arm: Arm,
	all: readonly BottleneckWindow[],
	merges: readonly MergeFact[],
): ArmScore {
	const windows = all.filter((window) => window.arm === arm);
	const seconds = sum(windows.map((window) => window.seconds));
	const hours = seconds / 3600;
	const covered = windows.flatMap((window) => mergesIn(window, merges));
	const landed = covered.filter((merge) => merge.landed);
	const refused = covered.length - landed.length;
	const taskSeconds = sum(windows.map((window) => window.taskSeconds));
	const attributed = {} as Record<Attribution, number>;
	for (const category of ATTRIBUTIONS) {
		attributed[category] = sum(
			windows.map((window) => window.attributed[category]),
		);
	}
	const shares = {} as Record<Attribution, number>;
	for (const category of ATTRIBUTIONS) {
		shares[category] =
			taskSeconds === 0 ? 0 : round3(attributed[category] / taskSeconds);
	}
	const checks = landed.flatMap((merge) =>
		merge.checkMs === null ? [] : [merge.checkMs],
	);
	const cpuWait =
		attributed.cpu + sum(windows.map((window) => window.queue.heldSeconds.cpu));
	const perHour = (count: number): number | null =>
		hours === 0 ? null : round3(count / hours);
	const weighted = (pick: (window: BottleneckWindow) => number): number =>
		seconds === 0
			? 0
			: round3(
					sum(windows.map((window) => pick(window) * window.seconds)) / seconds,
				);
	return {
		windows: windows.length,
		hours: round3(hours),
		merges: landed.length,
		mergesPerHour: perHour(landed.length),
		refusalsPerHour: perHour(refused),
		claimToMergeMedianMs: median(
			landed.flatMap((merge) =>
				merge.claimToMergeMs === null ? [] : [merge.claimToMergeMs],
			),
		),
		mergeCheck: { medianMs: median(checks), p90Ms: percentile(checks, 0.9) },
		cpuWaitSecondsPerMerge:
			landed.length === 0 ? null : round3(cpuWait / landed.length),
		shares,
		attributedShare:
			taskSeconds === 0
				? null
				: round3(1 - attributed[UNATTRIBUTED] / taskSeconds),
		demand: {
			wanted: weighted((window) => window.queue.wanted.mean),
			admitted: weighted((window) => window.queue.admitted.mean),
			constrainedShare:
				seconds === 0
					? null
					: round3(
							sum(windows.map((window) => window.queue.constrainedSeconds)) /
								seconds,
						),
		},
		resourceQueueSecondsPerHour: perHour(
			sum(windows.map((window) => window.queue.resourceSeconds)),
		),
		starvedPerHour: perHour(sum(windows.map((window) => window.starved))),
		interventionsPerHour: perHour(
			sum(
				windows.map(
					(window) =>
						window.interventions.busyCards + window.interventions.busyHolds,
				),
			),
		),
		utilization: {
			cpuPeak: Math.max(
				0,
				...windows.map((window) => window.utilization.cpu.peak),
			),
			cpuSustained: Math.max(
				0,
				...windows.map((window) => window.utilization.cpu.sustained),
			),
			memoryPeak: Math.max(
				0,
				...windows.map((window) => window.utilization.memory.peak),
			),
			memorySustained: Math.max(
				0,
				...windows.map((window) => window.utilization.memory.sustained),
			),
		},
		lagP99Ms: median(windows.map((window) => window.lag.p99Ms)),
		apiP95Ms: median(
			windows.flatMap((window) =>
				window.api.count === 0 ? [] : [window.api.p95Ms],
			),
		),
		admission: {
			count: sum(windows.map((window) => window.queue.admission?.count ?? 0)),
			p95WaitMs: median(
				windows.flatMap((window) =>
					(window.queue.admission?.count ?? 0) === 0
						? []
						: [window.queue.admission?.p95WaitMs ?? 0],
				),
			),
		},
	};
}

function delta(governor: number | null, legacy: number | null): number | null {
	return governor === null || legacy === null || legacy === 0
		? null
		: round3((governor - legacy) / legacy);
}

function sum(values: readonly number[]): number {
	return values.reduce((total, each) => total + each, 0);
}

function round3(value: number): number {
	return Math.round(value * 1000) / 1000;
}
