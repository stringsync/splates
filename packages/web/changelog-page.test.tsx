import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import type { ChangelogPage as Data } from "@splates/server/changelog/browser";
import { ChangelogPage } from "./changelog-page";
import { cleanup, fireEvent, render, waitFor } from "./testing-library";
import { TopBarFrame } from "./top-bar";

describe("ChangelogPage", () => {
	afterEach(() => {
		cleanup();
		document.body.replaceChildren();
	});

	it("mixes every project's rows, pending first then releases by date, and narrows to a chip's project", async () => {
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
			"splates 0.8.0 · Nov 1, 2026",
		]);
		expect(view.getByText("Slurs clear accidentals.").tagName).toBe("STRONG");
		expect(view.getByText("air").tagName).toBe("CODE");
		expect(
			view.getByRole("img", { name: "A slur" }).getAttribute("src"),
		).toContain("/api/changelog/media?folder=vexml&file=slur.png");
		expect(view.getByText("GIF")).toBeTruthy();

		fireEvent.click(view.getByRole("button", { name: "splates" }));
		expect(rows()).toEqual([
			"splates 0.9.0 · Dec 3, 2026",
			"splates 0.8.0 · Nov 1, 2026",
		]);

		fireEvent.click(view.getByRole("button", { name: "splates" }));
		expect(rows()).toHaveLength(4);
	});
});

const load = async (): Promise<Data> => DATA;

const DATA: Data = {
	projects: [
		{
			name: "splates",
			unreleased: { count: 0, groups: [] },
			releases: [
				{
					version: "0.9.0",
					date: "2026-12-03",
					intro: "Maintenance release.",
					groups: [],
				},
				{ version: "0.8.0", date: "2026-11-01", intro: "Earlier.", groups: [] },
			],
		},
		{
			name: "vexml",
			unreleased: {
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
			releases: [
				{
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
			],
		},
	],
};
