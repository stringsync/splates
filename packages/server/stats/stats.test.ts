import { describe, expect, it } from "bun:test";
import type { Outcome } from "./outcomes";
import { combine, summarize } from "./stats";

/** An outcome that ended cleanly; a test overrides what it is about. */
function ended(changes: Partial<Outcome>): Outcome {
	return {
		project: "/repo",
		task: "alpha",
		base: "main",
		ended: "merged",
		startedAt: "2026-10-12T09:00:00.000Z",
		endedAt: "2026-10-14T10:00:00.000Z",
		questionRounds: 0,
		reviewRounds: 0,
		failedMerges: 0,
		conversation: null,
		agent: null,
		model: "Opus 5.5",
		...changes,
	};
}

// A Wednesday, on the hour: its week starts on Monday the 12th.
const now = new Date("2026-10-14T12:00:00.000Z");

describe("summarize", () => {
	it("counts batch members and their single successful landing gate across bars", () => {
		const batch = ["alpha", "beta", "gamma"];
		const stats = summarize(
			[
				ended({
					task: "alpha",
					batch,
					failedMerges: 1,
					endedAt: "2026-10-14T05:59:59.000Z",
				}),
				ended({ task: "beta", batch }),
				ended({ task: "gamma", batch }),
				ended({ task: "solo" }),
				ended({ task: "removed", ended: "removed", batch }),
			],
			{ now, period: "7d" },
		);
		expect(combine(stats.buckets)).toMatchObject({
			merged: 4,
			batchedMerges: 3,
			batchGates: 1,
		});
		expect(stats.projects[0]).toMatchObject({
			batchedMerges: 3,
			batchGates: 1,
		});
	});

	it("sums each bar, those with nothing ended included, oldest first", () => {
		const stats = summarize(
			[
				ended({ endedAt: "2026-10-14T06:10:00.000Z", questionRounds: 2 }),
				ended({ endedAt: "2026-10-14T11:00:00.000Z" }),
				ended({
					endedAt: "2026-10-14T11:59:00.000Z",
					ended: "removed",
					questionRounds: 1,
					failedMerges: 2,
				}),
			],
			{ period: "6h", now: new Date("2026-10-14T12:20:00.000Z") },
		);

		expect(stats.buckets.map((bucket) => bucket.start)).toEqual(
			Array.from({ length: 12 }, (_, index) =>
				new Date(
					Date.parse("2026-10-14T06:30:00.000Z") + index * 30 * 60 * 1000,
				).toISOString(),
			),
		);
		expect(stats.buckets.at(-2)).toMatchObject({
			merged: 0,
			removed: 1,
			questionRounds: 1,
			failedMerges: 2,
		});
		expect(stats.buckets.at(-3)).toMatchObject({ merged: 1, clean: 1 });
		// Before the first bar, so it is the span before.
		expect(stats.previous).toMatchObject({ merged: 1, questionRounds: 2 });
		expect(stats.since).toBe("2026-10-14T06:10:00.000Z");
	});

	it("cuts each period into bars of its own length", () => {
		const bars = (period: "1d" | "3d" | "7d") => {
			const { buckets } = summarize([], { period, now });
			return [buckets.length, buckets.at(-1)?.start];
		};

		expect(bars("1d")).toEqual([24, "2026-10-14T12:00:00.000Z"]);
		expect(bars("3d")).toEqual([24, "2026-10-14T12:00:00.000Z"]);
		expect(bars("7d")).toEqual([28, "2026-10-14T12:00:00.000Z"]);
	});

	it("sums as long a span before to compare with, and counts only the period by model", () => {
		const stats = summarize(
			[
				ended({ endedAt: "2026-10-12T08:00:00.000Z", questionRounds: 3 }),
				ended({ endedAt: "2026-10-13T08:00:00.000Z", model: "Sonnet 5.5" }),
				ended({}),
			],
			{ period: "1d", now },
		);

		expect(stats.previous).toMatchObject({ merged: 1, questionRounds: 0 });
		expect(stats.models).toMatchObject([{ model: "Opus 5.5", merged: 1 }]);
	});

	it("runs all time a bar a week from the week the first task ended, with nothing before", () => {
		const stats = summarize(
			[ended({ endedAt: "2026-09-29T08:00:00.000Z" }), ended({})],
			{ period: "all", now },
		);

		expect(stats.buckets.map((bucket) => bucket.start)).toEqual([
			"2026-09-28T00:00:00.000Z",
			"2026-10-05T00:00:00.000Z",
			"2026-10-12T00:00:00.000Z",
		]);
		expect(stats.previous).toBeNull();
		expect(stats.models).toMatchObject([{ merged: 2 }]);
	});

	it("groups by model and project, the most tasks first", () => {
		const stats = summarize(
			[
				ended({ model: null, project: "/other" }),
				ended({ model: "Sonnet 5.5" }),
				ended({ model: "Sonnet 5.5", ended: "removed" }),
			],
			{ now },
		);

		expect(stats.models).toMatchObject([
			{ model: "Sonnet 5.5", merged: 1, removed: 1 },
			{ model: null, merged: 1 },
		]);
		expect(stats.projects).toMatchObject([
			{ project: "/repo", merged: 1, removed: 1 },
			{ project: "/other", merged: 1 },
		]);
	});

	it("counts tasks per bar by board, the busiest first, keeping each board's latest name", () => {
		const splates = { id: 3, name: "splates" };
		const stats = summarize(
			[
				ended({ endedAt: "2026-10-14T00:30:00.000Z", board: splates }),
				ended({
					endedAt: "2026-10-14T06:30:00.000Z",
					board: { id: 3, name: "splates web" },
				}),
				ended({ endedAt: "2026-10-14T06:40:00.000Z", board: null }),
				ended({ endedAt: "2026-10-14T06:50:00.000Z" }),
				ended({
					endedAt: "2026-10-14T07:00:00.000Z",
					board: splates,
					project: "/other",
				}),
			],
			{ now, period: "1d", project: "/repo" },
		);

		// A bar an hour from 13:00 the day before: midnight is bar 11, 06:00 bar 17.
		const bars = (counts: Record<number, number>) =>
			Array.from({ length: 24 }, (_, index) => counts[index] ?? 0);
		expect(stats.boards).toEqual([
			{ board: 3, name: "splates web", ended: bars({ 11: 1, 17: 1 }) },
			{ board: "none", name: null, ended: bars({ 17: 1 }) },
			{ board: "unknown", name: null, ended: bars({ 17: 1 }) },
		]);
	});

	it("narrows every figure to one project but keeps every project listed", () => {
		const stats = summarize(
			[
				ended({ model: "Opus", project: "/other" }),
				ended({ model: "Sonnet 5.5" }),
				ended({ model: "Sonnet 5.5", ended: "removed" }),
			],
			{ now, project: "/repo" },
		);

		expect(stats.models).toMatchObject([
			{ model: "Sonnet 5.5", merged: 1, removed: 1 },
		]);
		expect(combine(stats.buckets)).toMatchObject({ merged: 1, removed: 1 });
		expect(stats.projects.map((each) => each.project)).toEqual([
			"/repo",
			"/other",
		]);
	});

	it("groups by where the person worked each task from", () => {
		const stats = summarize(
			[
				ended({ promptsFrom: { phone: 3 } }),
				ended({ promptsFrom: { phone: 1, desktop: 2 } }),
				ended({ promptsFrom: { desktop: 1 }, ended: "removed" }),
				ended({ promptsFrom: { phone: 0, desktop: 4 } }),
				ended({}),
			],
			{ now },
		);

		expect(stats.devices).toMatchObject([
			{ device: "desktop", merged: 1, removed: 1 },
			{ device: "phone", merged: 1 },
			{ device: "both", merged: 1 },
			{ device: null, merged: 1 },
		]);
	});

	it("leaves parts out, since their caller is counted", () => {
		const stats = summarize([ended({ base: "task/parent" })], { now });

		expect(stats.models).toEqual([]);
		expect(stats.since).toBeNull();
	});

	it("sums picks, waits, failures and removals", () => {
		const stats = summarize(
			[
				ended({
					picksAsked: 3,
					picksOverturned: 1,
					picksAmended: 1,
					waitedMs: 1000,
					startedAt: "2026-10-14T09:59:50.000Z",
					failedMergesBy: { conflict: 2 },
					conflictedFiles: { "COVERAGE.md": 2 },
				}),
				ended({
					ended: "removed",
					removedFor: "redo",
					conflictedFiles: { "COVERAGE.md": 1, "a.ts": 1 },
				}),
				// Written before any of it was kept.
				ended({ ended: "removed" }),
			],
			{ now },
		);

		expect(
			stats.buckets.find((bucket) => bucket.merged + bucket.removed > 0),
		).toMatchObject({
			picksAsked: 3,
			picksOverturned: 1,
			picksAmended: 1,
			timed: 1,
			waitedMs: 1000,
			spentMs: 10_000,
			failedBy: { conflict: 2, tests_failed: 0, merge_failed: 0 },
			conflictedIn: {
				"COVERAGE.md": { conflicts: 3, tasks: 2 },
				"a.ts": { conflicts: 1, tasks: 1 },
			},
			removedFor: { redo: 1, unsaid: 1, moot: 0 },
		});
	});

	it("rates each skill check by the conversations it passed in, newest version first", () => {
		const scored = (
			conversation: string,
			skill: string | null,
			failed: number,
		) => ({
			conversation,
			project: "/repo",
			agent: "claude",
			skill,
			at: "2026-10-14T10:00:00.000Z",
			scores: { "plan-first": { passed: 1, failed } },
		});

		const { skill } = summarize([], {
			judged: [
				scored("a", "0.0.9", 0),
				scored("b", null, 0),
				scored("c", "0.0.10", 1),
				scored("d", "0.0.10", 0),
			],
		});

		expect(
			skill.map((each) => [
				each.skill,
				each.conversations,
				each.checks.find((check) => check.id === "plan-first"),
			]),
		).toEqual([
			["0.0.10", 2, expect.objectContaining({ applied: 2, passed: 1 })],
			["0.0.9", 1, expect.objectContaining({ applied: 1, passed: 1 })],
			[null, 1, expect.objectContaining({ applied: 1, passed: 1 })],
		]);
		expect(
			skill[0]?.checks.find((check) => check.id === "report-title"),
		).toEqual(expect.objectContaining({ applied: 0, passed: 0 }));
	});

	it("totals cost, tokens, working time and lines over the tasks that kept them", () => {
		const stats = summarize(
			[
				ended({
					usage: {
						input: 100,
						cached: 50,
						output: 10,
						cost: { amount: 1.5, currency: "USD" },
					},
					workedMs: 60_000,
					size: { files: 2, added: 30, removed: 5 },
				}),
				// Codex says no cost.
				ended({
					usage: { input: 40, cached: 0, output: 4, cost: null },
					workedMs: 1000,
				}),
				ended({}),
			],
			{ period: "1d", now },
		);

		expect(stats.buckets.at(-3)).toMatchObject({
			used: 2,
			inputTokens: 140,
			outputTokens: 14,
			costed: 1,
			cost: 1.5,
			workedMs: 61_000,
			sized: 1,
			filesChanged: 2,
			linesAdded: 30,
			linesRemoved: 5,
		});
		expect(stats.baselines).toMatchObject([{ project: "/repo", tasks: 3 }]);
	});

	it("totals what made workers cost the tasks that held slots on them", () => {
		const stats = summarize(
			[
				ended({
					workerSpend: { dollars: 0.5, slotHours: 2, estimate: true },
				}),
				ended({
					workerSpend: { dollars: 0.25, slotHours: 1, estimate: false },
				}),
				ended({}),
			],
			{ period: "1d", now },
		);

		expect(stats.buckets.at(-3)).toMatchObject({
			workerCosted: 2,
			workerBilled: 1,
			workerCost: 0.75,
			workerSlotHours: 3,
		});
		expect(stats.projects[0]).toMatchObject({ workerCost: 0.75 });
	});

	it("sums how long landing merges queued and ran, over the merges that were timed", () => {
		const stats = summarize(
			[
				ended({ merge: { queuedMs: 60_000, ranMs: 120_000 } }),
				ended({ merge: { queuedMs: 0, ranMs: 90_000 } }),
				// Older, or removed: neither has a landing merge to time.
				ended({}),
				ended({ ended: "removed" }),
			],
			{ now },
		);
		expect(combine(stats.buckets)).toMatchObject({
			mergeTimed: 2,
			mergeQueuedMs: 60_000,
			mergeRanMs: 210_000,
		});
	});

	it("totals first-try Plan and Ready to merge rubber-stamps over tasks that had each gate", () => {
		const stats = summarize(
			[
				ended({ planApprovedFirstTry: true, reviewApprovedFirstTry: true }),
				ended({ planApprovedFirstTry: false, reviewApprovedFirstTry: true }),
				ended({ planApprovedFirstTry: true }),
				ended({}),
			],
			{ now },
		);

		expect(combine(stats.buckets)).toMatchObject({
			plansAsked: 3,
			plansFirstTry: 2,
			reviewsAsked: 2,
			reviewsFirstTry: 2,
		});
	});
});
