import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	setSystemTime,
} from "bun:test";
import {
	act,
	cleanup,
	conversation,
	fireEvent,
	message,
	Testing,
	tool,
	waitFor,
	within,
} from "./testing";

describe("Thread status bars (stall, budget pause, slow pause)", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		setSystemTime();
		cleanup();
		testing.dispose();
	});

	it("shows the possibly stuck bar with tool and duration, dismisses it on activity, and stops the turn on click", async () => {
		const minutesAgo = (mins: number) =>
			new Date(Date.now() - mins * 60_000).toISOString();

		const view = await testing.openConversations([
			conversation({
				id: "c1",
				title: "Fix upload retry",
				status: "running",
				messages: [
					message("user", "Run the tests"),
					{
						...message(
							"agent",
							tool({
								title: "Running test suite",
								command: "bun test",
								status: "in_progress",
							}),
						),
						at: minutesAgo(16),
						until: minutesAgo(16),
					},
				],
			}),
		]);

		const thread = view.getByRole("region", { name: "Fix upload retry" });
		const bar = await within(thread).findByRole("complementary", {
			name: "Possibly stuck",
		});
		expect(bar.textContent).toContain("Possibly stuck");
		expect(bar.textContent).toContain("Running test suite");
		expect(bar.textContent).toContain("quiet 16m");

		// New agent activity dismisses the stuck bar immediately.
		await testing.say(
			conversation({
				id: "c1",
				title: "Fix upload retry",
				status: "running",
				messages: [
					message("user", "Run the tests"),
					{
						...message(
							"agent",
							tool({
								title: "Running test suite",
								command: "bun test",
								status: "in_progress",
							}),
						),
						at: minutesAgo(16),
						until: new Date().toISOString(),
					},
				],
			}),
		);
		await waitFor(() =>
			expect(
				within(thread).queryByRole("complementary", { name: "Possibly stuck" }),
			).toBeNull(),
		);

		// Going quiet again brings the bar back, and Stop turn cancels the conversation.
		await testing.say(
			conversation({
				id: "c1",
				title: "Fix upload retry",
				status: "running",
				messages: [
					message("user", "Run the tests"),
					{
						...message("agent", "Still thinking..."),
						at: minutesAgo(5.5),
						until: minutesAgo(5.5),
					},
				],
			}),
		);
		const stuckAgain = await within(thread).findByRole("complementary", {
			name: "Possibly stuck",
		});
		expect(stuckAgain.textContent).toContain("quiet 5m");

		await act(async () => {
			fireEvent.click(
				within(stuckAgain).getByRole("button", { name: "Stop turn" }),
			);
		});
		expect(testing.posted("/api/conversations/c1/cancel")).toEqual([
			{ method: "POST", body: {} },
		]);
	});

	it("stacks passive BackgroundWaitBar above actionable PossiblyStuckBar", async () => {
		const minutesAgo = (mins: number) =>
			new Date(Date.now() - mins * 60_000).toISOString();

		const view = await testing.openConversations([
			conversation({
				id: "c1",
				title: "Fix upload retry",
				status: "running",
				wakes: true,
				background: [
					{
						id: "bg1",
						name: "bin/mono test",
						command: "bin/mono test",
						subagent: null,
						state: "running",
						output: null,
					},
				],
				messages: [
					message("user", "Run the tests"),
					{
						...message(
							"agent",
							tool({
								title: "Running test suite",
								command: "bun test",
								status: "in_progress",
							}),
						),
						at: minutesAgo(16),
						until: minutesAgo(16),
					},
				],
			}),
		]);

		const thread = view.getByRole("region", { name: "Fix upload retry" });
		const waitBar = await within(thread).findByRole("complementary", {
			name: "Waiting on background commands",
		});
		const stuckBar = await within(thread).findByRole("complementary", {
			name: "Possibly stuck",
		});
		// BackgroundWaitBar precedes PossiblyStuckBar so the actionable bar sits closest to the composer.
		expect(
			waitBar.compareDocumentPosition(stuckBar) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it("shows the worker budget pause bar when stopped and shares Resume pending state with the Widgets drawer", async () => {
		const view = await testing.openConversations([
			conversation({
				id: "c1",
				title: "Fix login",
				status: "stopped",
				checkpoint: "done",
				budgetStop: "daily limit $5.00 reached",
				messages: [
					message("user", "[SPLATES CHECKPOINT]"),
					message("agent", "Checkpointed."),
				],
			}),
		]);

		const thread = view.getByRole("region", { name: "Fix login" });
		const bar = await within(thread).findByRole("complementary", {
			name: "Worker budget pause",
		});
		expect(bar.textContent).toContain("Paused by worker budget");
		expect(bar.textContent).toContain("daily limit $5.00 reached");

		await act(async () => {
			fireEvent.click(within(bar).getByRole("button", { name: "Resume" }));
		});
		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
			{ method: "POST", body: { text: "[SPLATES RESUME]" } },
		]);

		// Hidden while running or archived.
		await testing.say(
			conversation({
				id: "c1",
				title: "Fix login",
				status: "running",
				budgetStop: "daily limit $5.00 reached",
				messages: [message("user", "[SPLATES RESUME]")],
			}),
		);
		await waitFor(() =>
			expect(
				within(thread).queryByRole("complementary", {
					name: "Worker budget pause",
				}),
			).toBeNull(),
		);

		await testing.say(
			conversation({
				id: "c1",
				title: "Fix login",
				status: "stopped",
				archived: true,
				budgetStop: "daily limit $5.00 reached",
				messages: [message("user", "[SPLATES CHECKPOINT]")],
			}),
		);
		expect(
			within(thread).queryByRole("complementary", {
				name: "Worker budget pause",
			}),
		).toBeNull();
	});

	it("shows the read-only slow pause bar only after 3 minutes of waiting on a checkpoint", async () => {
		const view = await testing.openConversations([
			conversation({
				id: "c1",
				title: "Fix login",
				status: "running",
				checkpoint: "asked",
				pausing: true,
			}),
		]);

		const thread = view.getByRole("region", { name: "Fix login" });
		expect(
			within(thread).queryByRole("complementary", { name: "Slow pause" }),
		).toBeNull();

		const real = Date.now();
		setSystemTime(new Date(real + 4 * 60_000 + 5_000));
		const bar = await within(thread).findByRole("complementary", {
			name: "Slow pause",
		});
		expect(bar.textContent).toContain("Pausing…");
		expect(bar.textContent).toContain("agent has not checkpointed yet (4m)");
		expect(within(bar).queryByRole("button")).toBeNull();

		await testing.say(
			conversation({
				id: "c1",
				title: "Fix login",
				status: "stopped",
				checkpoint: "done",
				pausing: false,
			}),
		);
		await waitFor(() =>
			expect(
				within(thread).queryByRole("complementary", { name: "Slow pause" }),
			).toBeNull(),
		);
	});
});
