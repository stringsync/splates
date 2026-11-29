import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	cleanup,
	conversation,
	fireEvent,
	message,
	resize,
	Testing,
	tool,
} from "./testing";

const PLAN = "## 📝 Plan: Retry uploads\n\n**Goal:** Retry once.";

describe("App's plan an agent carried on past", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	// Carried on: the agent works on after the plan, in the same turn.
	const went = message("agent", PLAN, tool(), "Building it now.");
	const posted = (agent = went) =>
		conversation({
			title: "Uploads",
			messages: [message("user", "retry uploads"), agent],
		});

	it("folds the plan into a plain went-ahead line", async () => {
		const view = await testing.openConversations([posted()]);
		expect(await view.findByText("Went ahead on plan")).toBeTruthy();
		expect(view.queryByText("Awaiting approval")).toBeNull();
		expect(view.queryByText("Retry once.")).toBeNull();
	});

	it("opens the plan for changes from its line", async () => {
		const view = await testing.openConversations([posted()]);
		fireEvent.click(await view.findByRole("button", { name: "Show" }));
		expect(await view.findByText("Retry once.")).toBeTruthy();
		expect(view.getByRole("button", { name: "Hide" })).toBeTruthy();
	});

	it("leaves a plan the turn ended on waiting for the person", async () => {
		const view = await testing.openConversations([
			posted(message("agent", PLAN)),
		]);
		expect(await view.findByText("Retry once.")).toBeTruthy();
		expect(view.queryByText("Went ahead on plan")).toBeNull();
	});

	it("stays a line in a phone's thread, waiting on nobody", async () => {
		resize(390, 844);
		try {
			const view = await testing.openConversations([posted()]);
			expect(await view.findByText("Went ahead on plan")).toBeTruthy();
			expect(
				view.queryByRole("complementary", { name: "Waiting on you" }),
			).toBeNull();
		} finally {
			resize(1024, 768);
		}
	});
});
