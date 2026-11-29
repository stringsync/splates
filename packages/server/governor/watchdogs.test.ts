import { describe, expect, it } from "bun:test";
import {
	type GovernorTag,
	type MergeFact,
	type Scorecard,
	scorecard,
	Watchdogs,
	type WatchdogVerdict,
} from "./index";
import { tick } from "./testing";
import { STARVED_AFTER_MS } from "./windows";

describe("Watchdogs", () => {
	it("stays idle outside active", () => {
		const dogs = new Watchdogs();
		const now = feed(dogs, T0, 600, 900, 900, OBSERVE);
		const verdicts = dogs.verdicts({ now, card: EMPTY, windowMerges: [] });
		expect(verdicts.every((each) => each.state === "idle")).toBe(true);
		expect(
			verdicts.filter((each) => each.trips).map((each) => each.name),
		).toEqual(["page-api", "starvation"]);
	});

	it("fires on loop lag p99 over 250 ms in each of five minutes without tripping, and not when one is calm", () => {
		const hot = new Watchdogs();
		let at = feed(hot, T0, 60, 10, 10);
		at = feed(hot, at, 6 * 60, 300, 10);
		const fired = find(
			hot.verdicts({ now: at, card: EMPTY, windowMerges: [] }),
			"loop-lag",
		);
		expect(fired.state).toBe("fired");
		expect(fired.trips).toBe(false);

		const mixed = new Watchdogs();
		let then = feed(mixed, T0, 3 * 60, 300, 10);
		then = feed(mixed, then, 60, 10, 10);
		then = feed(mixed, then, 3 * 60, 300, 10);
		const verdict = find(
			mixed.verdicts({ now: then, card: EMPTY, windowMerges: [] }),
			"loop-lag",
		);
		expect(verdict.state).toBe("ok");
		expect(verdict.value).toBe(10);
	});

	it("waits for five whole minutes active before judging lag", () => {
		const dogs = new Watchdogs();
		const now = feed(dogs, T0, 3 * 60, 900, 10);
		expect(
			find(dogs.verdicts({ now, card: EMPTY, windowMerges: [] }), "loop-lag")
				.state,
		).toBe("waiting");
	});

	it("fires on page API p95 over twice legacy's median for ten minutes", () => {
		const withLegacy = card((each) => {
			each.legacy.apiP95Ms = 100;
		});
		const slow = new Watchdogs();
		const now = feed(slow, T0, 11 * 60, 10, 250);
		const verdict = find(
			slow.verdicts({ now, card: withLegacy, windowMerges: [] }),
			"page-api",
		);
		expect(verdict.state).toBe("fired");
		expect(verdict.threshold).toBe(200);
		const fine = new Watchdogs();
		const then = feed(fine, T0, 11 * 60, 10, 150);
		expect(
			find(
				fine.verdicts({ now: then, card: withLegacy, windowMerges: [] }),
				"page-api",
			).state,
		).toBe("ok");
		expect(
			find(
				fine.verdicts({ now: then, card: EMPTY, windowMerges: [] }),
				"page-api",
			).state,
		).toBe("waiting");
	});

	it("fires on a start held past 20 minutes while CPU is under 70%", () => {
		const dogs = new Watchdogs();
		const hold = { id: "mono/c1", hold: "cpu" as const, since: T0 };
		dogs.observe(
			tick(T0 + STARVED_AFTER_MS + 1000, {
				holds: [hold],
				machine: { cpu: 0.9, memory: 0.5 },
			}),
			ACTIVE,
		);
		expect(
			find(
				dogs.verdicts({ now: T0, card: EMPTY, windowMerges: [] }),
				"starvation",
			).state,
		).toBe("ok");
		dogs.observe(
			tick(T0 + STARVED_AFTER_MS + 2000, {
				holds: [hold],
				machine: { cpu: 0.6, memory: 0.5 },
			}),
			ACTIVE,
		);
		expect(
			find(
				dogs.verdicts({ now: T0, card: EMPTY, windowMerges: [] }),
				"starvation",
			).state,
		).toBe("fired");
	});

	it("fires on a merge check median over 1.5× legacy's across five gates, without tripping", () => {
		const dogs = new Watchdogs();
		dogs.observe(tick(T0), ACTIVE);
		const legacy = card((each) => {
			each.legacy.mergeCheck.medianMs = 100_000;
		});
		const verdicts = (merges: MergeFact[]) =>
			find(
				dogs.verdicts({ now: T0, card: legacy, windowMerges: merges }),
				"merge-check",
			);
		expect(verdicts(merged(200_000, 4)).state).toBe("waiting");
		expect(verdicts(merged(200_000, 5)).state).toBe("fired");
		expect(verdicts(merged(200_000, 5)).trips).toBe(false);
		expect(verdicts(merged(140_000, 5)).state).toBe("ok");
	});

	it("reports a merges-per-hour drop of 10% only with 20 merges in each arm", () => {
		const dogs = new Watchdogs();
		dogs.observe(tick(T0), ACTIVE);
		const dropped = (merges: number) =>
			card((each) => {
				each.legacy.merges = merges;
				each.governor.merges = merges;
				each.deltas.mergesPerHour = -0.12;
			});
		expect(
			find(
				dogs.verdicts({ now: T0, card: dropped(19), windowMerges: [] }),
				"merges-per-hour",
			).state,
		).toBe("waiting");
		const fired = find(
			dogs.verdicts({ now: T0, card: dropped(20), windowMerges: [] }),
			"merges-per-hour",
		);
		expect(fired.state).toBe("fired");
		expect(fired.trips).toBe(false);
	});

	it("reports refused merges at twice legacy's rate, with at least three refused", () => {
		const dogs = new Watchdogs();
		dogs.observe(tick(T0), ACTIVE);
		const failing = (governor: number) =>
			card((each) => {
				each.legacy.refusalsPerHour = 0.5;
				each.governor.refusalsPerHour = governor;
				each.governor.hours = 4;
			});
		expect(
			find(
				dogs.verdicts({ now: T0, card: failing(0.5), windowMerges: [] }),
				"failures",
			).state,
		).toBe("waiting");
		expect(
			find(
				dogs.verdicts({ now: T0, card: failing(1), windowMerges: [] }),
				"failures",
			).state,
		).toBe("fired");
		expect(
			find(
				dogs.verdicts({ now: T0, card: failing(0.75), windowMerges: [] }),
				"failures",
			).state,
		).toBe("ok");
	});
});

const T0 = Date.parse("2026-11-28T10:00:00.000Z");
const ACTIVE: GovernorTag = { mode: "active", flags: ["admission"] };
const OBSERVE: GovernorTag = { mode: "observe", flags: [] };
const EMPTY = scorecard([], [], T0);

function card(overrides: (card: Scorecard) => void = () => {}): Scorecard {
	const copy = structuredClone(EMPTY);
	overrides(copy);
	return copy;
}

function find(
	verdicts: WatchdogVerdict[],
	name: WatchdogVerdict["name"],
): WatchdogVerdict {
	const found = verdicts.find((each) => each.name === name);
	if (found === undefined) {
		throw new Error(`no ${name}`);
	}
	return found;
}

/** Feeds `seconds` of samples from `start`, each with `lagMs` and one API read of `apiMs`. */
function feed(
	dogs: Watchdogs,
	start: number,
	seconds: number,
	lagMs: number,
	apiMs: number,
	tag = ACTIVE,
): number {
	for (let second = 0; second < seconds; second += 1) {
		dogs.observe(tick(start + second * 1000, { lagMs, apiMs: [apiMs] }), tag);
	}
	return start + seconds * 1000;
}

const merged = (checkMs: number, count: number): MergeFact[] =>
	Array.from({ length: count }, (_, at) => ({
		at: T0 + at,
		project: "mono",
		task: `t${at}`,
		landed: true,
		checkMs,
		claimToMergeMs: null,
	}));
