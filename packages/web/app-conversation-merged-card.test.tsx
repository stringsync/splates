import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Outcome } from "@splates/server/stats/testing";
import {
	cleanup,
	conversation,
	fireEvent,
	message,
	Testing,
	waitFor,
	within,
} from "./testing";

function header(): Outcome {
	return {
		project: "/repo",
		task: "header",
		base: "main",
		ended: "merged",
		startedAt: "2026-10-14T09:20:00.000Z",
		endedAt: "2026-10-14T10:00:00.000Z",
		questionRounds: 0,
		reviewRounds: 0,
		failedMerges: 0,
		findings: [{ kind: "stopped", at: "2026-10-14T09:30:00.000Z" }],
		conversation: "c1",
		agent: null,
		model: null,
	};
}

describe("App's merged card actions", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
		testing.landed.header = { outcome: header(), baseline: null };
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	it("puts the summary inside the card and bookends Before and After on the Timeline without Checks", async () => {
		testing.landed.header = {
			outcome: {
				...header(),
				outcome: [
					"## Before\n\nThe header wraps.",
					"## After\n\nThe header stays on one line.\n\nChecked at 390px.",
					"## Checks\n\n- [x] Checked at 390px\n- [ ] Not tried in Safari\n  No Mac to hand.",
				].join("\n\n"),
			},
			baseline: null,
		};
		const view = await testing.openConversations([
			conversation({
				messages: [
					message(
						"agent",
						"## ✅ Merged header onto main\n\nThe report's words.",
					),
				],
			}),
		]);
		const card = await waitFor(() =>
			view.getByRole("region", { name: "merged header" }),
		);
		const summary = within(card).getByRole("region", { name: "Summary" });
		expect(within(summary).getByText("The report's words.")).not.toBeNull();
		const timeline = within(card).getByRole("region", { name: "Timeline" });
		const before = within(timeline).getByRole("listitem", { name: "before" });
		expect(within(before).getByText("The header wraps.")).not.toBeNull();
		const after = within(timeline).getByRole("listitem", { name: "after" });
		expect(within(after).getByText("Checked at 390px.")).not.toBeNull();
		expect(
			within(after).getByText("The header stays on one line."),
		).not.toBeNull();
		expect(within(card).queryByRole("region", { name: "checks" })).toBeNull();
		expect(within(card).queryByText("No Mac to hand.")).toBeNull();
	});

	it("renders Pivot, Decision, and Caveat callouts on the Timeline between Before and After", async () => {
		testing.landed.header = {
			outcome: {
				...header(),
				outcome:
					"## Before\n\nThe header wraps.\n\n## After\n\nThe header stays on one line.",
			},
			baseline: null,
		};
		const view = await testing.openConversations([
			conversation({
				messages: [
					message(
						"agent",
						[
							"## ✅ Merged header onto main",
							"",
							"Headers stay single-row on phones.",
							"",
							"**Timeline:**",
							"- **Shrank padding first.** Still wrapped at 390px.",
							"- Pivot: **Added an overflow menu.** Keeps header fixed-height.",
							"- Decision: **Kept Archive outside on desktop.** One click away.",
							"- Caveat: **Not tested on iOS Safari.** Checked in headless Chrome only.",
						].join("\n"),
					),
				],
			}),
		]);
		const card = await waitFor(() =>
			view.getByRole("region", { name: "merged header" }),
		);
		const list = within(card).getByRole("list", { name: "timeline" });
		const items = within(list).getAllByRole("listitem");
		expect(items).toHaveLength(6);
		expect(items[0]?.textContent).toContain("Before");
		expect(items[2]?.textContent).toContain("Pivot");
		expect(items[3]?.textContent).toContain("Decision");
		expect(items[4]?.textContent).toContain("Caveat");
		expect(items[5]?.textContent).toContain("After");
	});

	it("names the companions of a shared landing gate", async () => {
		testing.landed.header = {
			outcome: { ...header(), batch: ["sidebar", "header", "footer"] },
			baseline: null,
		};
		const view = await testing.openConversations([
			conversation({
				messages: [message("agent", "## ✅ Merged header onto main\n\nDone.")],
			}),
		]);
		const card = view.getByRole("region", { name: "merged header" });
		const stats = await waitFor(() =>
			within(card).getByRole("button", { name: "Stats" }),
		);
		fireEvent.click(stats);
		expect(within(card).getByText("Gated with sidebar, footer")).not.toBeNull();
	});

	it("gives a removed card its time and size, without the gate", async () => {
		testing.landed.header = {
			outcome: {
				...header(),
				ended: "removed",
				size: { files: 2, added: 10, removed: 3 },
			},
			baseline: null,
		};
		const view = await testing.openConversations([
			conversation({
				messages: [
					message(
						"agent",
						"## 🧹 Removed header: superseded by a fix on main\n\nThe task set out to move the header.",
					),
				],
			}),
		]);
		const went = await waitFor(() =>
			view.getByRole("region", { name: "stats" }),
		);
		fireEvent.click(within(went).getByRole("button", { name: "Stats" }));

		expect(within(went).getByText("Time")).not.toBeNull();
		expect(within(went).getByText("2 files")).not.toBeNull();
		expect(within(went).queryByText("Gate passed first try")).toBeNull();
		expect(within(went).queryByText("Decisions")).toBeNull();
	});

	it("shows an older outcome in full under its own Summary alongside the agent's report", async () => {
		testing.landed.header = {
			outcome: {
				...header(),
				outcome: "Moved the header.\n\n### Demo\n\nOpen the page.",
			},
			baseline: null,
		};
		const view = await testing.openConversations([
			conversation({
				messages: [message("agent", "## ✅ Merged header onto main\n\nDone.")],
			}),
		]);
		const card = view.getByRole("region", { name: "merged header" });
		expect(
			within(card).getByRole("heading", { name: "Summary" }),
		).not.toBeNull();
		expect(within(card).getByText("Done.")).not.toBeNull();
		expect(within(card).getByText("Moved the header.")).not.toBeNull();
		const outcome = await waitFor(() =>
			view.getByRole("region", { name: "outcome" }),
		);
		expect(within(outcome).getByText("Open the page.")).not.toBeNull();
		expect(within(card).queryByRole("button", { name: "More" })).toBeNull();
	});

	it("leads with the outcome's first paragraph when the report says nothing, with nothing under it when there is no more", async () => {
		testing.landed.header = {
			outcome: { ...header(), outcome: "Moved the header." },
			baseline: null,
		};
		const view = await testing.openConversations([
			conversation({
				messages: [message("agent", "## ✅ Merged header onto main")],
			}),
		]);
		const card = view.getByRole("region", { name: "merged header" });

		await waitFor(() => within(card).getByText("Moved the header."));
		expect(within(card).queryByRole("region", { name: "outcome" })).toBeNull();
	});
});
