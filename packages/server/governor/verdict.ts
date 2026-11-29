import { median } from "./windows";

/** Matched pairs before any verdict. */
export const MIN_PAIRS = 6;
/** Merges each arm needs, summed over the matched pairs, before any verdict. */
export const MIN_MERGES = 20;
/** The governor arm's median paired change in merges per hour, as a share of legacy's median, at or under which it lost. */
export const MERGES_MARGIN = -0.1;
/** The one-sided p under which a loss in merges per hour counts. */
export const P_UNDER = 0.05;
/** Loop lag p99 this many times legacy's, in `LAG_OF` of the last `LAG_LAST` pairs, is a loss on its own. */
export const LAG_FACTOR = 1.5;
export const LAG_OF = 4;
export const LAG_LAST = 6;

/** One arm's numbers over one trial window, as a pair compares them. */
export interface ArmNumbers {
	/** Merges landed in the window. */
	merges: number;
	/** Wall hours the window covered. */
	hours: number;
	/** Loop lag p99 over the window, in ms; null when nothing was sampled. */
	lagP99Ms: number | null;
	/** Merge check median, in ms; null with no checks. */
	checkMedianMs: number | null;
	/** CPU seconds spent waiting per merge; null with no merges. */
	cpuWaitPerMerge: number | null;
}

/** A governor window and the legacy window matched with it. */
export interface Pair {
	governor: ArmNumbers;
	legacy: ArmNumbers;
	/** The trial windows' ids, governor first. */
	windowIds: [string, string];
}

export type VerdictCall = "too-early" | "not-worse" | "regressed";

/** What the matched pairs so far say, with the numbers that say it. */
export interface Verdict {
	call: VerdictCall;
	/** Which rule called a regression; null otherwise. */
	rule: "merges" | "lag" | null;
	pairs: number;
	merges: { governor: number; legacy: number };
	/** The median paired change in merges per hour, as a share of legacy's median; null with no pairs. */
	medianDiff: number | null;
	/** The one-sided signed-rank p that the governor arm makes fewer merges an hour; null with no pairs. */
	p: number | null;
	/** Pairs among the last `LAG_LAST` whose governor lag was `LAG_FACTOR` times legacy's or worse. */
	lagWorse: number;
	lagP99: { governor: number | null; legacy: number | null };
	/** In plain words, for the page and the signal. */
	reason: string;
}

/**
 * Settles the pairs as the design says: too early before `MIN_PAIRS` pairs
 * and `MIN_MERGES` merges an arm, then regressed when the governor's median
 * paired merges-per-hour change is `MERGES_MARGIN` or worse at p under
 * `P_UNDER`, or when its loop lag is `LAG_FACTOR` times legacy's in
 * `LAG_OF` of the last `LAG_LAST` pairs; otherwise not worse.
 */
export function verdictOf(pairs: readonly Pair[]): Verdict {
	const merges = {
		governor: sum(pairs.map((pair) => pair.governor.merges)),
		legacy: sum(pairs.map((pair) => pair.legacy.merges)),
	};
	const rates = pairs.map((pair) => ({
		governor: rate(pair.governor),
		legacy: rate(pair.legacy),
	}));
	const legacyMedian = median(rates.map((each) => each.legacy));
	const diffs = rates.map((each) => each.governor - each.legacy);
	const diffMedian = median(diffs);
	const medianDiff =
		diffMedian === null || legacyMedian === null
			? null
			: legacyMedian === 0
				? diffMedian === 0
					? 0
					: diffMedian < 0
						? -1
						: 1
				: diffMedian / legacyMedian;
	const pValue = pairs.length === 0 ? null : signedRankLess(diffs);
	const last = pairs.slice(-LAG_LAST);
	const lagWorse = last.filter(
		({ governor, legacy }) =>
			governor.lagP99Ms !== null &&
			legacy.lagP99Ms !== null &&
			governor.lagP99Ms >= LAG_FACTOR * Math.max(legacy.lagP99Ms, 1),
	).length;
	const lagP99 = {
		governor: median(
			pairs.flatMap((pair) =>
				pair.governor.lagP99Ms === null ? [] : [pair.governor.lagP99Ms],
			),
		),
		legacy: median(
			pairs.flatMap((pair) =>
				pair.legacy.lagP99Ms === null ? [] : [pair.legacy.lagP99Ms],
			),
		),
	};
	const base = {
		pairs: pairs.length,
		merges,
		medianDiff,
		p: pValue,
		lagWorse,
		lagP99,
	};
	if (
		pairs.length < MIN_PAIRS ||
		merges.governor < MIN_MERGES ||
		merges.legacy < MIN_MERGES
	) {
		return {
			...base,
			call: "too-early",
			rule: null,
			reason: `too early to call: ${pairs.length} of ${MIN_PAIRS} matched pairs, ${merges.governor} and ${merges.legacy} of ${MIN_MERGES} merges an arm`,
		};
	}
	if (
		medianDiff !== null &&
		pValue !== null &&
		medianDiff <= MERGES_MARGIN &&
		pValue < P_UNDER
	) {
		return {
			...base,
			call: "regressed",
			rule: "merges",
			reason: `merges an hour ${signed(medianDiff)} under the governor over ${pairs.length} pairs (p = ${pValue.toFixed(3)})`,
		};
	}
	if (lagWorse >= LAG_OF) {
		return {
			...base,
			call: "regressed",
			rule: "lag",
			reason: `loop lag p99 at least ${LAG_FACTOR}x legacy's in ${lagWorse} of the last ${last.length} pairs`,
		};
	}
	return {
		...base,
		call: "not-worse",
		rule: null,
		reason: `not worse over ${pairs.length} pairs: merges an hour ${medianDiff === null ? "unchanged" : signed(medianDiff)}${pValue === null ? "" : ` (p = ${pValue.toFixed(3)})`}`,
	};
}

/**
 * The one-sided Wilcoxon signed-rank p that the differences lean negative:
 * zeros dropped, ties given mean ranks, exact over every sign assignment up
 * to 20 differences and the normal approximation (with continuity) past that.
 */
export function signedRankLess(diffs: readonly number[]): number {
	const nonzero = diffs.filter((diff) => diff !== 0);
	const count = nonzero.length;
	if (count === 0) {
		return 1;
	}
	const ranks = ranked(nonzero.map(Math.abs));
	// W+ small means the differences lean negative.
	const wPlus = sum(
		nonzero.flatMap((diff, at) => (diff > 0 ? [ranks[at] ?? 0] : [])),
	);
	if (count <= EXACT_UP_TO) {
		// Ranks doubled to whole numbers so ties' half ranks count exactly.
		const doubled = ranks.map((rank) => Math.round(rank * 2));
		const total = sum(doubled);
		const counts = new Array<number>(total + 1).fill(0);
		counts[0] = 1;
		for (const rank of doubled) {
			for (let at = total; at >= rank; at--) {
				counts[at] = (counts[at] ?? 0) + (counts[at - rank] ?? 0);
			}
		}
		const limit = Math.round(wPlus * 2);
		const atOrUnder = sum(counts.slice(0, limit + 1));
		return Math.min(1, atOrUnder / 2 ** count);
	}
	const mean = (count * (count + 1)) / 4;
	const variance = (count * (count + 1) * (2 * count + 1)) / 24;
	const score = (wPlus - mean + 0.5) / Math.sqrt(variance);
	return normalCdf(score);
}

const EXACT_UP_TO = 20;

/** Merges an hour; none over no time. */
function rate(arm: ArmNumbers): number {
	return arm.hours > 0 ? arm.merges / arm.hours : 0;
}

/** 1-based ranks of `values`, ties sharing their mean rank. */
function ranked(values: readonly number[]): number[] {
	const order = values
		.map((value, at) => ({ value, at }))
		.sort((one, other) => one.value - other.value);
	const ranks = new Array<number>(values.length).fill(0);
	for (let start = 0; start < order.length; ) {
		let end = start;
		while (
			end + 1 < order.length &&
			order[end + 1]?.value === order[start]?.value
		) {
			end++;
		}
		const rank = (start + end) / 2 + 1;
		for (let at = start; at <= end; at++) {
			ranks[order[at]?.at ?? 0] = rank;
		}
		start = end + 1;
	}
	return ranks;
}

/** The standard normal CDF, by the Abramowitz and Stegun erf approximation. */
function normalCdf(score: number): number {
	const scaled = Math.abs(score) / Math.SQRT2;
	const step = 1 / (1 + 0.3275911 * scaled);
	const erf =
		1 -
		((((1.061405429 * step - 1.453152027) * step + 1.421413741) * step -
			0.284496736) *
			step +
			0.254829592) *
			step *
			Math.exp(-scaled * scaled);
	return score >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

function signed(share: number): string {
	const percent = Math.round(share * 100);
	return `${percent >= 0 ? "+" : ""}${percent}%`;
}
