import type { Limit } from "../conversations";
import type { Expiring } from "./rules";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;

const COUNTS: Record<string, number> = {
	one: 1,
	two: 2,
	three: 3,
	four: 4,
	five: 5,
	six: 6,
	seven: 7,
	eight: 8,
	nine: 9,
	ten: 10,
	twelve: 12,
	thirty: 30,
};

const UNITS: Record<string, number> = {
	minute: 60_000,
	hour: 3_600_000,
	day: DAY_MS,
	week: WEEK_MS,
	month: MONTH_MS,
};

/** A weekly or monthly plan window inside its final configured share before reset. */
export interface ExpiringWindow {
	window: string;
	used: number;
	resets: string;
	remainingMs: number;
	lengthMs: number;
}

/**
 * A window's length in milliseconds from its name, as Claude names them
 * (`five_hour`, `seven_day_opus`), Codex's that splates names (`300_minutes`,
 * `10080_minutes`, `43200_minutes`), Kimi's (`month`), and Antigravity's
 * grouped windows (`Gemini Models · Five Hour`, `Weekly`, `Monthly`); null
 * for a name that gives none.
 */
export function lengthOf(window: string): number | null {
	const suffix = window.split(" · ").at(-1)?.trim().toLowerCase() ?? "";
	if (suffix === "weekly") {
		return WEEK_MS;
	}
	if (suffix === "monthly" || suffix === "month") {
		return MONTH_MS;
	}
	if (suffix === "daily") {
		return DAY_MS;
	}
	const [count, unit] = suffix.split(/[_\s-]+/);
	const times = /^\d+$/.test(count ?? "") ? Number(count) : COUNTS[count ?? ""];
	const each = UNITS[unit?.replace(/s$/, "") ?? ""];
	return times === undefined || each === undefined || times === 0
		? null
		: times * each;
}

/**
 * Whether `limit` is a weekly-or-longer window (`>= 7 days`) with a known
 * future reset timestamp inside the final `expiring.lead` share of its cycle.
 */
export function isExpiringWindow(
	limit: Limit,
	now: Date,
	expiring: Expiring,
): boolean {
	return expiringOf(limit, now, expiring) !== undefined;
}

/**
 * The soonest-resetting qualifying weekly or monthly window in `limits` that
 * is inside `expiring.lead` before reset; undefined when none qualifies or
 * `expiring.on` is off.
 */
export function expiringWindow(
	limits: readonly Limit[],
	now: Date,
	expiring: Expiring,
): ExpiringWindow | undefined {
	let soonest: ExpiringWindow | undefined;
	for (const limit of limits) {
		const match = expiringOf(limit, now, expiring);
		if (
			match !== undefined &&
			(soonest === undefined || match.remainingMs < soonest.remainingMs)
		) {
			soonest = match;
		}
	}
	return soonest;
}

function expiringOf(
	limit: Limit,
	now: Date,
	expiring: Expiring,
): ExpiringWindow | undefined {
	if (!expiring.on || expiring.lead <= 0 || limit.resets === null) {
		return undefined;
	}
	const lengthMs = lengthOf(limit.window);
	if (lengthMs === null || lengthMs < WEEK_MS) {
		return undefined;
	}
	const resetsMs = Date.parse(limit.resets);
	if (!Number.isFinite(resetsMs)) {
		return undefined;
	}
	const remainingMs = resetsMs - now.getTime();
	if (remainingMs <= 0 || remainingMs > lengthMs * expiring.lead) {
		return undefined;
	}
	return {
		window: limit.window,
		used: limit.used,
		resets: limit.resets,
		remainingMs,
		lengthMs,
	};
}
