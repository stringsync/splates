import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	cleanup,
	conversation,
	message,
	resize,
	Testing,
	tool,
} from "./testing";

const PLAN = "## 📝 Plan: Retry uploads\n\n**Goal:** Retry once.";

describe("App's unapproved plan stays awaiting approval", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	// Even if an agent emits tool calls or text after the plan, it never
	// folds into a went-ahead line and keeps awaiting approval.
	const carried = message("agent", PLAN, tool(), "Building it now.");
	const posted = (agent = carried) =>
		conversation({
			title: "Uploads",
			messages: [message("user", "retry uploads"), agent],
		});

	it("keeps the plan open and awaiting approval instead of folding it", async () => {
		const view = await testing.openConversations([posted()]);
		expect(await view.findByText("Retry once.")).toBeTruthy();
		expect(view.getByText("Awaiting approval")).toBeTruthy();
		expect(view.queryByText("Went ahead on plan")).toBeNull();
	});

	it("keeps a plan the turn ended on waiting for the person", async () => {
		const view = await testing.openConversations([
			posted(message("agent", PLAN)),
		]);
		expect(await view.findByText("Retry once.")).toBeTruthy();
		expect(view.getByText("Awaiting approval")).toBeTruthy();
		expect(view.queryByText("Went ahead on plan")).toBeNull();
	});

	it("keeps waiting on the user on a phone too", async () => {
		resize(390, 844);
		try {
			const view = await testing.openConversations([posted()]);
			expect(
				await view.findByRole("complementary", { name: "Waiting on you" }),
			).toBeTruthy();
			expect(view.queryByText("Went ahead on plan")).toBeNull();
		} finally {
			resize(1024, 768);
		}
	});
});
