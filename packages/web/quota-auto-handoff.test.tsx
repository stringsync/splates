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
} from "./testing";

const AGENTS = [
	{ id: "claude", name: "Claude", settings: [], limits: [] },
	{ id: "codex", name: "Codex", settings: [], limits: [] },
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

	it("automatically switches the open view when the active conversation hands off", async () => {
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
			handedOffTo: "c2",
		});

		await waitFor(() => expect(location.hash).toBe("#conversations/c2"));
		await waitFor(() =>
			expect(view.getByText("(Claude out of quota)")).toBeTruthy(),
		);
	});

	it("stays on an already-archived handed-off conversation and links to its continuation", async () => {
		const c1 = conversation({
			id: "c1",
			agent: "claude",
			task: null,
			lastTask: "fix-bug",
			status: "stopped",
			archived: true,
			handedOffTo: "c2",
			messages: [message("user", "Original prompt")],
		});
		const c2 = conversation({
			id: "c2",
			agent: "codex",
			task: "fix-bug",
			status: "idle",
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

		// Open the archived origin via the handoff chip and confirm it stays open.
		const originLink = view.getByRole("link", { name: "fix-bug" });
		await act(async () => {
			location.hash = originLink.getAttribute("href") ?? "";
			window.dispatchEvent(new HashChangeEvent("hashchange"));
		});

		await waitFor(() =>
			expect(
				view.getByText(
					"This conversation was handed off after running out of quota.",
				),
			).toBeTruthy(),
		);
		expect(location.hash).toBe("#conversations/c1");

		await act(async () => {
			fireEvent.click(view.getByRole("button", { name: "Open continuation" }));
		});
		await waitFor(() => expect(location.hash).toBe("#conversations/c2"));
		await waitFor(() =>
			expect(view.getByText("Finished the fix")).toBeTruthy(),
		);
	});
});
