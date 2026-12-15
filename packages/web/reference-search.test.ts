import { describe, expect, it } from "bun:test";
import type { TriggerItem } from "@assistant-ui/react";
import { FakeTimer } from "core/time/testing";
import { Mentions } from "./mentions";
import {
	groupBySection,
	REFERENCE_DEBOUNCE,
	ReferenceSearch,
	SECTION_LIMIT,
} from "./reference-search";

describe("ReferenceSearch", () => {
	const categories = [
		{ id: "todo", label: "Board" },
		{ id: "task", label: "Tasks" },
		{ id: "project", label: "Projects" },
	] as const;

	const item = (
		type: string,
		id: string,
		label: string,
		description?: string,
	): TriggerItem => ({ id, type, label, description });

	it("ranks exact and prefix matches ahead of substring matches within each section", () => {
		const index = new ReferenceSearch(categories, {
			todo: [
				item("todo", "[SPLATES TASK #412]", "Retry upload", "#412"),
				item("todo", "[SPLATES TASK #1200]", "Queued retry", "#1200"),
				item("todo", "[SPLATES TASK #12]", "Upload 413", "#12"),
			],
			task: [],
			project: [],
		});

		const result = index.search("12");
		expect(result.items.map((each) => each.description)).toEqual([
			"#12",
			"#1200",
			"#412",
		]);
		expect(result.totals.get("todo")).toBe(3);
	});

	it("caps each match-type section at SECTION_LIMIT while preserving total counts", () => {
		const todos = Array.from({ length: 12 }, (_, i) =>
			item(
				"todo",
				`[SPLATES TASK #${i + 1}]`,
				`Upload task ${i + 1}`,
				`#${i + 1}`,
			),
		);
		const index = new ReferenceSearch(categories, {
			todo: todos,
			task: [
				item("task", "[SPLATES TASK upload-retry]", "upload-retry", "working"),
			],
			project: [],
		});

		const result = index.search("upload");
		expect(result.sections.map((section) => section.label)).toEqual([
			"Board",
			"Tasks",
		]);
		expect(result.sections[0]?.items).toHaveLength(SECTION_LIMIT);
		expect(result.sections[0]?.total).toBe(12);
		expect(result.sections[1]?.items).toHaveLength(1);
		expect(result.sections[1]?.total).toBe(1);
		expect(result.items).toHaveLength(SECTION_LIMIT + 1);
	});

	it("groups flat items by section while preserving flat indices", () => {
		const flat = [
			item("todo", "t1", "First"),
			item("todo", "t2", "Second"),
			item("task", "k1", "Third"),
		];
		const grouped = groupBySection(flat, (each) => ({
			id: each.type,
			label: each.type === "todo" ? "Board" : "Tasks",
		}));
		expect(grouped.map((section) => section.label)).toEqual(["Board", "Tasks"]);
		expect(grouped[0]?.items.map((entry) => entry.index)).toEqual([0, 1]);
		expect(grouped[1]?.items.map((entry) => entry.index)).toEqual([2]);
	});
});

describe("Mentions debouncing", () => {
	it("coalesces rapid typing into one search after the debounce delay and flushes on demand", () => {
		const timer = new FakeTimer();
		const queries: string[] = [];
		const mentions = new Mentions(
			{
				"#": {
					debounce: REFERENCE_DEBOUNCE,
					search: (query) => {
						queries.push(query);
						return [
							{
								id: `hit:${query}`,
								label: query || "all",
								icon: null,
								written: `#${query} `,
								section: { id: "todo", label: "Board", total: 1 },
							},
						];
					},
				},
			},
			"",
			timer,
		);

		mentions.write("#", 1);
		expect(queries).toEqual([""]);

		mentions.write("#u", 2);
		mentions.write("#up", 3);
		mentions.write("#upl", 4);
		expect(queries).toEqual([""]);

		timer.fireTimeouts();
		expect(queries).toEqual(["", "upl"]);
		expect(mentions.matches[0]?.id).toBe("hit:upl");

		mentions.write("#upload", 7);
		expect(queries).toEqual(["", "upl"]);
		mentions.flush();
		expect(queries).toEqual(["", "upl", "upload"]);
		expect(mentions.matches[0]?.id).toBe("hit:upload");

		mentions.dispose();
	});
});
