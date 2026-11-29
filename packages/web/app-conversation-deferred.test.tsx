import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	act,
	cleanup,
	conversation,
	fireEvent,
	message,
	snapshot,
	Testing,
	todo,
	waitFor,
	within,
} from "./testing";

describe("App's unified blocker waiting UI", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	const deferring = conversation({
		title: "Deferring",
		messages: [
			message(
				"agent",
				"## ⏸ Deferred upload-retry: waiting on #812 and your call\n\nIt set out to retry a 413.",
			),
		],
	});

	const old = conversation({
		title: "Deferring",
		messages: [
			message(
				"agent",
				"## ⏸ Deferred upload-retry: waiting on the new client\n\nIt set out to retry a 413.",
			),
		],
	});

	const openDeferral = async (
		opened: ReturnType<typeof conversation>,
		served: typeof board,
	) => {
		const view = await testing.openConversations([opened], undefined, served);
		const line = await waitFor(() =>
			view.getByRole("region", { name: "deferred upload-retry" }),
		);
		return { view, line };
	};

	const board = {
		todos: [
			todo({
				id: 812,
				subject: "Rewrite the upload client",
				stage: "available",
			}),
			todo({
				id: 20,
				subject: "Retry on 413",
				blockedBy: [812],
				deferred: {
					why: "The fix needs the new client.",
					at: "2026-10-27T10:00:00.000Z",
					task: "upload-retry",
					tasks: [{ id: 812, subject: "Rewrite the upload client" }],
					questions: [{ text: "Keep the retry for old clients?" }],
					outside: [{ what: "an upstream release" }],
				},
			}),
		],
		lanes: [],
	};

	it("shows a light start line without the current task and an expandable waiting bar above the composer", async () => {
		const { view, line } = await openDeferral(deferring, board);
		expect(line.textContent).toContain("Blocked on");
		expect(line.textContent).toContain("#812 Rewrite the upload client");
		expect(line.textContent).not.toContain("upload-retry");
		expect(line.textContent).not.toContain("The fix needs the new client.");

		const bar = view.getByRole("complementary", {
			name: "Waiting on blockers",
		});
		expect(bar.textContent).toContain("Waiting for");
		expect(bar.textContent).toContain("#812");
		expect(bar.textContent).toContain("needs queuing");

		fireEvent.click(within(bar).getByRole("button", { name: /Show details/ }));
		expect(bar.textContent).toContain("The fix needs the new client.");
		expect(bar.textContent).toContain("Rewrite the upload client");
		expect(bar.textContent).toContain("Keep the retry for old clients?");
		expect(bar.textContent).toContain("an upstream release");
		expect(bar.textContent).toContain(
			"can start once its blockers are queued and done",
		);
		expect(
			within(bar).getByRole("button", { name: "Queue 1 blocker" }),
		).toBeTruthy();
	});

	it("queues a blocker from the expanded waiting bar tray", async () => {
		const { view } = await openDeferral(deferring, board);
		const bar = view.getByRole("complementary", {
			name: "Waiting on blockers",
		});
		fireEvent.click(within(bar).getByRole("button", { name: /Show details/ }));
		fireEvent.click(
			within(bar).getByRole("button", { name: "Queue 1 blocker" }),
		);
		await waitFor(() =>
			expect(testing.posted("/api/todos/812/queued")).toEqual([
				{ method: "PUT", body: { queued: true } },
			]),
		);
	});

	it("uses info waiting styling once blockers are queued or running", async () => {
		const { view } = await openDeferral(deferring, {
			todos: board.todos.map((each) =>
				each.id === 812 ? { ...each, stage: "queued" as const } : each,
			),
			lanes: [],
		});
		const bar = view.getByRole("complementary", {
			name: "Waiting on blockers",
		});
		expect(bar.textContent).toContain("Waiting for");
		expect(bar.textContent).toContain("#812");
		expect(bar.textContent).toContain("queued");
		expect(bar.querySelector(".lucide-radio")).not.toBeNull();
		fireEvent.click(within(bar).getByRole("button", { name: /Show details/ }));
		expect(within(bar).getByRole("img", { name: "queued" })).toBeTruthy();
		expect(within(bar).queryByRole("button", { name: /^Queue \d/ })).toBeNull();
	});

	it("shows running status in the waiting bar and spinner in its tray for a blocker being worked on", async () => {
		const { view } = await openDeferral(deferring, {
			todos: board.todos.map((each) =>
				each.id === 812 ? { ...each, takenBy: "other-task" } : each,
			),
			lanes: [],
		});
		const bar = view.getByRole("complementary", {
			name: "Waiting on blockers",
		});
		expect(bar.textContent).toContain("running");
		fireEvent.click(within(bar).getByRole("button", { name: /Show details/ }));
		expect(
			within(bar).getByRole("img", { name: "being worked on" }),
		).toBeTruthy();
	});

	it("emits a settlement line with remaining count for each blocker and marks unblocked on the last", async () => {
		const twoBlockersBoard = {
			todos: [
				todo({
					id: 813,
					subject: "Add retry jitter",
					stage: "queued",
				}),
				todo({
					id: 20,
					subject: "Retry on 413",
					blockedBy: [813],
					blockersLanded: [
						{
							id: 812,
							subject: "Rewrite the upload client",
							at: "2026-10-27T11:00:00.000Z",
							commit: "abc1234",
						},
					],
					deferred: {
						why: "Needs both prerequisites.",
						at: "2026-10-27T10:00:00.000Z",
						task: "upload-retry",
						tasks: [
							{ id: 812, subject: "Rewrite the upload client" },
							{ id: 813, subject: "Add retry jitter" },
						],
						questions: [],
						outside: [],
					},
				}),
			],
			lanes: [],
		};

		const { view, line } = await openDeferral(deferring, twoBlockersBoard);
		const notes = within(line).getAllByRole("note", { name: "splates" });
		expect(notes).toHaveLength(2);
		expect(notes[0]?.textContent).toContain("Blocked on");
		expect(notes[0]?.textContent).not.toContain("upload-retry");
		expect(notes[1]?.textContent).toContain("#812 Rewrite the upload client");
		expect(notes[1]?.textContent).toContain("landed · 1 blocker left");
		expect(
			view.getByRole("complementary", { name: "Waiting on blockers" }),
		).toBeTruthy();

		// When the second (last) blocker settles, the waiting bar goes away and the end line says unblocked.
		cleanup();
		const allSettled = {
			todos: [
				todo({
					id: 20,
					subject: "Retry on 413",
					blockedBy: [],
					blockersLanded: [
						{
							id: 812,
							subject: "Rewrite the upload client",
							at: "2026-10-27T11:00:00.000Z",
							commit: "abc1234",
						},
						{
							id: 813,
							subject: "Add retry jitter",
							at: "2026-10-27T12:00:00.000Z",
							commit: "def5678",
						},
					],
					deferred: {
						why: "Needs both prerequisites.",
						at: "2026-10-27T10:00:00.000Z",
						task: "upload-retry",
						tasks: [
							{ id: 812, subject: "Rewrite the upload client" },
							{ id: 813, subject: "Add retry jitter" },
						],
						questions: [],
						outside: [],
					},
				}),
			],
			lanes: [],
		};
		const done = await openDeferral(deferring, allSettled);
		const doneNotes = within(done.line).getAllByRole("note", {
			name: "splates",
		});
		expect(doneNotes).toHaveLength(3);
		expect(doneNotes[1]?.textContent).toContain("landed · 1 blocker left");
		expect(doneNotes[2]?.textContent).toContain("#813 Add retry jitter");
		expect(doneNotes[2]?.textContent).toContain("landed · unblocked");
		expect(
			done.view.queryByRole("complementary", { name: "Waiting on blockers" }),
		).toBeNull();
	});

	it("marks the sidebar row with the warning triangle only while a blocker needs queuing", async () => {
		const { view } = await openDeferral(deferring, board);
		const mark = await waitFor(() =>
			view.getByRole("img", { name: "deferred" }),
		);
		expect(mark.innerHTML).toContain("text-warning");
		cleanup();
		const queuedAll = await openDeferral(deferring, {
			todos: board.todos.map((each) =>
				each.id === 812 ? { ...each, stage: "queued" as const } : each,
			),
			lanes: [],
		});
		const quiet = await waitFor(() =>
			queuedAll.view.getByRole("img", { name: "deferred" }),
		);
		expect(quiet.innerHTML).toContain("mark-ellipsis");
		const nav = queuedAll.view.getByRole("navigation", {
			name: "conversations",
		});
		expect(nav.textContent).toContain("Waiting for #812");
	});

	it("offers no archive bar for a blocked task, whose conversation the menu archives", async () => {
		const { view } = await openDeferral(deferring, board);
		expect(view.queryByRole("region", { name: "archive" })).toBeNull();
	});

	it("keeps the pinned waiting bar above the composer and Show/Hide toggle on the start line when the conversation talks on", async () => {
		const talking = conversation({
			title: "Deferring",
			messages: [
				...deferring.messages,
				message("user", "Why is it blocked?"),
				message("agent", "It needs the new client."),
			],
		});
		const { view, line } = await openDeferral(talking, board);
		const bar = view.getByRole("complementary", {
			name: "Waiting on blockers",
		});
		expect(bar.textContent).toContain("#812");

		fireEvent.click(within(line).getByRole("button", { name: "Show" }));
		expect(line.textContent).toContain("It set out to retry a 413.");
		fireEvent.click(within(line).getByRole("button", { name: "Hide" }));
		expect(line.textContent).not.toContain("It set out to retry a 413.");
	});

	it("lets the person link a blocker to an old deferral, which recorded none", async () => {
		const { view, line: card } = await openDeferral(old, {
			todos: [
				todo({
					id: 812,
					subject: "Rewrite the upload client",
					stage: "available",
				}),
				todo({ id: 20, subject: "Retry on 413", slug: "upload-retry" }),
			],
			lanes: [],
		});
		expect(card.textContent).toContain("It set out to retry a 413.");

		fireEvent.click(
			within(card).getByRole("button", { name: "Link a blocker" }),
		);
		fireEvent.click(
			await waitFor(() =>
				view.getByRole("button", { name: /Rewrite the upload client/ }),
			),
		);
		await waitFor(() =>
			expect(testing.posted("/api/todos/20/blocked-by")).toEqual([
				{ method: "PUT", body: { blockedBy: [812] } },
			]),
		);
		expect(
			within(card).queryByRole("button", { name: "Queue to run after #812" }),
		).toBeNull();
		testing.served = snapshot({
			todos: [
				todo({
					id: 812,
					subject: "Rewrite the upload client",
					stage: "available",
				}),
				todo({
					id: 20,
					subject: "Retry on 413",
					slug: "upload-retry",
					blockedBy: [812],
				}),
			],
			lanes: [],
		});
		await act(async () => testing.stream?.onmessage?.());
		await waitFor(() =>
			within(card).getByRole("button", { name: "Queue to run after #812" }),
		);
	});

	it("queues an old deferral from its card, once nothing is linked", async () => {
		const bareOld = conversation({
			title: "Deferring",
			messages: [
				message("agent", "## ⏸ Deferred upload-retry: waiting\n\nIt set out."),
			],
		});
		const { line: card } = await openDeferral(bareOld, {
			todos: [todo({ id: 20, subject: "Retry on 413", slug: "upload-retry" })],
			lanes: [],
		});
		expect(card.textContent).toContain("Link what it waits on");
		fireEvent.click(within(card).getByRole("button", { name: "Queue" }));
		await waitFor(() =>
			expect(testing.posted("/api/todos/20/queued")).toEqual([
				{ method: "PUT", body: { queued: true } },
			]),
		);
		expect(card.textContent).not.toContain("Queued");
	});

	it("hides an auto-archived blocked conversation from the active inbox and shows its card under Archived without an Archive button", async () => {
		const archivedBlocked = conversation({
			id: "c-archived-blocked",
			title: "Deferring",
			archived: true,
			messages: deferring.messages,
		});
		const active = conversation({
			id: "c-active",
			title: "Other work",
			messages: [message("agent", "Working on something else.")],
		});
		const view = await testing.openConversations(
			[archivedBlocked, active],
			null,
			{
				todos: board.todos.map((each) =>
					each.id === 812
						? { ...each, stage: "queued" as const }
						: { ...each, stage: "queued" as const },
				),
				lanes: [],
			},
		);

		await waitFor(() => view.getByText("Other work"));
		expect(view.queryByText("Deferring")).toBeNull();

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /Archived/ })),
		);
		fireEvent.click(await waitFor(() => view.getByText("Deferring")));

		const line = await waitFor(() =>
			view.getByRole("region", { name: "deferred upload-retry" }),
		);
		expect(line.textContent).toContain("Blocked on");
		const bar = view.getByRole("complementary", {
			name: "Waiting on blockers",
		});
		expect(bar.textContent).toContain("Waiting for");
		expect(bar.textContent).toContain("#812");
		expect(within(line).queryByRole("button", { name: "Archive" })).toBeNull();
		expect(view.queryByRole("region", { name: "archive" })).toBeNull();
	});

	it("marks an archived blocked conversation as resumed once a fresh conversation picks up the task", async () => {
		const archivedBlocked = conversation({
			id: "c-archived-blocked",
			title: "Deferring",
			archived: true,
			messages: deferring.messages,
		});
		const view = await testing.openConversations([archivedBlocked], null, {
			todos: [
				todo({
					id: 20,
					subject: "Retry on 413",
					takenBy: "retry-on-413",
					deferred: {
						why: "The fix needs the new client.",
						at: "2026-10-27T10:00:00.000Z",
						task: "upload-retry",
						tasks: [{ id: 812, subject: "Rewrite the upload client" }],
						questions: [],
						outside: [],
					},
				}),
			],
			lanes: [],
		});

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /Archived/ })),
		);
		fireEvent.click(await waitFor(() => view.getByText("Deferring")));

		const line = await waitFor(() =>
			view.getByRole("region", { name: "deferred upload-retry" }),
		);
		expect(line.textContent).toContain("Resumed in");
		expect(line.textContent).toContain("retry-on-413");
	});
});
