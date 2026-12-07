import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import type { ChangelogPage as Data } from "@splates/server/changelog/browser";
import type { ChangelogQuery } from "./api/changelog";
import { ChangelogPage } from "./changelog-page";
import { PageReadings, PageReadingsContext } from "./page-readings";
import { cleanup, fireEvent, render, waitFor } from "./testing-library";
import { TopBarFrame } from "./top-bar";

describe("ChangelogPage", () => {
	afterEach(() => {
		queries.length = 0;
		cleanup();
		document.body.replaceChildren();
	});

	it("shows pending rows then a page of releases, the next page on Show more, and asks for a chip's project", async () => {
		const slot = document.createElement("header");
		document.body.appendChild(slot);
		const view = render(
			<TopBarFrame value={{ slot, area: { page: "changelog" } }}>
				<ChangelogPage load={load} />
			</TopBarFrame>,
		);
		await waitFor(() => view.getByText("Maintenance release."));
		const rows = () =>
			view
				.getAllByRole("article")
				.map((each) => each.getAttribute("aria-label"));

		expect(rows()).toEqual([
			"vexml Unreleased · patch",
			"splates 0.9.0 · Dec 3, 2026",
			"vexml 2.0.5 · Dec 2, 2026",
		]);
		expect(view.getByText("Slurs clear accidentals.").tagName).toBe("STRONG");
		expect(view.getByText("air").tagName).toBe("CODE");
		expect(
			view.getByRole("img", { name: "A slur" }).getAttribute("src"),
		).toContain("/api/changelog/media?folder=vexml&file=slur.png");
		expect(view.getByText("GIF")).toBeTruthy();

		fireEvent.click(view.getByRole("button", { name: "Show more" }));
		await waitFor(() => expect(rows()).toHaveLength(4));
		expect(rows()[3]).toBe("splates 0.8.0 · Nov 1, 2026");
		expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
		expect(queries).toEqual([{}, { cursor: "2" }]);

		fireEvent.click(view.getByRole("button", { name: "splates" }));
		await waitFor(() =>
			expect(rows()).toEqual([
				"splates 0.9.0 · Dec 3, 2026",
				"splates 0.8.0 · Nov 1, 2026",
			]),
		);
		expect(queries.at(-1)).toEqual({ folder: "splates" });

		fireEvent.click(view.getByRole("button", { name: "splates" }));
		await waitFor(() => expect(rows()).toHaveLength(3));
	});

	it("opens a revisit on the last feed, and a new project on the skeleton", async () => {
		const slot = document.createElement("header");
		document.body.appendChild(slot);
		const shown = (readings: PageReadings, with_: typeof load) =>
			render(
				<PageReadingsContext value={readings}>
					<TopBarFrame value={{ slot, area: { page: "changelog" } }}>
						<ChangelogPage load={with_} />
					</TopBarFrame>
				</PageReadingsContext>,
			);
		const readings = new PageReadings();
		const first = shown(readings, load);
		await waitFor(() => first.getByText("Maintenance release."));
		first.unmount();

		const never = () => new Promise<Data>(() => {});
		const again = shown(readings, never);
		expect(again.getByText("Maintenance release.")).toBeTruthy();
		again.unmount();

		const fresh = shown(new PageReadings(), never);
		expect(fresh.getByLabelText("Reading changelog")).toBeTruthy();
	});

	it("shows a calm skeleton while reading, and Try again after a failed read", async () => {
		const slot = document.createElement("header");
		document.body.appendChild(slot);
		let fail = true;
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const flaky = async (query: ChangelogQuery): Promise<Data> => {
			await gate;
			if (fail) {
				throw new Error("changelog unreadable");
			}
			return load(query);
		};
		const view = render(
			<TopBarFrame value={{ slot, area: { page: "changelog" } }}>
				<ChangelogPage load={flaky} />
			</TopBarFrame>,
		);
		expect(
			view.getByLabelText("Reading changelog").getAttribute("aria-busy"),
		).toBe("true");
		release();
		const retry = await waitFor(() =>
			view.getByRole("button", { name: /try again/i }),
		);
		fail = false;
		fireEvent.click(retry);
		await waitFor(() => view.getByText("Maintenance release."));
	});
});

const queries: ChangelogQuery[] = [];

/** Answers like the server, two releases a page. */
const load = async (query: ChangelogQuery): Promise<Data> => {
	queries.push(query);
	const releases = RELEASES.filter(
		(each) => query.folder === undefined || each.project === query.folder,
	);
	const offset = Number(query.cursor ?? 0);
	const end = offset + 2;
	return {
		projects: ["splates", "vexml"],
		pending:
			offset === 0
				? PENDING.filter(
						(each) =>
							query.folder === undefined || each.project === query.folder,
					)
				: [],
		releases: releases.slice(offset, end),
		...(end < releases.length && { next: String(end) }),
	};
};

const PENDING: Data["pending"] = [
	{
		project: "vexml",
		count: 1,
		bump: "patch",
		groups: [
			{
				title: "Fixed",
				items: [
					{
						text: "**Slurs clear accidentals.** Wider `air`.",
						attachments: [
							{
								kind: "media",
								src: "/api/changelog/media?folder=vexml&file=slur.png",
								alt: "A slur",
								gif: false,
							},
						],
					},
				],
			},
		],
	},
];

const RELEASES: Data["releases"] = [
	{
		project: "splates",
		version: "0.9.0",
		date: "2026-12-03",
		intro: "Maintenance release.",
		groups: [],
	},
	{
		project: "vexml",
		version: "2.0.5",
		date: "2026-12-02",
		intro: "",
		groups: [
			{
				title: "Added",
				items: [
					{
						text: "**Live editing.**",
						attachments: [
							{ kind: "media", src: "/x.gif", alt: "Editing", gif: true },
						],
					},
				],
			},
		],
	},
	{
		project: "splates",
		version: "0.8.0",
		date: "2026-11-01",
		intro: "Earlier.",
		groups: [],
	},
];
