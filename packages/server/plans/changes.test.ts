import { describe, expect, test } from "bun:test";
import { changesOf } from "./changes";

describe("changesOf", () => {
	test("reads each bullet's bold lead, body and picture", () => {
		const details = [
			"**Changes:**",
			"- **New Export menu.** Sits in the toolbar. ![menu](/tmp/menu.png)",
			"- **PDF export.** Page breaks match what prints.",
		].join("\n");
		expect(changesOf(details)).toEqual([
			{
				lead: "New Export menu.",
				body: "Sits in the toolbar.",
				picture: { src: "/tmp/menu.png", alt: "menu" },
			},
			{
				lead: "PDF export.",
				body: "Page breaks match what prints.",
				picture: null,
			},
		]);
	});

	test("keeps a picture on the line under its bullet", () => {
		const details = [
			"**Changes:**",
			"- **MIDI export.** Every voice plays back.",
			"  ![midi](</tmp/a b.png>)",
		].join("\n");
		expect(changesOf(details)[0]?.picture).toEqual({
			src: "/tmp/a b.png",
			alt: "midi",
		});
		expect(changesOf(details)[0]?.body).toBe("Every voice plays back.");
	});

	test("stops at the first line at the margin after the list", () => {
		const details = [
			"Some words first.",
			"",
			"**Changes:**",
			"- **One.** First.",
			"",
			"Checks were run.",
			"- **Not a change.** After the list.",
		].join("\n");
		expect(changesOf(details).map((each) => each.lead)).toEqual(["One."]);
	});

	test("finds nothing without the label, or with it only in a fence", () => {
		expect(changesOf("- **One.** First.")).toEqual([]);
		expect(changesOf("```\n**Changes:**\n- **One.** First.\n```")).toEqual([]);
	});
});
