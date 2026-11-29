import { describe, expect, it } from "bun:test";
import {
	combine,
	type PeriodId,
	type Stats,
} from "@splates/server/stats/browser";
import { StatsPage } from "./stats";
import { StatsReport } from "./stats-report";
import { act, fireEvent, render, waitFor } from "./testing-library";
import { TopBarFrame } from "./top-bar";

const tally = {
	...combine([]),
	merged: 2,
	removed: 0,
	clean: 1,
	questionRounds: 1,
	reviewRounds: 0,
	failedMerges: 0,
};

describe("StatsPage", () => {
	it("shows essential metrics for every model together, with no secondary sections", async () => {
		const measured = {
			...tally,
			timed: 2,
			spentMs: 600_000,
			used: 1,
			workedMs: 60_000,
			costed: 1,
			cost: 1.5,
		};
		const stats: Stats = {
			buckets: [{ start: "2026-10-14T00:00:00.000Z", ...measured }],
			previous: null,
			models: [
				{ model: "Opus 5.5", ...measured },
				{ model: null, ...tally },
			],
			devices: [{ device: "phone", ...tally }],
			boards: [],
			projects: [{ project: "/repo", ...tally }],
			since: "2026-09-28T10:00:00.000Z",
			skill: [],
			baselines: [],
		};
		const page = render(
			<StatsPage report={new StatsReport({ stats: async () => stats })} />,
		);

		const table = await waitFor(() =>
			page.getByRole("table", { name: "Task stats by model" }),
		);
		expect(page.getAllByRole("table")).toHaveLength(1);
		expect(
			Array.from(
				table.querySelectorAll("thead th"),
				(cell) => cell.textContent,
			),
		).toEqual(["Model", "Tasks", "Duration", "Working time", "Cost / task"]);
		expect(
			Array.from(table.querySelectorAll("tbody tr"), (row) =>
				Array.from(row.querySelectorAll("th, td"), (cell) => cell.textContent),
			),
		).toEqual([
			["Opus 5.5", "2", "5m", "1m", "$1.50"],
			["Unknown", "2", "\u2013", "\u2013", "\u2013"],
		]);
		expect(page.queryByRole("button", { name: "Everything else" })).toBeNull();
		expect(page.queryByRole("region", { name: "act on" })).toBeNull();
		expect(
			[
				"By device",
				"By project",
				"By skill version",
				"Questions per task",
				"Time waiting on you",
				"Why merges failed",
				"Why tasks were removed",
			].map((label) => page.queryByText(label)),
		).toEqual([null, null, null, null, null, null, null]);
		expect(page.getByText(/2 tasks ended in the last day/)).toBeTruthy();
		// Cost per task leads, then time per task.
		const charts = page
			.getAllByRole("figure")
			.map((each) => each.getAttribute("aria-label"));
		expect(charts).toEqual([
			"Cost per task over the period",
			"Time per task over the period",
		]);
	});

	it("charts tasks by board after time per task, with a legend and each bar's boards", async () => {
		const stats: Stats = {
			buckets: [
				{ start: "2026-10-14T00:00:00.000Z", ...tally, merged: 3 },
				{ start: "2026-10-14T01:00:00.000Z", ...tally, merged: 0 },
			],
			previous: { ...tally, merged: 1 },
			models: [{ model: "Opus 5.5", ...tally }],
			devices: [],
			boards: [
				{ board: 3, name: "splates", ended: [2, 0] },
				{ board: "unknown", name: null, ended: [1, 0] },
			],
			projects: [],
			since: "2026-09-28T10:00:00.000Z",
			skill: [],
			baselines: [],
		};
		const page = render(
			<StatsPage report={new StatsReport({ stats: async () => stats })} />,
		);

		const chart = await waitFor(() =>
			page.getByRole("figure", {
				name: "Tasks ended over the period by board",
			}),
		);
		expect(
			page
				.getAllByRole("figure")
				.map((each) => each.getAttribute("aria-label")),
		).toEqual([
			"Cost per task over the period",
			"Time per task over the period",
			"Tasks ended over the period by board",
		]);
		expect(
			Array.from(chart.querySelectorAll("li"), (each) => each.textContent),
		).toEqual(["splates", "Unknown"]);
		expect(chart.textContent).toContain("3 tasks in the last day");
		expect(chart.textContent).toContain("up from 1 the day before");
		expect(
			chart.querySelector('[aria-label$=": splates 2, Unknown 1"]'),
		).not.toBeNull();
		expect(
			chart.querySelector('[aria-label$=": no tasks ended"]'),
		).not.toBeNull();
	});

	it("says when the selected period has no tasks", async () => {
		const stats: Stats = {
			buckets: [],
			previous: null,
			models: [],
			devices: [],
			boards: [],
			projects: [],
			since: "2026-09-28T10:00:00.000Z",
			skill: [],
			baselines: [],
		};
		const page = render(
			<StatsPage report={new StatsReport({ stats: async () => stats })} />,
		);
		await waitFor(() => page.getByText("No tasks ended in this period."));
	});

	it("says nothing has ended yet, before any task has", async () => {
		const empty: Stats = {
			buckets: [],
			previous: null,
			models: [],
			devices: [],
			boards: [],
			projects: [],

			since: null,
			skill: [],
			baselines: [],
		};
		const page = render(
			<StatsPage report={new StatsReport({ stats: async () => empty })} />,
		);

		await waitFor(() => page.getByText(/No task has ended/));
	});

	it("looks at the period picked, and says which", async () => {
		const asked: PeriodId[] = [];
		const stats: Stats = {
			buckets: [{ start: "2026-10-12T00:00:00.000Z", ...tally }],
			previous: null,
			models: [],
			devices: [],
			boards: [],
			projects: [],

			since: "2026-10-12T10:00:00.000Z",
			skill: [],
			baselines: [],
		};
		const slot = document.createElement("div");
		document.body.append(slot);
		const page = render(
			<TopBarFrame value={{ slot, project: "mono", area: { page: "stats" } }}>
				<StatsPage
					report={
						new StatsReport({
							stats: async (period) => {
								asked.push(period);
								return stats;
							},
						})
					}
				/>
			</TopBarFrame>,
		);
		await waitFor(() => page.getByText(/^2 tasks ended/));

		await act(async () =>
			fireEvent.click(page.getByRole("tab", { name: "All time" })),
		);

		await waitFor(() =>
			expect(
				page
					.getByRole("tab", { name: "All time" })
					.getAttribute("aria-selected"),
			).toBe("true"),
		);
		expect(asked).toEqual(["1d", "all"]);
		expect(page.getByText(/^2 tasks ended/).textContent).toMatch(
			/^2 tasks ended counting since/,
		);
	});
});
