import { Duration, SystemWallClock, type WallClock } from "core/time";
import type { ChangelogCategory, ChangelogEntry } from "./changelog-entries";
import type { Ctx } from "./ctx";
import type { ReleaseReadiness, Suggestion } from "./target";

/**
 * Conservatively evaluates whether pending user-facing entries are ready to
 * release based on severity, waiting time, and volume.
 *
 * Returns `{ recommend: false }` when `entries` is empty (internal-only churn)
 * or when no threshold is crossed.
 */
export function assessReadiness(
	entries: readonly Pick<
		ChangelogEntry,
		"bump" | "category" | "file" | "path"
	>[],
	opts: AssessReadinessOptions = {},
): ReleaseReadiness {
	if (entries.length === 0) {
		return { recommend: false };
	}

	const nowMs = (opts.clock ?? defaultClock).now();
	const thresholds: ReadinessThresholds = {
		...DEFAULT_READINESS_THRESHOLDS,
		...opts.thresholds,
	};

	const fallbackOldestMs =
		opts.entryDates === undefined ? toEpochMs(opts.oldestAt) : undefined;
	const entryTimestamps = entries.map((entry) => {
		if (opts.entryDates !== undefined) {
			const raw =
				opts.entryDates.get(entry.path) ?? opts.entryDates.get(entry.file);
			return toEpochMs(raw);
		}
		return fallbackOldestMs;
	});

	let oldestMs: number | undefined;
	for (const ts of entryTimestamps) {
		if (ts !== undefined && (oldestMs === undefined || ts < oldestMs)) {
			oldestMs = ts;
		}
	}
	if (oldestMs === undefined) {
		oldestMs = toEpochMs(opts.oldestAt);
	}
	const oldestAt =
		oldestMs !== undefined ? new Date(oldestMs).toISOString() : undefined;

	const counts = new Map<ChangelogCategory, number>();
	for (const entry of entries) {
		counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
	}

	if (thresholds.recommendOnBreaking) {
		const breaking = findOldestMatching(
			entries,
			entryTimestamps,
			(entry) => entry.category === "breaking" || entry.bump === "major",
		);
		if (breaking) {
			const leadCategory =
				(counts.get("breaking") ?? 0) > 0
					? "breaking"
					: breaking.entry.category;
			const waitDays =
				breaking.ts !== undefined
					? fullDaysWaiting(nowMs, breaking.ts)
					: undefined;
			return {
				recommend: true,
				reason: formatReadinessReason(counts, {
					leadCategory,
					leadWaitDays: waitDays,
					majorSuffix: leadCategory !== "breaking",
				}),
				...(oldestAt !== undefined && { oldestAt }),
			};
		}
	}

	const agingFeature = findOldestMatching(
		entries,
		entryTimestamps,
		(entry, ts) =>
			(entry.category === "added" || entry.bump === "minor") &&
			ts !== undefined &&
			Duration.ms(Math.max(0, nowMs - ts)).isGreaterThanOrEqual(
				thresholds.featureAge,
			),
	);
	if (agingFeature && agingFeature.ts !== undefined) {
		return {
			recommend: true,
			reason: formatReadinessReason(counts, {
				leadCategory: agingFeature.entry.category,
				leadWaitDays: fullDaysWaiting(nowMs, agingFeature.ts),
			}),
			...(oldestAt !== undefined && { oldestAt }),
		};
	}

	const agingFix =
		findOldestMatching(
			entries,
			entryTimestamps,
			(entry, ts) =>
				entry.category === "fixed" &&
				ts !== undefined &&
				Duration.ms(Math.max(0, nowMs - ts)).isGreaterThanOrEqual(
					thresholds.fixAge,
				),
		) ??
		findOldestMatching(
			entries,
			entryTimestamps,
			(entry, ts) =>
				entry.category === "changed" &&
				ts !== undefined &&
				Duration.ms(Math.max(0, nowMs - ts)).isGreaterThanOrEqual(
					thresholds.fixAge,
				),
		);
	if (agingFix && agingFix.ts !== undefined) {
		return {
			recommend: true,
			reason: formatReadinessReason(counts, {
				leadCategory: agingFix.entry.category,
				leadWaitDays: fullDaysWaiting(nowMs, agingFix.ts),
			}),
			...(oldestAt !== undefined && { oldestAt }),
		};
	}

	if (entries.length >= thresholds.minEntries) {
		return {
			recommend: true,
			reason: formatReadinessReason(counts),
			...(oldestAt !== undefined && { oldestAt }),
		};
	}

	return {
		recommend: false,
		...(oldestAt !== undefined && { oldestAt }),
	};
}

/**
 * Looks up each pending entry file's landing commit timestamp in a single git
 * call. Untracked files or non-git directories are silently omitted so age
 * checks remain conservative instead of failing `suggest`.
 */
export async function readPendingEntryDates(
	ctx: Pick<Ctx, "sh">,
	paths: readonly string[],
	opts: ReadPendingEntryDatesOptions = {},
): Promise<Map<string, Date>> {
	const dates = new Map<string, Date>();
	if (paths.length === 0) {
		return dates;
	}
	const normalized = paths.map((each) => toPosix(each));
	const wanted = new Set(normalized);
	const gitBase = opts.root
		? `git -C ${quote(opts.root)} -c core.quotepath=false`
		: "git -c core.quotepath=false";
	const pathArgs = normalized.map(quote).join(" ");
	const command = `${gitBase} log --no-renames --diff-filter=A --format="COMMIT %cI" --name-only -- ${pathArgs}`;

	let out: string;
	try {
		out = await ctx.sh(command);
	} catch {
		return dates;
	}

	let currentDate: Date | undefined;
	for (const rawLine of out.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) {
			continue;
		}
		if (line.startsWith("COMMIT ")) {
			const parsed = Date.parse(line.slice("COMMIT ".length).trim());
			currentDate = Number.isFinite(parsed) ? new Date(parsed) : undefined;
			continue;
		}
		if (currentDate !== undefined) {
			const filePath = toPosix(line);
			// git log prints newest-first; keep the first hit so a re-added file uses its current landing time.
			if (wanted.has(filePath) && !dates.has(filePath)) {
				dates.set(filePath, currentDate);
			}
		}
	}
	return dates;
}

/**
 * Expands targets whose `suggestion.ready.recommend` is `true` with any
 * required upstream dependencies that also have unshipped changes, ordered
 * into shippable waves (upstreams first).
 */
export function suggestedReleaseBundle(
	targets: readonly ReleaseBundleTarget[],
): SuggestedReleaseBundle {
	const byName = new Map<string, ReleaseBundleTarget>();
	for (const item of targets) {
		if (byName.has(item.name)) {
			throw new Error(`Two targets are named "${item.name}"`);
		}
		byName.set(item.name, item);
	}

	const readyNames = new Set<string>();
	for (const item of targets) {
		if (item.suggestion?.ready?.recommend === true) {
			readyNames.add(item.name);
		}
	}
	if (readyNames.size === 0) {
		return { waves: [], targets: [] };
	}

	const included = new Set<string>(readyNames);
	const requiredBy = new Map<string, Set<string>>();
	const queue = [...readyNames];
	while (queue.length > 0) {
		const name = queue.shift() as string;
		const current = byName.get(name);
		if (!current) {
			continue;
		}
		for (const depName of current.dependencies ?? []) {
			const dep = byName.get(depName);
			if (!dep || !hasUnshippedChanges(dep)) {
				continue;
			}
			if (!readyNames.has(depName)) {
				let dependents = requiredBy.get(depName);
				if (!dependents) {
					dependents = new Set<string>();
					requiredBy.set(depName, dependents);
				}
				dependents.add(name);
			}
			if (!included.has(depName)) {
				included.add(depName);
				queue.push(depName);
			}
		}
	}

	const selected = targets.filter((item) => included.has(item.name));
	const waves = computeWaves(selected);
	const orderedNames = targets.map((item) => item.name);
	const bundleTargets: SuggestedReleaseEntry[] = waves.flat().map((name) => {
		const item = byName.get(name) as ReleaseBundleTarget;
		const isReady = readyNames.has(name);
		const dependents = requiredBy.get(name);
		const orderedDependents = dependents
			? orderedNames.filter((each) => dependents.has(each))
			: undefined;
		return {
			name,
			reason: isReady ? "ready" : "dependency",
			...(orderedDependents &&
				orderedDependents.length > 0 && { requiredBy: orderedDependents }),
			...(item.suggestion !== undefined && { suggestion: item.suggestion }),
			...(item.unshipped !== undefined && { unshipped: item.unshipped }),
		};
	});

	return { waves, targets: bundleTargets };
}

/** Thresholds governing when pending user-facing entries warrant a release recommendation. */
export interface ReadinessThresholds {
	/** Recommend immediately whenever a breaking change or major bump is pending. */
	readonly recommendOnBreaking: boolean;
	/** Minimum waiting time before a feature (`added` category or `minor` bump) is recommended. */
	readonly featureAge: Duration;
	/** Minimum waiting time before a bug fix or behavior change (`fixed` or `changed`) is recommended. */
	readonly fixAge: Duration;
	/** Minimum count of pending user-facing entries to recommend regardless of age. */
	readonly minEntries: number;
}

/** Conservative defaults matching `ship-drift`'s spirit: silent on churn, quick on breaking changes. */
export const DEFAULT_READINESS_THRESHOLDS: ReadinessThresholds = Object.freeze({
	recommendOnBreaking: true,
	featureAge: Duration.days(2),
	fixAge: Duration.days(3),
	minEntries: 5,
});

/** Inputs for `assessReadiness`. */
export interface AssessReadinessOptions {
	/** Per-entry landing timestamps keyed by `entry.path` or `entry.file`. */
	entryDates?: ReadonlyMap<string, Date | string | number>;
	/** Fallback oldest-entry timestamp used only when `entryDates` is omitted. */
	oldestAt?: Date | string | number;
	/** Wall clock used to measure age (default `SystemWallClock`). */
	clock?: WallClock;
	/** Optional overrides for `DEFAULT_READINESS_THRESHOLDS`. */
	thresholds?: Partial<ReadinessThresholds>;
}

/** One target's metadata passed into `suggestedReleaseBundle`. */
export interface ReleaseBundleTarget {
	readonly name: string;
	readonly dependencies?: readonly string[];
	readonly unshipped?: number;
	readonly suggestion?: Suggestion;
}

/** One target selected for a suggested release bundle, in wave order. */
export interface SuggestedReleaseEntry {
	readonly name: string;
	/** `"ready"` when this target crossed readiness thresholds; `"dependency"` when pulled in as an unshipped upstream. */
	readonly reason: "ready" | "dependency";
	/** Included downstream targets that directly depend on this upstream (present when `reason === "dependency"`). */
	readonly requiredBy?: readonly string[];
	readonly suggestion?: Suggestion;
	readonly unshipped?: number;
}

/** Wave-ordered release bundle expanding recommended targets with unshipped upstream dependencies. */
export interface SuggestedReleaseBundle {
	/** Included target names grouped in ship wave order (upstreams first). */
	readonly waves: readonly (readonly string[])[];
	/** Included targets flattened in wave order with why each was included. */
	readonly targets: readonly SuggestedReleaseEntry[];
}

interface ReadPendingEntryDatesOptions {
	root?: string;
}

interface FormatReadinessReasonOptions {
	leadCategory?: ChangelogCategory;
	leadWaitDays?: number;
	majorSuffix?: boolean;
}

function hasUnshippedChanges(target: ReleaseBundleTarget): boolean {
	if ((target.unshipped ?? 0) > 0) {
		return true;
	}
	if (target.suggestion === undefined) {
		return false;
	}
	if (target.unshipped === 0) {
		return (target.suggestion.entries?.length ?? 0) > 0;
	}
	return true;
}

function computeWaves(nodes: readonly ReleaseBundleTarget[]): string[][] {
	const ids = new Set(nodes.map((node) => node.name));
	const remaining = new Map(
		nodes.map((node) => [
			node.name,
			(node.dependencies ?? []).filter((dep) => ids.has(dep)),
		]),
	);
	const scheduled = new Set<string>();
	const out: string[][] = [];
	while (remaining.size > 0) {
		const wave = [...remaining]
			.filter(([, deps]) => deps.every((dep) => scheduled.has(dep)))
			.map(([name]) => name);
		if (wave.length === 0) {
			throw new Error(
				`The targets depend on each other in a cycle: ${findCycle(remaining).join(" -> ")}`,
			);
		}
		for (const name of wave) {
			remaining.delete(name);
			scheduled.add(name);
		}
		out.push(wave);
	}
	return out;
}

function findCycle(remaining: Map<string, string[]>): string[] {
	const path: string[] = [];
	let current = remaining.keys().next().value as string;
	while (!path.includes(current)) {
		path.push(current);
		current = (remaining.get(current) ?? []).find((dep) =>
			remaining.has(dep),
		) as string;
	}
	return [...path.slice(path.indexOf(current)), current].map(
		(name) => `"${name}"`,
	);
}

function findOldestMatching<
	T extends Pick<ChangelogEntry, "bump" | "category" | "file" | "path">,
>(
	entries: readonly T[],
	timestamps: readonly (number | undefined)[],
	predicate: (entry: T, ts: number | undefined) => boolean,
): { entry: T; ts: number | undefined } | undefined {
	let chosen: { entry: T; ts: number | undefined } | undefined;
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i] as T;
		const ts = timestamps[i];
		if (!predicate(entry, ts)) {
			continue;
		}
		if (chosen === undefined) {
			chosen = { entry, ts };
			continue;
		}
		if (ts !== undefined && (chosen.ts === undefined || ts < chosen.ts)) {
			chosen = { entry, ts };
		}
	}
	return chosen;
}

function formatReadinessReason(
	counts: ReadonlyMap<ChangelogCategory, number>,
	opts: FormatReadinessReasonOptions = {},
): string {
	const ordered: ChangelogCategory[] = [];
	if (opts.leadCategory && (counts.get(opts.leadCategory) ?? 0) > 0) {
		ordered.push(opts.leadCategory);
	}
	for (const category of READINESS_CATEGORIES) {
		if (category !== opts.leadCategory && (counts.get(category) ?? 0) > 0) {
			ordered.push(category);
		}
	}
	return ordered
		.map((category, index) => {
			const count = counts.get(category) ?? 0;
			let part = formatCategoryCount(category, count);
			if (index === 0) {
				if (opts.majorSuffix) {
					part += " (major)";
				}
				if (opts.leadWaitDays !== undefined && opts.leadWaitDays >= 1) {
					part += ` waiting ${opts.leadWaitDays} ${opts.leadWaitDays === 1 ? "day" : "days"}`;
				}
			}
			return part;
		})
		.join(", ");
}

function formatCategoryCount(
	category: ChangelogCategory,
	count: number,
): string {
	switch (category) {
		case "breaking":
			return count === 1 ? "1 breaking change" : `${count} breaking changes`;
		case "added":
			return count === 1 ? "1 new feature" : `${count} new features`;
		case "changed":
			return count === 1 ? "1 change" : `${count} changes`;
		case "fixed":
			return count === 1 ? "1 bug fix" : `${count} bug fixes`;
	}
}

function fullDaysWaiting(nowMs: number, tsMs: number): number {
	return Math.floor(Math.max(0, nowMs - tsMs) / DAY_MS);
}

function toEpochMs(
	value: Date | string | number | undefined,
): number | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : undefined;
	}
	if (value instanceof Date) {
		const ms = value.getTime();
		return Number.isFinite(ms) ? ms : undefined;
	}
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : undefined;
}

function toPosix(path: string): string {
	return path.replaceAll("\\", "/");
}

function quote(word: string): string {
	return /^[\w@%+=:,./-]+$/.test(word)
		? word
		: `'${word.replaceAll("'", `'\\''`)}'`;
}

const READINESS_CATEGORIES: readonly ChangelogCategory[] = [
	"breaking",
	"added",
	"changed",
	"fixed",
];
const DAY_MS = Duration.days(1).ms;
const defaultClock = new SystemWallClock();
