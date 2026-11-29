import { describe, expect, it } from "bun:test";
import { parseTimeline, reportBody } from "./report-body";

describe("reportBody", () => {
	it("splits opening summary and **Timeline:** items with callouts", () => {
		const body = [
			"Thread headers stay on a single row at phone widths.",
			"",
			"**Timeline:**",
			"- **Tried shrinking button padding first.** Still wrapped at 390px.",
			"- Pivot: **Moved secondary actions into a menu.** Keeps header fixed-height.",
			"- Decision: **Kept Archive outside on desktop.** Stays one click away.",
			"- Caveat: **Not checked on iOS Safari.** Tested in headless Chrome only.",
		].join("\n");

		expect(reportBody(body)).toEqual({
			summary: "Thread headers stay on a single row at phone widths.",
			timeline: [
				{
					kind: "step",
					lead: "Tried shrinking button padding first.",
					body: "Still wrapped at 390px.",
				},
				{
					kind: "pivot",
					lead: "Moved secondary actions into a menu.",
					body: "Keeps header fixed-height.",
				},
				{
					kind: "decision",
					lead: "Kept Archive outside on desktop.",
					body: "Stays one click away.",
				},
				{
					kind: "caveat",
					lead: "Not checked on iOS Safari.",
					body: "Tested in headless Chrome only.",
				},
			],
			before: "",
			after: "",
			rest: "",
		});
	});

	it("accepts explicit **Summary:**, bold callout labels, and #### headings", () => {
		const body = [
			"**Summary:** Superseded by a fix on main.",
			"",
			"#### Before",
			"",
			"Uploads retried 413 forever.",
			"",
			"#### Timeline",
			"- **Pivot:** **Dropped the branch.** Rebase pulled in the fix.",
			"- **Caveat:** Legacy clients still retry until refreshed.",
			"",
			"#### After",
			"",
			"Uploads stop on 413.",
		].join("\n");

		expect(reportBody(body)).toEqual({
			summary: "Superseded by a fix on main.",
			timeline: [
				{
					kind: "pivot",
					lead: "Dropped the branch.",
					body: "Rebase pulled in the fix.",
				},
				{
					kind: "caveat",
					lead: "",
					body: "Legacy clients still retry until refreshed.",
				},
			],
			before: "Uploads retried 413 forever.",
			after: "Uploads stop on 413.",
			rest: "",
		});
	});

	it("keeps unknown headings in rest without corrupting summary", () => {
		const body = [
			"Moved the header.",
			"",
			"### Demo",
			"",
			"Open the page.",
		].join("\n");

		expect(reportBody(body)).toEqual({
			summary: "Moved the header.",
			timeline: [],
			before: "",
			after: "",
			rest: "### Demo\n\nOpen the page.",
		});
	});

	it("joins indented continuation lines onto the preceding timeline bullet", () => {
		const items = parseTimeline(
			"- Pivot: **Switched to Retry-After.**\n  Honors the provider window.",
		);
		expect(items).toEqual([
			{
				kind: "pivot",
				lead: "Switched to Retry-After.",
				body: "Honors the provider window.",
			},
		]);
	});
});
