import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Duration } from "core/time";
import { PENDING_DELAY_MS } from "./pending";
import { setHeldAfterMs } from "./sending";
import {
	act,
	cleanup,
	conversation,
	fireEvent,
	message,
	Testing,
	typeIn,
	waitFor,
	within,
} from "./testing";

describe("App's messages still sending", () => {
	let testing: Testing;
	let view: Awaited<ReturnType<Testing["openConversations"]>>;

	beforeEach(async () => {
		setHeldAfterMs(0);
		testing = new Testing();
		view = await testing.openConversations([
			conversation({
				title: "Login",
				status: "running",
				taking: "queue",
				messages: [message("user", "go")],
			}),
		]);
		// Unanswered, so what is said stays on its way.
		testing.holdWrites();
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "and the logout");
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
		setHeldAfterMs(5000);
	});

	it("says a message is sending after a moment, and when it times out once unanswered for a few seconds", async () => {
		const thread = view.getByRole("region", { name: "Login" });
		// Not at once, so a quick answer shows nothing.
		expect(within(thread).queryByText(/Sending…/)).toBeNull();
		await act(async () => {
			for (
				let index = testing.timer.timeouts.findIndex(
					(each) => !each.disposed && each.delay.ms === PENDING_DELAY_MS,
				);
				index >= 0;
				index = testing.timer.timeouts.findIndex(
					(each) => !each.disposed && each.delay.ms === PENDING_DELAY_MS,
				)
			) {
				testing.timer.fireTimeout(index);
			}
		});
		expect(within(thread).getByText("Sending…")).toBeTruthy();

		await act(async () => {
			testing.wall.advance(Duration.secs(4));
			testing.timer.fireTimeout(
				testing.timer.timeouts.findIndex(
					(each) => !each.disposed && each.delay.ms === Duration.secs(3).ms,
				),
			);
		});

		expect(within(thread).getByText("Sending… times out in 26s")).toBeTruthy();
	});

	it("counts down each second and offers Retry and Edit when the deadline passes", async () => {
		const thread = view.getByRole("region", { name: "Login" });
		await act(async () => {
			testing.wall.advance(Duration.secs(3));
			testing.timer.fireTimeout(
				testing.timer.timeouts.findIndex(
					(each) => !each.disposed && each.delay.ms === Duration.secs(3).ms,
				),
			);
		});
		expect(within(thread).getByText("Sending… times out in 27s")).toBeTruthy();
		await act(async () => {
			testing.wall.advance(Duration.secs(1));
			testing.timer.fireTimeout(
				testing.timer.timeouts.findIndex(
					(each) => !each.disposed && each.delay.ms === Duration.secs(1).ms,
				),
			);
		});
		expect(within(thread).getByText("Sending… times out in 26s")).toBeTruthy();
		await act(async () => {
			testing.wall.advance(Duration.secs(26));
			testing.timer.fireTimeouts();
		});
		expect(view.queryByText(/Sending…/)).toBeNull();
		expect(view.getByText("Couldn't send")).toBeTruthy();
		expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
		expect(view.getByRole("button", { name: "Edit" })).toBeTruthy();
		const unsentRow = thread.querySelector(
			'[data-slot="aui_user-message-unsent"]',
		) as HTMLElement;
		await act(async () =>
			fireEvent.click(
				within(unsentRow).getByRole("button", { name: "Details" }),
			),
		);
		expect(within(unsentRow).getByText("Sending timed out")).toBeTruthy();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Retry" })),
		);
		expect(view.queryByText("Couldn't send")).toBeNull();
		await act(async () => {
			testing.wall.advance(Duration.secs(3));
			testing.timer.fireTimeout(
				testing.timer.timeouts.findIndex(
					(each) => !each.disposed && each.delay.ms === Duration.secs(3).ms,
				),
			);
		});
		expect(view.getByText("Sending… times out in 27s")).toBeTruthy();
	});

	it("shows the server's copy at once when the prompt's answer holds the message's id", async () => {
		await act(async () => {
			testing.wall.advance(Duration.secs(4));
			testing.timer.fireTimeout(
				testing.timer.timeouts.findIndex(
					(each) => !each.disposed && each.delay.ms === Duration.secs(3).ms,
				),
			);
		});
		testing.reply = conversation({
			title: "Login",
			status: "running",
			taking: "queue",
			messages: [
				message("user", "go"),
				{
					...message("user", "and the logout"),
					queued: true,
					id: testing.sentId("c1", "and the logout"),
				},
			],
		});

		await act(async () => testing.release());

		const thread = view.getByRole("region", { name: "Login" });
		// The server's copy replaces the page's, held for the agent now.
		await waitFor(() =>
			expect(within(thread).queryByText(/times out in/)).toBeNull(),
		);
		expect(await within(thread).findAllByText("and the logout")).toHaveLength(
			1,
		);
		await act(async () => {
			testing.wall.advance(Duration.secs(30));
			testing.timer.fireTimeouts();
		});
		expect(view.queryByText("Couldn't send")).toBeNull();
	});

	it("drops a timed-out message's unsent copy once the live stream shows the server has it", async () => {
		await act(async () => {
			testing.wall.advance(Duration.secs(30));
			testing.timer.fireTimeouts();
		});
		expect(view.getByText("Couldn't send")).toBeTruthy();

		// The server kept it, for the agent once it is back up.
		await testing.say(
			conversation({
				title: "Login",
				status: "running",
				taking: "queue",
				messages: [
					message("user", "go"),
					{
						...message("user", "and the logout"),
						queued: true,
						id: testing.sentId("c1", "and the logout"),
					},
				],
			}),
		);

		const thread = view.getByRole("region", { name: "Login" });
		await waitFor(() => expect(view.queryByText("Couldn't send")).toBeNull());
		expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
		expect(within(thread).getAllByText("and the logout")).toHaveLength(1);
	});

	it("gives up on a message the live stream reconnects without, with Retry", async () => {
		// Opened once as the page loaded, then again after a drop.
		await act(async () => testing.talkStream?.onopen?.());
		await act(async () => testing.talkStream?.onopen?.());

		const thread = view.getByRole("region", { name: "Login" });
		await waitFor(() =>
			expect(within(thread).getByText("Couldn't send")).toBeTruthy(),
		);
		expect(within(thread).getByRole("button", { name: "Retry" })).toBeTruthy();
	});
});
