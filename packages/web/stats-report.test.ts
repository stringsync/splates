import { describe, expect, it } from "bun:test";
import {
	combine,
	type PeriodId,
	type Stats,
	type Tally,
} from "@splates/server/stats/browser";
import {
	axis,
	PERIODS,
	type Period,
	StatsReport,
	type StatsSource,
} from "./stats-report";

describe("StatsReport", () => {
	it("leads with the acts that stand out, in the order the person acts on them", async () => {
		const report = new StatsReport(new FakeSource(stats));

		await report.refresh();

		// Questions per task fell from 1.5 to 0.6, so it leads alone.
		expect(report.ended).toBe(5);
		expect(report.lead.map((each) => each.id)).toEqual(["course"]);
		expect(report.rest.map((each) => each.id)).toEqual([
			"picks",
			"approvals",
			"waiting",
			"failures",
			"removals",
		]);

		const busy = new StatsReport(
			new FakeSource({
				...stats,
				buckets: [
					bar("2026-10-12T00:00:00.000Z", {
						merged: 10,
						questionRounds: 20,
						picksAsked: 20,
						picksOverturned: 1,
						failedMerges: 6,
						failedBy: {
							conflict: 6,
							tests_failed: 0,
							checks_failed: 0,
							merge_failed: 0,
						},
					}),
				],
			}),
		);
		await busy.refresh();

		// Three cards have an act, but only two lead, and never Why merges failed.
		expect(busy.lead.map((each) => each.id)).toEqual(["picks", "course"]);
		expect(busy.rest.map((each) => each.id)).toContain("failures");
	});

	it("charts a figure only once enough bars have it", async () => {
		const report = new StatsReport(new FakeSource(stats));

		await report.refresh();

		// Two of the four bars ended a task, one short of charting.
		expect(report.charted((each) => each.questionsPerTask)).toBe(false);
		expect(
			report.charted((each) => (each.ended === 0 ? null : each.ended)),
		).toBe(false);
		expect(report.charted(() => 1)).toBe(true);
	});

	it("leaves a bar with nothing ended unmeasured, rather than zero", async () => {
		const report = new StatsReport(new FakeSource(stats));

		await report.refresh();

		expect(report.buckets[1]).toMatchObject({
			start: "2026-10-13T18:00:00.000Z",
			ended: 0,
			questionsPerTask: null,
		});
		expect(report.buckets.at(-1)).toMatchObject({
			ended: 1,
			questionsPerTask: 2,
		});
	});

	it("names each model, device and project as a person reads it", async () => {
		const report = new StatsReport(new FakeSource(stats));

		await report.refresh();

		expect(report.models).toEqual([
			{
				name: "Unknown",
				ended: 4,
				questionsPerTask: 0,
				reviewsPerTask: 0.5,
				removedShare: 0.5,
				overturnedShare: null,
				planFirstTryShare: null,
				reviewFirstTryShare: null,
				costPerTask: null,
				durationPerTask: null,
				workedPerTask: null,
				workers: null,
				linesPerTask: null,
			},
		]);
		expect(report.devices).toMatchObject([
			{ name: "Phone and desktop", ended: 1 },
			{ name: "No prompts", ended: 1 },
		]);
		expect(report.projects).toMatchObject([{ name: "wren", ended: 1 }]);
	});

	it("averages duration, cost, working time and lines over the tasks that kept each", async () => {
		const base = stats.models[0] as (typeof stats.models)[number];
		const report = new StatsReport(
			new FakeSource({
				...stats,
				models: [
					{
						...base,
						timed: 2,
						spentMs: 600_000,
						used: 4,
						workedMs: 4 * 60_000,
						costed: 2,
						cost: 3,
						sized: 2,
						linesAdded: 30,
						linesRemoved: 10,
					},
				],
			}),
		);

		await report.refresh();

		expect(report.models[0]).toMatchObject({
			durationPerTask: 300_000,
			costPerTask: 1.5,
			workedPerTask: 60_000,
			linesPerTask: 20,
		});
	});

	it("totals worker spend, an estimate while any of it is at list price", async () => {
		const base = stats.models[0] as (typeof stats.models)[number];
		const report = new StatsReport(
			new FakeSource({
				...stats,
				models: [
					{
						...base,
						workerCosted: 2,
						workerBilled: 1,
						workerCost: 0.75,
						workerSlotHours: 3,
					},
				],
			}),
		);

		await report.refresh();

		expect(report.models[0]?.workers).toEqual({
			dollars: 0.75,
			slotHours: 3,
			estimate: true,
		});
	});

	it("computes first-try Plan and Ready to merge shares for the period and each row", async () => {
		const base = stats.models[0] as (typeof stats.models)[number];
		const report = new StatsReport(
			new FakeSource({
				...stats,
				buckets: [
					bar("2026-10-13T12:00:00.000Z", {
						plansAsked: 4,
						plansFirstTry: 3,
						reviewsAsked: 2,
						reviewsFirstTry: 2,
					}),
				],
				models: [
					{
						...base,
						plansAsked: 4,
						plansFirstTry: 3,
						reviewsAsked: 2,
						reviewsFirstTry: 1,
					},
				],
			}),
		);

		await report.refresh();

		expect(report.planFirstTryShare).toBe(0.75);
		expect(report.reviewFirstTryShare).toBe(1);
		expect(report.models[0]).toMatchObject({
			planFirstTryShare: 0.75,
			reviewFirstTryShare: 0.5,
		});
	});

	it("says why a load failed, and is empty before any task has ended", async () => {
		const failing = new StatsReport(new FakeSource(null, "offline"));
		const fresh = new StatsReport(
			new FakeSource({
				buckets: [],
				previous: null,
				models: [],
				devices: [],
				boards: [],
				projects: [],

				since: null,
				skill: [],
				baselines: [],
			}),
		);

		await failing.refresh();
		await fresh.refresh();

		expect(failing.error).toBe("offline");
		expect(fresh.empty).toBe(true);
	});

	it("asks for the period picked, 1 day until one is", async () => {
		const source = new FakeSource(stats);
		const report = new StatsReport(source);

		await report.refresh();
		await report.choose(PERIODS.at(-1) as Period);

		expect(source.asked).toEqual(["1d", "all"]);
		expect(report.period.label).toBe("All time");
		expect(report.buckets[0]?.label).toBe("Week of 2026-10-13");
	});

	it("drops a load that lands after a later one was asked for", async () => {
		const slow = Promise.withResolvers<Stats>();
		const later = { ...stats, since: "later" };
		const answers = [slow.promise, Promise.resolve(later)];
		const report = new StatsReport({
			stats: () => answers.shift() as Promise<Stats>,
		});

		const first = report.refresh();
		await report.choose(PERIODS[0] as Period);
		slow.resolve(stats);
		await first;

		expect(report.stats?.since).toBe("later");
	});

	it("tops an axis at a round number at or above the highest bar", () => {
		const marks = (top: number) => {
			const { max, ticks } = axis(top);
			return [max, ...ticks.map((tick) => tick.label)];
		};

		expect(marks(0)).toEqual([1, "0", "0.5", "1"]);
		expect(marks(1.7)).toEqual([2, "0", "1", "2"]);
		expect(marks(2.4)).toEqual([5, "0", "2.5", "5"]);
		expect(marks(0.3)).toEqual([0.5, "0", "0.25", "0.5"]);
	});
});

/** A bar where nothing ended; a test fills in what it is about. */
function bar(start: string, changes: Partial<Tally> = {}) {
	return { start, ...combine([]), ...changes };
}

/** Answers with `stats`, or fails with `error` when given one; keeps what it was asked. */
class FakeSource implements StatsSource {
	readonly asked: PeriodId[] = [];

	constructor(
		public answer: Stats | null,
		private readonly error = "unreachable",
	) {}

	async stats(period: PeriodId): Promise<Stats> {
		this.asked.push(period);
		if (this.answer === null) {
			throw new Error(this.error);
		}
		return this.answer;
	}
}

const stats: Stats = {
	buckets: [
		bar("2026-10-13T12:00:00.000Z", {
			merged: 3,
			removed: 1,
			clean: 3,
			questionRounds: 1,
		}),
		bar("2026-10-13T18:00:00.000Z"),
		bar("2026-10-14T00:00:00.000Z"),
		bar("2026-10-14T06:00:00.000Z", { merged: 1, clean: 0, questionRounds: 2 }),
	],
	models: [
		{ model: null, ...bar("", { merged: 2, removed: 2, reviewRounds: 2 }) },
	],
	previous: bar("", { merged: 6, clean: 1, questionRounds: 9 }),
	devices: [
		{ device: "both", ...bar("", { merged: 1 }) },
		{ device: null, ...bar("", { merged: 1 }) },
	],
	boards: [],
	projects: [{ project: "/Users/me/wren", ...bar("", { merged: 1 }) }],

	since: "2026-08-25T10:00:00.000Z",
	skill: [],
	baselines: [],
};
