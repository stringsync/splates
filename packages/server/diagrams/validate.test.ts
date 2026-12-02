import { describe, expect, test } from "bun:test";
import type { DiagramRenderer } from "./diagram-routes";
import { d2Blocks } from "./testing";
import { formatD2Error, validateD2Blocks } from "./validate";

describe("formatD2Error", () => {
	test("turns @terrastruct/d2 JSON error arrays into readable line messages", () => {
		const raw = JSON.stringify([
			{
				range: "index,2:0:37-2:4:41",
				errmsg: 'index:3:1: reserved field "Near" must have a value',
			},
		]);
		expect(formatD2Error(new Error(raw))).toBe(
			'line 3:1: reserved field "Near" must have a value',
		);
	});

	test("joins multiple D2 diagnostics onto separate lines", () => {
		const raw = JSON.stringify([
			{ range: "index,0:0:0-0:5:5", errmsg: "index:1:1: missing destination" },
			{
				range: "index,0:5:5-0:6:6",
				errmsg: "index:1:6: maps must be terminated with }",
			},
		]);
		expect(formatD2Error(new Error(raw))).toBe(
			"line 1:1: missing destination\nline 1:6: maps must be terminated with }",
		);
	});

	test("passes plain error messages through unchanged", () => {
		expect(formatD2Error(new Error("missing closing brace"))).toBe(
			"missing closing brace",
		);
		expect(formatD2Error("boom")).toBe("boom");
	});
});

describe("d2Blocks", () => {
	test("extracts non-empty d2 fences with their section and line number", () => {
		const md = [
			"# task",
			"",
			"## Before",
			"",
			"Old flow.",
			"",
			"```d2",
			"a -> b",
			"```",
			"",
			"```ts",
			"const ignored = 1;",
			"```",
			"",
			"## After",
			"",
			"```d2",
			"   ",
			"```",
			"",
			"~~~d2",
			"a -> c",
			"~~~",
		].join("\n");
		expect(d2Blocks(md)).toEqual([
			{ source: "a -> b", line: 7, section: "Before" },
			{ source: "a -> c", line: 21, section: "After" },
		]);
	});

	test("ignores headings inside code fences and inline triple-backtick spans", () => {
		const md = [
			"## Before",
			"",
			"Inline ```d2``` is not a fence.",
			"",
			"````markdown",
			"## Fake",
			"```d2",
			"not -> real",
			"```",
			"````",
			"",
			"```d2",
			"real -> block",
			"```",
		].join("\n");
		expect(d2Blocks(md)).toEqual([
			{ source: "real -> block", line: 12, section: "Before" },
		]);
	});
});

describe("validateD2Blocks", () => {
	test("skips the renderer when markdown contains no d2 blocks", async () => {
		let calls = 0;
		const renderer: DiagramRenderer = {
			async render() {
				calls++;
				return "<svg />";
			},
		};
		expect(await validateD2Blocks("## After\n\nJust text.", renderer)).toEqual(
			[],
		);
		expect(calls).toBe(0);
	});

	test("reports each invalid d2 block with its section, line, and formatted error", async () => {
		const md = [
			"# near-band",
			"",
			"## Before",
			"",
			"```d2",
			"Green -> Near",
			"```",
			"",
			"## After",
			"",
			"```d2",
			'Green -> "Near"',
			"```",
		].join("\n");
		const renderer: DiagramRenderer = {
			async render(source) {
				if (source.includes("-> Near")) {
					throw new Error(
						JSON.stringify([
							{
								errmsg: 'index:1:10: reserved field "Near" must have a value',
							},
						]),
					);
				}
				return "<svg />";
			},
		};
		expect(await validateD2Blocks(md, renderer)).toEqual([
			'## Before (line 5): line 1:10: reserved field "Near" must have a value',
		]);
	});

	test("validates real D2 blocks with @terrastruct/d2", async () => {
		const invalid = [
			"# near-band",
			"",
			"## After",
			"",
			"```d2",
			"direction: right",
			'Green -> Near: ">= 75%"',
			'Near -> Green: "<= 70%"',
			"```",
		].join("\n");
		const problems = await validateD2Blocks(invalid);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain("## After (line 5):");
		expect(problems[0]).toContain('reserved field "Near"');

		const valid = invalid.replaceAll("Near", '"Near"');
		expect(await validateD2Blocks(valid)).toEqual([]);
	});
});
