import { describe, expect, it } from "bun:test";
import { combine, type Stats } from "@splates/server/stats/browser";
import { StatsPage } from "./stats";
import { StatsReport } from "./stats-report";
import { render, waitFor } from "./testing-library";

const base = combine([]);

describe("StatsDecisions", () => {
	it("shows skipped-by-precedent share, overrule rate, and bucket tooltips on StatsPage", async () => {
		const stats: Stats = {
			buckets: [
				{
					start: "2026-12-14T12:00:00.000Z",
					...base,
					merged: 3,
					questionsAsked: 20,
					decisionsSkipped: 8,
					decisionsOverruled: 1,
				},
				{
					start: "2026-12-14T18:00:00.000Z",
					...base,
					merged: 4,
					questionsAsked: 15,
					decisionsSkipped: 10,
					decisionsOverruled: 1,
				},
			],
			previous: {
				...base,
				merged: 5,
				questionsAsked: 30,
				decisionsSkipped: 10,
				decisionsOverruled: 2,
			},
			models: [],
			devices: [],
			boards: [],
			projects: [],
			since: "2026-12-01T00:00:00.000Z",
			skill: [],
			baselines: [],
		};

		const page = render(
			<StatsPage report={new StatsReport({ stats: async () => stats })} />,
		);

		const figure = await waitFor(() =>
			page.getByRole("figure", {
				name: "Questions skipped by precedent over the period",
			}),
		);
		expect(figure.textContent).toContain("34%");
		expect(figure.textContent).toContain("18 of 53");
		expect(figure.textContent).toContain("11%");
		expect(figure.textContent).toContain("2 of 18");
		expect(figure.textContent).toContain("16 held without intervention");
	});

	it("renders 0% skipped and dash overrule rate when questions were asked but none skipped yet", async () => {
		const stats: Stats = {
			buckets: [
				{
					start: "2026-12-14T12:00:00.000Z",
					...base,
					merged: 2,
					questionsAsked: 5,
					decisionsSkipped: 0,
					decisionsOverruled: 0,
				},
			],
			previous: null,
			models: [],
			devices: [],
			boards: [],
			projects: [],
			since: "2026-12-01T00:00:00.000Z",
			skill: [],
			baselines: [],
		};

		const page = render(
			<StatsPage report={new StatsReport({ stats: async () => stats })} />,
		);

		const figure = await waitFor(() =>
			page.getByRole("figure", {
				name: "Questions skipped by precedent over the period",
			}),
		);
		expect(figure.textContent).toContain("0%");
		expect(figure.textContent).toContain("0 of 5");
		expect(figure.textContent).toContain("\u2013");
	});
});
