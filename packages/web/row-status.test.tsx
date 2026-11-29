import { describe, expect, it } from "bun:test";
import type { Needing } from "@splates/server/plans/browser";
import { statusOf } from "./row-status";
import { conversation, message } from "./testing";

describe("statusOf", () => {
	it("says a queued merge is waiting, and its place in line once the lock has told it", () => {
		const waiting = (mergePlace?: number) => {
			const row: Needing = {
				conversation: null,
				task: null,
				need: {
					kind: "working",
					subject: null,
					merge: "queued",
					...(mergePlace === undefined ? {} : { mergePlace }),
				},
			};
			return statusOf(row, "alpha", "main").text;
		};

		expect([waiting(), waiting(1), waiting(3)]).toEqual([
			"Waiting for merge",
			"Waiting for merge · next",
			"Waiting for merge · 3rd in line",
		]);
	});

	it("says a merged conversation is done", () => {
		const row: Needing = {
			conversation: conversation({
				messages: [
					message("agent", "## ✅ Merged header onto main\n\nIt wraps."),
				],
			}),
			task: null,
			need: { kind: "idle" },
		};

		expect(statusOf(row, "alpha", "main")).toEqual({
			text: "Done",
			label: "Done",
			urgent: false,
		});
	});

	it("shortens a status to the words before its subject, keeping the full text", () => {
		const row: Needing = {
			conversation: null,
			task: null,
			need: {
				kind: "waiting",
				why: "review",
				subject: "alpha",
				since: null,
				questions: [],
			},
		};

		expect(statusOf(row, "alpha", "main")).toEqual({
			text: "Ready to merge · alpha",
			label: "Ready to merge",
			urgent: true,
		});
	});

	it("says what it waits on and for how long, even once idle-stopped", () => {
		const row: Needing = {
			conversation: conversation({
				status: "stopped",
				signals: [
					{
						id: "w",
						name: "mdom.released",
						description: "mdom",
						state: "waiting",
						startedAt: new Date().toISOString(),
						deadline: new Date(Date.now() + 5 * 3_600_000 - 1000).toISOString(),
						since: null,
					},
				],
			}),
			task: null,
			need: { kind: "idle" },
		};

		expect(statusOf(row, "alpha", "main").text).toBe(
			"Waiting for mdom.released · 5h left",
		);
	});

	it("strips call arguments and counts down to clock firing for clock signals", () => {
		const row: Needing = {
			conversation: conversation({
				status: "idle",
				signals: [
					{
						id: "c",
						name: 'clock.in({ after: "5400s", tz: "America/New_York" })',
						description: "clock",
						state: "waiting",
						startedAt: new Date().toISOString(),
						deadline: new Date(Date.now() + 55 * 60_000).toISOString(),
						since: null,
						clock: {
							name: "clock.in",
							meaning: "Once after 90 minutes",
							startedAt: new Date().toISOString(),
							recurring: false,
							next: new Date(Date.now() + 25 * 60_000 - 1000).toISOString(),
							tz: "America/New_York",
						},
					},
				],
			}),
			task: null,
			need: { kind: "idle" },
		};

		expect(statusOf(row, "alpha", "main").label).toBe(
			"Waiting for clock.in · 25m left",
		);
	});

	it("says a deferred task is waiting for its blockers and keeps blocker refs in its label", () => {
		const row: Needing = {
			conversation: conversation({
				messages: [
					message(
						"agent",
						"## ⏸ Deferred upload-retry: waiting on #812\n\nNeeds the new client.",
					),
				],
			}),
			task: null,
			need: { kind: "idle" },
		};

		expect(
			statusOf(row, "alpha", "main", null, false, {
				left: 1,
				total: 2,
				refs: ["#812"],
			}),
		).toEqual({
			text: "Waiting for #812",
			label: "Waiting for #812",
			urgent: false,
		});
		expect(
			statusOf(row, "alpha", "main", null, false, { left: 0, total: 2 }),
		).toEqual({
			text: "Unblocked",
			label: "Unblocked",
			urgent: false,
		});
		expect(statusOf(row, "alpha", "main")).toEqual({
			text: "Waiting for blockers",
			label: "Waiting for blockers",
			urgent: false,
		});
	});
});
