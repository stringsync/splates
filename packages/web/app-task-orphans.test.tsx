import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	AGENTS,
	act,
	cleanup,
	conversation,
	details,
	fireEvent,
	openQueueRow,
	queueRow,
	Testing,
	textIn,
	waitFor,
	within,
} from "./testing";

describe("App's orphaned tasks", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	const failed = conversation({
		id: "c1",
		task: "beta",
		status: "failed",
		error: "exited 1",
	});

	const openTask = async () => {
		const view = await testing.openTasks({
			tasks: [details({ task: "beta" })],
		});
		await openQueueRow(view, "beta");
		const dialog = await waitFor(() => view.getByRole("dialog"));
		return {
			view,
			bar: within(within(dialog).getByRole("toolbar", { name: "actions" })),
		};
	};

	it("dots the Queue tab and marks the row of a task whose agent failed, and only then", async () => {
		testing.talk = { agents: AGENTS, conversations: [failed] };
		let view = await testing.openTasks({ tasks: [details({ task: "beta" })] });

		const row = queueRow(view, "beta");
		expect(within(row).getByRole("status", { name: "orphaned" })).toBeTruthy();

		cleanup();
		testing.dispose();
		testing = new Testing();
		testing.talk = {
			agents: AGENTS,
			conversations: [{ ...failed, status: "stopped", error: null }],
		};
		view = await testing.openTasks({ tasks: [details({ task: "beta" })] });
		expect(
			within(queueRow(view, "beta")).queryByRole("status", {
				name: "orphaned",
			}),
		).toBeNull();
	});

	it("restarts a failed agent on its task from the task's dialog", async () => {
		testing.talk = { agents: AGENTS, conversations: [failed] };
		const { bar } = await openTask();

		await act(async () =>
			fireEvent.click(bar.getByRole("button", { name: "Restart" })),
		);

		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/restart")).toHaveLength(1),
		);
	});

	it("hands a failed agent's task to the New conversation screen with the handoff prompt prefilled", async () => {
		testing.talk = { agents: AGENTS, conversations: [failed] };
		const { view, bar } = await openTask();
		const prompt = "[SPLATES TASK beta]\n\nThe agent before you…";
		testing.reply = {
			state: { ...failed, task: null, status: "stopped", archived: true },
			prompt,
		};

		await act(async () =>
			fireEvent.click(bar.getByRole("button", { name: /Hand to a new agent/ })),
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
		const box = view.getByRole("textbox", { name: "Message input" });
		expect(
			box.querySelector<HTMLElement>('[title="[SPLATES TASK beta]"]'),
		).toBeTruthy();
		expect(textIn(box)).toContain("The agent before you…");
		expect(location.hash).toContain("#conversations/new/");
		expect(location.hash).toContain("/beta");
	});
});
