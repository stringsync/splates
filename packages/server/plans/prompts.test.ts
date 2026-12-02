import { describe, expect, it } from "bun:test";
import { directive, leadingDirectives } from "./prompts";

describe("directives", () => {
	it("splits the directives a text starts with from the rest", () => {
		expect(
			leadingDirectives(
				"[SPLATES TASK #12]\n\n[SPLATES LANE 2] and keep it small",
			),
		).toEqual({
			directives: ["[SPLATES TASK #12]", "[SPLATES LANE 2]"],
			rest: "and keep it small",
		});
		expect(leadingDirectives("[SPLATES CHECKPOINT]")).toEqual({
			directives: ["[SPLATES CHECKPOINT]"],
			rest: "",
		});
	});

	it("finds none in a text that starts with anything else, or one half typed", () => {
		const texts = [
			"see [SPLATES TASK #12]",
			"[SPLATES TASK #12",
			"[SPLATES TASK #12]and",
			"[splates task #12]",
		];

		expect(texts.map(leadingDirectives)).toEqual(
			texts.map((text) => ({ directives: [], rest: text })),
		);
	});

	it("reads a queued task's directive from before the rename as its task's", () => {
		expect(
			[
				"[SPLATES TODO #12]",
				"[SPLATES TODO DONE #12]",
				"[SPLATES TODO ADDED #12]",
				"[SPLATES TODO later]",
			].map(directive),
		).toEqual([
			"[SPLATES TASK #12]",
			"[SPLATES TASK DONE #12]",
			"[SPLATES TASK ADDED #12]",
			"[SPLATES TODO later]",
		]);
	});
});
