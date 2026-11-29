import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { SERVER_TOLD } from "@splates/server/conversations";
import { quotaHandOffReference } from "@splates/server/plans/browser";
import {
	act,
	cleanup,
	conversation,
	fireEvent,
	message,
	Testing,
	waitFor,
	within,
} from "./testing";

const AGENTS = [
	{ id: "claude", name: "Claude", settings: [], limits: [] },
	{ id: "codex", name: "Codex", settings: [], limits: [] },
	{ id: "antigravity", name: "Antigravity", settings: [], limits: [] },
];

describe("Automatic quota handoff in the web UI", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	it("automatically switches the open view when the active conversation hands off and shows the branch-in fork card", async () => {
		const reason = "Claude ran out of quota (5-hour limit reached)";
		const c1 = conversation({
			id: "c1",
			agent: "claude",
			task: "fix-bug",
			status: "running",
			messages: [message("user", "Fix the bug")],
		});
		const c2 = conversation({
			id: "c2",
			agent: "codex",
			task: "fix-bug",
			status: "running",
			handedOffFrom: {
				id: "c1",
				reason,
				agent: "claude",
			},
			messages: [
				{
					...message(
						"user",
						quotaHandOffReference(
							"fix-bug",
							"/repo/.git/splates/conversations/c1/transcript.md",
							"Claude",
						),
					),
					told: SERVER_TOLD,
				},
			],
		});

		const view = await testing.openConversations([c1], "c1", {}, AGENTS);
		await waitFor(() => expect(view.getByText("Fix the bug")).toBeTruthy());

		// Server starts c2 and marks c1 archived + handedOffTo: "c2".
		await testing.say(c2);
		await testing.say({
			...c1,
			status: "stopped",
			archived: true,
			task: null,
			lastTask: "fix-bug",
			handedOffTo: "c2",
			handedOffReason: reason,
		});

		await waitFor(() => expect(location.hash).toBe("#conversations/c2"));
		const banner = await view.findByRole("status", {
			name: "automatic handoff",
		});
		expect(within(banner).getByText("Auto handed off")).toBeTruthy();
		expect(within(banner).getByText("· Claude → Codex")).toBeTruthy();
		expect(within(banner).getByText(reason)).toBeTruthy();
		// Duplicate opening hairline is suppressed when the branch-in card is shown.
		expect(view.queryByText("(Claude out of quota)")).toBeNull();
	});

	it("shows matching forked breadcrumbs on both origin and destination and navigates both ways", async () => {
		const reason = "Claude ran out of quota (5-hour limit reached)";
		const c1 = conversation({
			id: "c1",
			agent: "claude",
			task: null,
			lastTask: "fix-bug",
			status: "stopped",
			archived: true,
			handedOffTo: "c2",
			handedOffReason: reason,
			messages: [message("user", "Original prompt")],
		});
		const c2 = conversation({
			id: "c2",
			agent: "codex",
			task: "fix-bug",
			status: "idle",
			handedOffFrom: {
				id: "c1",
				reason,
				agent: "claude",
			},
			messages: [
				{
					...message(
						"user",
						quotaHandOffReference(
							"fix-bug",
							"/repo/.git/splates/conversations/c1/transcript.md",
							"Claude",
						),
					),
					told: SERVER_TOLD,
				},
				message("agent", "Finished the fix"),
			],
		});

		const view = await testing.openConversations([c2, c1], "c2", {}, AGENTS);
		await waitFor(() =>
			expect(view.getByText("Finished the fix")).toBeTruthy(),
		);

		// Open the archived origin via the branch-in Open button and confirm it stays open.
		const branchIn = view.getByRole("status", { name: "automatic handoff" });
		expect(within(branchIn).getByText(reason)).toBeTruthy();
		await act(async () => {
			fireEvent.click(within(branchIn).getByRole("button", { name: /Open/ }));
		});

		await waitFor(() => expect(location.hash).toBe("#conversations/c1"));
		await waitFor(() =>
			expect(view.getByText("Handed off to Codex.")).toBeTruthy(),
		);

		// Origin shows the reused branch-out fork rail with the reason and Open action.
		const branchOut = view.getByRole("region", { name: "automatic handoff" });
		expect(within(branchOut).getByText("Auto handed off")).toBeTruthy();
		expect(branchOut.textContent).toContain(`Why: ${reason}`);

		// Clicking the branch-out card returns to the destination conversation.
		await act(async () => {
			fireEvent.click(
				within(branchOut).getByRole("button", { name: /fix-bug/ }),
			);
		});
		await waitFor(() => expect(location.hash).toBe("#conversations/c2"));
		await waitFor(() =>
			expect(view.getByText("Finished the fix")).toBeTruthy(),
		);
	});

	it("renders both branch-in and branch-out on a middle hop and navigates across the chain dialog", async () => {
		const r1 = "Claude ran out of quota (5-hour limit reached)";
		const r2 = "Codex ran out of quota (Usage limit reached)";
		const c1 = conversation({
			id: "c1",
			agent: "claude",
			task: null,
			lastTask: "fix-bug",
			status: "stopped",
			archived: true,
			handedOffTo: "c2",
			handedOffReason: r1,
			messages: [message("user", "Start work")],
		});
		const c2 = conversation({
			id: "c2",
			agent: "codex",
			task: null,
			lastTask: "fix-bug",
			status: "stopped",
			archived: true,
			handedOffFrom: { id: "c1", reason: r1, agent: "claude" },
			handedOffTo: "c3",
			handedOffReason: r2,
			messages: [message("agent", "Halfway done")],
		});
		const c3 = conversation({
			id: "c3",
			agent: "antigravity",
			task: "fix-bug",
			status: "running",
			handedOffFrom: { id: "c2", reason: r2, agent: "codex" },
			messages: [message("agent", "Wrapping up")],
		});

		const view = await testing.openConversations(
			[c3, c2, c1],
			"c3",
			{},
			AGENTS,
		);
		await waitFor(() => expect(view.getByText("Wrapping up")).toBeTruthy());

		// Open middle hop c2 from c3's branch-in card.
		const c3BranchIn = view.getByRole("status", { name: "automatic handoff" });
		await act(async () => {
			fireEvent.click(within(c3BranchIn).getByRole("button", { name: /Open/ }));
		});
		await waitFor(() => expect(location.hash).toBe("#conversations/c2"));
		await waitFor(() => expect(view.getByText("Halfway done")).toBeTruthy());

		const branchIn = view.getByRole("status", { name: "automatic handoff" });
		const branchOut = view.getByRole("region", { name: "automatic handoff" });
		expect(within(branchIn).getByText(r1)).toBeTruthy();
		expect(branchOut.textContent).toContain(`Why: ${r2}`);

		// Open the shared Connected conversations dialog via Chain (3).
		await act(async () => {
			fireEvent.click(
				within(branchOut).getByRole("button", {
					name: "Chain (3): connected conversations",
				}),
			);
		});
		const dialog = await view.findByRole("dialog");
		expect(within(dialog).getByText("Connected conversations")).toBeTruthy();
		expect(
			within(dialog).getByText("3 conversations · click one to open it"),
		).toBeTruthy();
		expect(within(dialog).getByText("you")).toBeTruthy();

		// Jump to the final hop from the chain dialog.
		await act(async () => {
			fireEvent.click(
				within(dialog).getByRole("button", { name: /Antigravity/ }),
			);
		});
		await waitFor(() => expect(location.hash).toBe("#conversations/c3"));
		await waitFor(() => expect(view.getByText("Wrapping up")).toBeTruthy());
	});

	it("falls back to forked breadcrumbs for older quota handoffs without stored provenance", async () => {
		const c1 = conversation({
			id: "c1",
			agent: "claude",
			task: null,
			lastTask: "legacy-fix",
			status: "stopped",
			archived: true,
			handedOffTo: "c2",
			messages: [message("user", "Legacy prompt")],
		});
		const c2 = conversation({
			id: "c2",
			agent: "codex",
			task: "legacy-fix",
			status: "idle",
			messages: [
				{
					...message(
						"user",
						quotaHandOffReference(
							"legacy-fix",
							"/repo/.git/splates/conversations/c1/transcript.md",
							"Claude",
						),
					),
					told: SERVER_TOLD,
				},
				message("agent", "Legacy continuation"),
			],
		});

		const view = await testing.openConversations([c2, c1], "c2", {}, AGENTS);
		await waitFor(() =>
			expect(view.getByText("Legacy continuation")).toBeTruthy(),
		);
		const branchIn = view.getByRole("status", { name: "automatic handoff" });
		expect(within(branchIn).getByText("Claude ran out of quota")).toBeTruthy();
	});
});
