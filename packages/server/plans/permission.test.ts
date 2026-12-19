import { describe, expect, it } from "bun:test";
import { stretches } from "./asked";
import { asksPermission, permissionOf } from "./permission";

describe("permission queue card parsing", () => {
	it("expands task ranges with hyphen, en-dash, em-dash, and word separators when no command line is present", () => {
		const headings = [
			"## 🔐 Permission: queue #5085-#5088: Engraving fixes",
			"## 🔐 Permission: queue #5085\u2013#5088: Engraving fixes",
			"## 🔐 Permission: queue #5085\u2014#5088: Engraving fixes",
			"## 🔐 Permission: queue #5085-5088: Engraving fixes",
			"## 🔐 Permission: queue #5085 to #5088: Engraving fixes",
			"## 🔐 Permission: queue tasks #5085-#5088: Engraving fixes",
		];
		const expected = {
			action: "queue" as const,
			lane: null,
			tasks: [5085, 5086, 5087, 5088],
			title: "Engraving fixes",
			body: "Four fixes.",
		};

		expect(headings.map(asksPermission)).toEqual(headings.map(() => true));
		expect(
			headings.map((heading) => permissionOf(heading, "Four fixes.")),
		).toEqual(headings.map(() => expected));
	});

	it("accepts common task list separators, spaces, optional #, and mixed ranges", () => {
		expect(
			permissionOf(
				"## 🔐 Permission: queue #12 and #14: Upload fixes",
				"Body.",
			),
		).toEqual({
			action: "queue",
			lane: null,
			tasks: [12, 14],
			title: "Upload fixes",
			body: "Body.",
		});

		expect(
			permissionOf(
				"## 🔐 Permission: queue #12, #14, and #16: Upload fixes",
				"Body.",
			),
		).toEqual({
			action: "queue",
			lane: null,
			tasks: [12, 14, 16],
			title: "Upload fixes",
			body: "Body.",
		});

		expect(
			permissionOf(
				"## 🔐 Permission: queue #12 #14 #16: Upload fixes",
				"Body.",
			),
		).toEqual({
			action: "queue",
			lane: null,
			tasks: [12, 14, 16],
			title: "Upload fixes",
			body: "Body.",
		});

		expect(
			permissionOf(
				"## 🔐 Permission: queue #12, 14, 16-18: Upload fixes",
				"Body.",
			),
		).toEqual({
			action: "queue",
			lane: null,
			tasks: [12, 14, 16, 17, 18],
			title: "Upload fixes",
			body: "Body.",
		});
	});

	it("prefers exact task IDs from the splates queue add command line over a summarized heading range", () => {
		const found = stretches(
			[
				"## 🔐 Permission: queue #5085-#5095: Engraving fixes",
				"",
				"`splates queue add 5085 5086 5088 5095`",
				"",
				"Why not auto-queued: the Agents setting is Never.",
				"",
				"Four non-contiguous tasks.",
			].join("\n"),
		);

		expect(found).toEqual([
			{
				type: "permission",
				permission: {
					action: "queue",
					lane: null,
					tasks: [5085, 5086, 5088, 5095],
					title: "Engraving fixes",
					body: "Why not auto-queued: the Agents setting is Never.\n\nFour non-contiguous tasks.",
				},
			},
		]);
	});

	it("extracts task and lane IDs from inline or fenced splates commands when the heading summarizes a group", () => {
		expect(
			permissionOf(
				"## 🔐 Permission: queue 4 engraving tasks: Engraving pass",
				[
					"```sh",
					"splates queue add 5085 5086 5087 5088",
					"```",
					"",
					"All four are ready.",
				].join("\n"),
			),
		).toEqual({
			action: "queue",
			lane: null,
			tasks: [5085, 5086, 5087, 5088],
			title: "Engraving pass",
			body: "All four are ready.",
		});

		expect(
			permissionOf(
				"## 🔐 Permission: queue: Billing export",
				"`bunx @stringsync/splates lane queue 7`\n\nReady to go.",
			),
		).toEqual({
			action: "queue",
			lane: 7,
			tasks: [],
			title: "Billing export",
			body: "Ready to go.",
		});

		expect(
			permissionOf(
				"## 🔐 Permission: queue cross-project fixes",
				"`splates --project wren queue add 404 405`\n\nNeeded by reports.",
			),
		).toEqual({
			action: "queue",
			lane: null,
			tasks: [404, 405],
			project: "wren",
			title: "cross-project fixes",
			body: "Needed by reports.",
		});
	});

	it("accepts emoji variation selectors, optional # on lane IDs, and colons inside the title", () => {
		expect(
			permissionOf(
				"## 🔐\uFE0F Permission: queue lane #7: Engraving pass: slurs",
				"`splates/bin/splates lane queue 7`\n\nThree tasks.",
			),
		).toEqual({
			action: "queue",
			lane: 7,
			tasks: [],
			title: "Engraving pass: slurs",
			body: "Three tasks.",
		});

		expect(
			permissionOf(
				"## 🔐\uFE0F Permission: run command: run tests",
				"`bun test`\n\nReason: busy\n\nMachine is busy.",
			),
		).toEqual({
			action: "run-command",
			lane: null,
			tasks: [],
			title: "run tests",
			body: "Machine is busy.",
			command: "bun test",
			reason: "busy",
		});
	});

	it("falls back to plain markdown text when neither heading nor body yields a lane or task ID", () => {
		const text =
			"## 🔐 Permission: queue something later\n\nNo task numbers or command here.";

		expect(stretches(text)).toEqual([{ type: "text", text }]);
	});

	it("parses multiple permission queue cards in one reply and stops at a trailing heading", () => {
		const found = stretches(
			[
				"## 🔐 Permission: queue #10-#11: First batch",
				"",
				"`splates queue add 10 11`",
				"",
				"## 🔐 Permission: queue #12 and #13: Second batch",
				"",
				"`splates queue add 12 13`",
				"",
				"## Notes",
				"",
				"Extra context.",
			].join("\n"),
		);

		expect(found).toEqual([
			{
				type: "permission",
				permission: {
					action: "queue",
					lane: null,
					tasks: [10, 11],
					title: "First batch",
					body: "",
				},
			},
			{
				type: "permission",
				permission: {
					action: "queue",
					lane: null,
					tasks: [12, 13],
					title: "Second batch",
					body: "",
				},
			},
			{
				type: "text",
				text: "## Notes\n\nExtra context.",
			},
		]);
	});
});
