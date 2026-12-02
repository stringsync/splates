import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	act,
	cleanup,
	conversation,
	details,
	fireEvent,
	message,
	pressArchive,
	resize,
	Testing,
	todo,
	waitFor,
	within,
} from "./testing";

describe("Put back confirmation sheet and unblocked deferred cards", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		resize(1024, 768);
		cleanup();
		testing.dispose();
	});

	const activeTaskConversation = () =>
		conversation({
			id: "c-active",
			task: "fix-upload-retry",
			title: "Fix upload retry",
			status: "running",
			messages: [message("agent", "Working on retry backoff.")],
		});

	const activeTaskDetails = () =>
		details({
			task: "fix-upload-retry",
			number: 5412,
			takenBy: "c-active",
			ahead: 2,
			unmerged: true,
			added: 42,
			removed: 8,
		});

	const snapshotWithQueued = () => ({
		tasks: [activeTaskDetails()],
		todos: [
			todo({ id: 5401, subject: "Auth fix", stage: "queued", position: 1 }),
			todo({
				id: 5402,
				subject: "Retry metrics",
				stage: "queued",
				position: 2,
			}),
			todo({
				id: 5412,
				subject: "Fix upload retry",
				slug: "fix-upload-retry",
				takenBy: "fix-upload-retry",
				stage: "running",
				position: 3,
			}),
		],
		lanes: [],
	});

	it("opens the Put back confirmation sheet from Widgets and puts the task back in the queue", async () => {
		resize(1280, 800);
		const view = await testing.openConversations(
			[activeTaskConversation()],
			undefined,
			snapshotWithQueued(),
		);
		await waitFor(() => view.getByRole("button", { name: "Widgets" }));
		fireEvent.click(view.getByRole("button", { name: "Widgets" }));

		const widgets = view.getByRole("region", { name: "widgets" });
		fireEvent.click(within(widgets).getByRole("button", { name: "Put back…" }));

		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "Put fix-upload-retry back?" }),
		);
		expect(dialog.textContent).toContain(
			"Stops the running agent, discards 2 unmerged commits, keeps the task's current plan and notes, and archives this chat.",
		);
		expect(dialog.textContent).toContain(
			"Deprioritize behind 2 other queued tasks",
		);
		const queueTile = within(dialog).getByRole("radio", {
			name: /Back to queue/,
		});
		const boardTile = within(dialog).getByRole("radio", {
			name: /Back to board/,
		});
		expect(queueTile.getAttribute("aria-checked")).toBe("true");
		expect(boardTile.getAttribute("aria-checked")).toBe("false");

		await act(async () =>
			fireEvent.click(
				within(dialog).getByRole("button", { name: "Put back in queue" }),
			),
		);

		await waitFor(() =>
			expect(testing.posted("/api/tasks/fix-upload-retry/defer")).toEqual([
				{
					method: "POST",
					body: {
						destination: "queue",
						conversation: "c-active",
						archive: true,
					},
				},
			]),
		);
	});

	it("switches destination to Back to board on phone width and submits destination: board", async () => {
		resize(390, 844);
		const view = await testing.openConversations(
			[activeTaskConversation()],
			undefined,
			snapshotWithQueued(),
		);
		await waitFor(() => view.getByRole("button", { name: "Widgets" }));
		fireEvent.click(view.getByRole("button", { name: "Widgets" }));

		const widgets = view.getByRole("region", { name: "widgets" });
		fireEvent.click(within(widgets).getByRole("button", { name: "Put back…" }));

		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "Put fix-upload-retry back?" }),
		);
		fireEvent.click(
			within(dialog).getByRole("radio", { name: /Back to board/ }),
		);
		const confirmButton = within(dialog).getByRole("button", {
			name: "Put back on board",
		});
		await act(async () => fireEvent.click(confirmButton));

		await waitFor(() =>
			expect(testing.posted("/api/tasks/fix-upload-retry/defer")).toEqual([
				{
					method: "POST",
					body: {
						destination: "board",
						conversation: "c-active",
						archive: true,
					},
				},
			]),
		);
	});

	it("hands off from the Archive dialog via Put back instead without removing the task", async () => {
		resize(1280, 800);
		const view = await testing.openConversations(
			[activeTaskConversation()],
			undefined,
			snapshotWithQueued(),
		);
		await waitFor(() => view.getByRole("button", { name: "Widgets" }));
		await pressArchive();

		const archiveDialog = await waitFor(() =>
			view.getByRole("dialog", { name: "Archive fix-upload-retry?" }),
		);
		fireEvent.click(
			within(archiveDialog).getByRole("button", { name: "Put back instead" }),
		);

		const putBackDialog = await waitFor(() =>
			view.getByRole("dialog", { name: "Put fix-upload-retry back?" }),
		);
		expect(putBackDialog).toBeTruthy();
		expect(testing.posted("/api/tasks/fix-upload-retry")).toEqual([]);
	});

	it("renders Back in queue card for an unblocked queued deferral", async () => {
		const queuedDeferral = conversation({
			title: "Deferred to queue",
			messages: [
				message(
					"agent",
					"## ⏸ Deferred fix-upload-retry: back in queue\n\nDeprioritized so the auth fix lands first; notes saved on the task.",
				),
			],
		});
		const view = await testing.openConversations([queuedDeferral], undefined, {
			todos: [
				todo({ id: 5401, subject: "Auth fix", stage: "queued", position: 1 }),
				todo({
					id: 5402,
					subject: "Retry metrics",
					stage: "queued",
					position: 2,
				}),
				todo({
					id: 5412,
					subject: "Fix upload retry",
					slug: "fix-upload-retry",
					stage: "queued",
					position: 3,
					deferred: {
						why: "Deprioritized so the auth fix lands first; notes saved on the task.",
						at: "2026-10-27T10:00:00.000Z",
						task: "fix-upload-retry",
						tasks: [],
						destination: "queue",
					},
				}),
			],
			lanes: [],
		});

		const card = await waitFor(() =>
			view.getByRole("region", { name: "deferred fix-upload-retry" }),
		);
		expect(card.textContent).toContain("Back in queue");
		expect(card.textContent).toContain("#5412");
		expect(card.textContent).toContain(
			"Deprioritized so the auth fix lands first; notes saved on the task.",
		);
		expect(card.textContent).toContain("Queued behind 2 tasks");
		expect(
			within(card).getByRole("button", { name: "Open task" }),
		).toBeTruthy();
	});

	it("renders Back on board card with Queue primary CTA for an unblocked board deferral", async () => {
		const boardDeferral = conversation({
			title: "Deferred to board",
			messages: [
				message(
					"agent",
					"## ⏸ Deferred fix-upload-retry: back on board\n\nUnqueued on the board. Saved current plan and findings for later.",
				),
			],
		});
		const view = await testing.openConversations([boardDeferral], undefined, {
			todos: [
				todo({
					id: 5412,
					subject: "Fix upload retry",
					slug: "fix-upload-retry",
					stage: "available",
					position: 1,
					deferred: {
						why: "Unqueued on the board. Saved current plan and findings for later.",
						at: "2026-10-27T10:00:00.000Z",
						task: "fix-upload-retry",
						tasks: [],
						destination: "board",
					},
				}),
			],
			lanes: [],
		});

		const card = await waitFor(() =>
			view.getByRole("region", { name: "deferred fix-upload-retry" }),
		);
		expect(card.textContent).toContain("Back on board");
		expect(card.textContent).toContain("#5412");
		expect(card.textContent).toContain(
			"Unqueued on the board. Saved current plan and findings for later.",
		);
		expect(card.textContent).toContain("Waits for you to queue");

		fireEvent.click(within(card).getByRole("button", { name: "Queue" }));
		await waitFor(() =>
			expect(testing.posted("/api/todos/5412/queued")).toEqual([
				{ method: "PUT", body: { queued: true } },
			]),
		);
	});
});
