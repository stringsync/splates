import { describe, expect, it } from "bun:test";
import type { Event } from "../records";
import {
	type BottleneckWindow,
	type GovernorTag,
	type MergeFact,
	mergeFacts,
	scorecard,
	WindowAccumulator,
} from "./index";
import { tick } from "./testing";

describe("scorecard", () => {
	it("compares the governor arm with legacy, each window counted in its own arm", () => {
		const legacy = [
			hour(T0, { mode: "off", flags: [] }),
			hour(T0 + HOUR, { mode: "observe", flags: [] }),
			hour(T0 + 2 * HOUR, { mode: "simulate", flags: [] }),
		];
		const governor = [
			hour(
				T0 + 3 * HOUR,
				{ mode: "active", flags: ["admission"] },
				{ lagMs: 30, apiMs: 100 },
			),
		];
		const card = scorecard(
			[...legacy, ...governor],
			[
				...merges(T0, 4, 100_000),
				...merges(T0 + HOUR, 4, 100_000),
				...merges(T0 + 2 * HOUR, 4, 100_000, 1),
				...merges(T0 + 3 * HOUR, 3, 150_000, 2),
			],
			T0 + 4 * HOUR,
		);
		expect(card.legacy.windows).toBe(3);
		expect(card.legacy.hours).toBe(3);
		expect(card.legacy.mergesPerHour).toBe(4);
		expect(card.governor.mergesPerHour).toBe(3);
		expect(card.deltas.mergesPerHour).toBe(-0.25);
		expect(card.deltas.mergeCheckMedian).toBe(0.5);
		expect(card.deltas.lagP99).toBe(2);
		expect(card.deltas.apiP95).toBe(1);
		expect(card.legacy.refusalsPerHour).toBe(0.333);
		expect(card.governor.refusalsPerHour).toBe(2);
		expect(card.legacy.claimToMergeMedianMs).toBe(600_000);
		// A quarter of task a's seconds, an eighth of all, went to CPU contention.
		expect(card.legacy.shares.cpu).toBe(0.125);
		expect(card.legacy.shares.human).toBe(0.5);
		expect(card.legacy.attributedShare).toBe(1);
		// 900 CPU task-seconds an hour, over 4 merges.
		expect(card.legacy.cpuWaitSecondsPerMerge).toBe(225);
	});

	it("says nothing it cannot know: no governor windows, no governor rates", () => {
		const card = scorecard(
			[hour(T0, { mode: "observe", flags: [] })],
			merges(T0, 2, 1000),
			T0 + HOUR,
		);
		expect(card.governor.mergesPerHour).toBeNull();
		expect(card.governor.cpuWaitSecondsPerMerge).toBeNull();
		expect(card.deltas.mergesPerHour).toBeNull();
		expect(card.legacy.mergesPerHour).toBe(2);
	});
});

describe("mergeFacts", () => {
	it("reads landings with their check time and claim-to-merge, and refusals", () => {
		const common = { id: "e", conversation: null };
		const events = [
			{
				...common,
				at: "2026-11-28T10:00:00.000Z",
				action: "add",
				task: "alpha",
				reason: null,
			},
			{
				...common,
				at: "2026-11-28T10:30:00.000Z",
				action: "merge",
				task: "alpha",
				reason: "check failed",
			},
			{
				...common,
				at: "2026-11-28T11:00:00.000Z",
				action: "merge",
				task: "alpha",
				reason: null,
				stepsMs: { test: 90_000 },
			},
		] as unknown as Event[];
		expect(mergeFacts("mono", events)).toEqual([
			{
				at: Date.parse("2026-11-28T10:30:00.000Z"),
				project: "mono",
				task: "alpha",
				landed: false,
				checkMs: null,
				claimToMergeMs: null,
			},
			{
				at: Date.parse("2026-11-28T11:00:00.000Z"),
				project: "mono",
				task: "alpha",
				landed: true,
				checkMs: 90_000,
				claimToMergeMs: 3_600_000,
			},
		]);
	});
});

const T0 = Date.parse("2026-11-28T00:00:00.000Z");
const HOUR = 3_600_000;

/** An hour-long window under `tag`, two tasks a second, `cpu` of every four seconds going to CPU contention. */
function hour(
	start: number,
	tag: GovernorTag,
	{ lagMs = 10, apiMs = 50 } = {},
): BottleneckWindow {
	const windows = new WindowAccumulator();
	for (let second = 0; second < 3600; second += 10) {
		windows.add(
			tick(start + second * 1000, {
				seconds: 10,
				tasks: [
					{
						project: "mono",
						task: "a",
						attribution: second % 40 === 0 ? "cpu" : "inference",
						busyCard: false,
					},
					{ project: "mono", task: "b", attribution: "human", busyCard: false },
				],
				lagMs,
				apiMs: [apiMs],
			}),
			tag,
		);
	}
	const closed = windows.close(start + HOUR);
	if (closed === null) {
		throw new Error("no window");
	}
	return closed;
}

function merges(
	start: number,
	count: number,
	checkMs: number,
	refused = 0,
): MergeFact[] {
	return [
		...Array.from({ length: count }, (_, at) => ({
			at: start + (at + 1) * 1000,
			project: "mono",
			task: `t${at}`,
			landed: true,
			checkMs,
			claimToMergeMs: 600_000,
		})),
		...Array.from({ length: refused }, (_, at) => ({
			at: start + (count + at + 1) * 1000,
			project: "mono",
			task: `r${at}`,
			landed: false,
			checkMs: null,
			claimToMergeMs: null,
		})),
	];
}
