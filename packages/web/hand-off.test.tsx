import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	AGENTS,
	act,
	cleanup,
	conversation,
	fireEvent,
	Testing,
	textIn,
	waitFor,
	within,
} from "./testing";

describe("Hand to a new agent in thread actions", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	it("archives the conversation and opens New conversation with the handoff prompt in one click", async () => {
		const c1 = conversation({
			id: "c1",
			agent: "claude",
			task: null,
			title: "Check handoff",
		});
		const prompt =
			"This conversation continues one handed off from another agent. What was said and done last is in /tmp/transcript.md: read its end before going on.";
		const view = await testing.openConversations([c1], "c1", {}, AGENTS);

		testing.reply = {
			state: { ...c1, status: "stopped", archived: true },
			prompt,
		};

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Widgets" })),
		);
		const actions = view.getByRole("navigation", { name: "actions" });
		await act(async () =>
			fireEvent.click(
				within(actions).getByRole("button", { name: "Hand to a new agent" }),
			),
		);

		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/hand-off")).toHaveLength(1),
		);
		await waitFor(() =>
			expect(
				view.getByRole("region", { name: "new conversation" }),
			).toBeTruthy(),
		);
		expect(testing.posted("/api/conversations")).toHaveLength(0);
		expect(location.hash).toBe("#conversations/new");
		expect(textIn(view.getByRole("textbox", { name: "Message input" }))).toBe(
			prompt,
		);
	});
});
