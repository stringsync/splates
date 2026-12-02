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
	newWith,
	openRow,
	resize,
	Testing,
	textIn,
	tool,
	typeIn,
	waitFor,
	within,
} from "./testing";

describe("App's sending messages", () => {
	let testing: Testing;

	beforeEach(() => {
		// Held above the composer at once, as most of these look for it there.
		setHeldAfterMs(0);
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
		setHeldAfterMs(5000);
	});

	it("sends each note once while acknowledgements are delayed, without carrying notes into a new conversation", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Login", status: "running", taking: "queue" }),
		]);
		testing.holdWrites();
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "first note");
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await typeIn(box, "second note");
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await newWith(view, "Claude");
		expect(textIn(view.getByRole("textbox", { name: "Message input" }))).toBe(
			"",
		);
		await openRow(view, "Login");
		expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(2);
		expect(view.getAllByText("first note")).toHaveLength(1);
		expect(view.getAllByText("second note")).toHaveLength(1);
	});

	it("settles the first message from its HTTP acknowledgement before the live stream catches up", async () => {
		const view = await testing.openConversations([], null);
		await newWith(view, "Claude");
		testing.reply = conversation({ id: "c9", status: "starting" });
		const fetch = globalThis.fetch;
		globalThis.fetch = (async (path: string, init?: RequestInit) => {
			const response = await fetch(path, init);
			const form = init?.body;
			if (
				path === "/api/conversations/c9/prompt" &&
				form instanceof FormData &&
				form.get("text") === "first note"
			) {
				return Response.json(
					conversation({
						id: "c9",
						status: "running",
						taking: "queue",
						messages: [
							{
								...message("user", "first note"),
								id: form.get("id")?.toString(),
							},
						],
					}),
				);
			}
			return response;
		}) as typeof globalThis.fetch;
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "first note");
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c9/prompt")).toHaveLength(1),
		);
		await act(async () => {
			testing.wall.advance(Duration.secs(4));
			testing.timer.fireTimeouts();
		});
		expect(view.queryByText("Sending…")).toBeNull();
		await typeIn(
			view.getByRole("textbox", { name: "Message input" }),
			"second note",
		);
		await act(async () =>
			fireEvent.keyDown(view.getByRole("textbox", { name: "Message input" }), {
				key: "Enter",
			}),
		);
		const thread = view.getByRole("region", { name: "first note" });
		expect(within(thread).getAllByText("first note")).toHaveLength(1);
		const pending = view.getByRole("list", { name: "messages sending" });
		expect(within(pending).getByText("second note")).toBeTruthy();
	});

	it("offers the tree's files for an @ in the composer, over the composer, each its name before its folder, and writes the one picked", async () => {
		testing.tree = ["README.md", "src/", "src/components/", "src/index.ts"];
		const view = await testing.openConversations([]);
		await newWith(view, "Claude");
		const box = view.getByRole("textbox", {
			name: "Message input",
		});

		await typeIn(box, "see @comp");
		const list = await waitFor(() => view.getByRole("listbox"));
		// The name first, so a long path loses its folder rather than its name.
		expect(
			within(list)
				.getAllByRole("option")
				.map((option) =>
					[...option.querySelectorAll("span")].map((span) => span.textContent),
				),
		).toEqual([["components/", "src/"]]);
		// Out of the flow, held to a box of the composer's own, so it floats
		// over the thread rather than pushing the composer down or anchoring
		// to the thread's scroller, off the top of the page.
		expect(list.classList.contains("absolute")).toBe(true);
		expect(list.parentElement?.classList.contains("relative")).toBe(true);
		expect(list.parentElement?.contains(box)).toBe(true);

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		expect(textIn(box)).toBe("see @src/components/ ");
		expect(testing.posted("/api/conversations")).toEqual([]);
	});

	it("shows no list over the composer for an @ no file matches, as right after a file's chip, and sends on Enter", async () => {
		testing.tree = ["README.md", "src/", "src/index.ts"];
		const view = await testing.openConversations([], null);
		await newWith(view, "Claude");
		testing.reply = conversation({ id: "c9", status: "starting" });
		const box = view.getByRole("textbox", {
			name: "Message input",
		});

		await typeIn(box, "see @src/index.ts");

		expect(view.queryByLabelText("mentions")).toBeNull();
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await waitFor(() =>
			expect(testing.posted("/api/conversations")).toHaveLength(1),
		);
	});

	it("shows the first message in the new conversation's thread and row while its agent starts, then as the server has it", async () => {
		const view = await testing.openConversations([], null);
		await newWith(view, "Claude");
		testing.reply = conversation({ id: "c9", status: "starting" });
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "fix the login");

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		// The message waits in the pending row, the thread yet to have it.
		const pending = await waitFor(() =>
			view.getByRole("list", { name: "messages sending" }),
		);
		expect(within(pending).getByText("fix the login")).toBeTruthy();

		await testing.say(
			conversation({
				id: "c9",
				status: "running",
				messages: [
					{
						...message("user", "fix the login"),
						id: testing.sentId("c9", "fix the login"),
					},
				],
			}),
		);

		const thread = await waitFor(() =>
			view.getByRole("region", { name: "fix the login" }),
		);
		await waitFor(() =>
			expect(
				within(thread).getByRole("button", { name: "Stop generating" }),
			).toBeTruthy(),
		);
		expect(within(thread).getByText("fix the login")).toBeTruthy();
		expect(view.queryByRole("list", { name: "messages sending" })).toBeNull();
		expect(view.getByRole("heading", { name: "fix the login" })).toBeTruthy();
	});

	it("shows the images sent with the first message in the new conversation's thread while its agent starts, then as the server keeps them", async () => {
		const view = await testing.openConversations([], null);
		await newWith(view, "Claude");
		testing.reply = conversation({ id: "c9", status: "starting" });
		const box = view.getByRole("textbox", { name: "Message input" });
		const shot = new File(["png bytes"], "shot.png", { type: "image/png" });
		await act(async () =>
			fireEvent.paste(box, { clipboardData: { files: [shot] } }),
		);

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		const pending = await waitFor(() =>
			view.getByRole("list", { name: "messages sending" }),
		);
		expect(pending.querySelector("img")?.getAttribute("src")).toStartWith(
			"blob:",
		);

		await testing.say(
			conversation({
				id: "c9",
				status: "running",
				messages: [
					{
						...message("user", ""),
						parts: [{ type: "image", name: "ab12.png", mimeType: "image/png" }],
						id: testing.sentId("c9", "[Image 1]"),
					},
				],
			}),
		);

		await waitFor(() =>
			expect(
				view.getByRole("button", { name: "Image 1" }).getAttribute("title"),
			).toBe("ab12.png"),
		);
		expect(view.queryByRole("list", { name: "messages sending" })).toBeNull();
	});

	it("shows a message to a stopped conversation in its thread while its agent resumes, then as the server has it", async () => {
		const said = [message("user", "fix the login"), message("agent", "Done.")];
		const view = await testing.openConversations([
			conversation({ title: "Login", status: "stopped", messages: said }),
		]);
		const thread = view.getByRole("region", { name: "Login" });
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "and the logout");

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		const pending = await waitFor(() =>
			view.getByRole("list", { name: "messages sending" }),
		);
		expect(within(pending).getAllByText("and the logout")).toHaveLength(1);
		expect(thread.textContent).toContain("Done.");
		// Nothing in the thread, or saying the agent works, before the server does.
		expect(within(thread).getAllByText("and the logout")).toHaveLength(1);
		expect(within(thread).queryByText(/^Working/)).toBeNull();

		await testing.say(
			conversation({
				title: "Login",
				status: "running",
				messages: [
					...said,
					{
						...message("user", "and the logout"),
						id: testing.sentId("c1", "and the logout"),
					},
				],
			}),
		);

		await waitFor(() =>
			expect(
				within(thread).getByRole("button", { name: "Stop generating" }),
			).toBeTruthy(),
		);
		expect(within(thread).getAllByText("and the logout")).toHaveLength(1);
	});

	it("shows a message to an idle conversation at once as sending, its reply's place once the server says the agent works", async () => {
		const said = [message("user", "fix the login"), message("agent", "Done.")];
		const view = await testing.openConversations([
			conversation({ title: "Login", status: "idle", messages: said }),
		]);
		const thread = view.getByRole("region", { name: "Login" });
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "and the logout");

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		await waitFor(() =>
			expect(within(thread).getAllByText("and the logout")).toHaveLength(1),
		);
		// Sending, a moment on, with no turn to stop and nothing working until
		// the server says the agent works.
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
		expect(within(thread).queryByText(/^Working/)).toBeNull();
		expect(
			within(thread).queryByRole("button", { name: "Stop generating" }),
		).toBeNull();

		await testing.say(
			conversation({
				title: "Login",
				status: "running",
				messages: [
					...said,
					{
						...message("user", "and the logout"),
						id: testing.sentId("c1", "and the logout"),
					},
				],
			}),
		);

		expect(within(thread).getAllByText("and the logout")).toHaveLength(1);
		expect(within(thread).queryByText("Sending…")).toBeNull();
		expect(
			within(thread).getByText("and the logout").closest("[aria-busy=true]"),
		).toBeNull();
		expect(within(thread).getByText(/^Working/)).toBeTruthy();
		expect(
			within(thread).getByRole("button", { name: "Stop generating" }),
		).toBeTruthy();
	});

	it("keeps an empty conversation's thread from showing as new while its first message is sending", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Login", status: "stopped", messages: [] }),
		]);
		const thread = view.getByRole("region", { name: "Login" });
		expect(within(thread).getByText("How can I help you today?")).toBeTruthy();
		testing.holdWrites();
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "first note");

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		await waitFor(() =>
			expect(within(thread).getAllByText("first note")).toHaveLength(1),
		);
		expect(within(thread).queryByText("How can I help you today?")).toBeNull();
	});

	it("marks a message the agent took into its running turn as steered", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Login",
				status: "running",
				messages: [
					message("user", "fix the login"),
					message("agent", "On it."),
					{ ...message("user", "and the logout"), steered: true },
				],
			}),
		]);
		const thread = view.getByRole("region", { name: "Login" });

		const marks = await within(thread).findAllByText(
			"Steered into the running turn",
		);
		expect(marks).toHaveLength(1);
		expect(marks[0]?.closest('[data-role="user"]')?.textContent).toContain(
			"and the logout",
		);
	});

	it("keeps a message the server refuses in the thread, saying under it why it was not sent, to send again", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Login", status: "stopped" }),
		]);
		const thread = view.getByRole("region", { name: "Login" });
		const box = view.getByRole("textbox", {
			name: "Message input",
		});
		testing.refuseWrites = { reason: "usage", message: "cannot resume" };
		await typeIn(box, "and the logout");

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		await waitFor(() => within(thread).getByText("Couldn't send"));
		const unsentRow = thread.querySelector(
			'[data-slot="aui_user-message-unsent"]',
		) as HTMLElement;
		// Why, in plain words under its bubble, with raw error expandable in Details.
		expect(
			within(unsentRow).getByText("the server refused it: cannot resume."),
		).toBeTruthy();
		await act(async () =>
			fireEvent.click(
				within(unsentRow).getByRole("button", { name: "Details" }),
			),
		);
		expect(within(unsentRow).getByText("cannot resume")).toBeTruthy();
		expect(
			within(unsentRow).getByRole("button", { name: "Copy" }),
		).toBeTruthy();
		expect(within(thread).queryByRole("alert")).toBeNull();
		expect(textIn(box)).toBe("");
		// Directly under its bubble in the thread, not in the row above the composer.
		const bubbles = thread.querySelectorAll('[data-role="user"]');
		expect(bubbles).toHaveLength(1);
		expect(bubbles[0]?.textContent).toContain("and the logout");
		expect(bubbles[0]?.textContent).toContain("Couldn't send");
		expect(view.queryByRole("list", { name: "messages sending" })).toBeNull();

		testing.refuseWrites = null;
		await act(async () =>
			fireEvent.click(within(thread).getByRole("button", { name: "Retry" })),
		);

		expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(2);
		expect(within(thread).queryByText("Couldn't send")).toBeNull();
		// On its way again, apart from the thread until the server has it.
		expect(thread.querySelectorAll('[data-role="user"]')).toHaveLength(0);
		expect(
			within(view.getByRole("list", { name: "messages sending" })).getByText(
				"and the logout",
			),
		).toBeTruthy();
	});

	/** Says "and the logout" to a running conversation whose server will take it as `taking`. */
	async function sayMidTurn(taking: "steer" | "queue") {
		const view = await testing.openConversations([
			conversation({
				title: "Login",
				status: "running",
				taking,
				messages: [message("user", "go")],
			}),
		]);
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "and the logout");
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		return view;
	}

	it("immediately shows a message awaiting queue confirmation as sending", async () => {
		setHeldAfterMs(5000);
		const view = await sayMidTurn("queue");

		const pending = view.getByRole("list", { name: "messages sending" });
		expect(within(pending).getAllByText("and the logout")).toHaveLength(1);
		expect(view.queryByRole("region", { name: "queued messages" })).toBeNull();
		expect(view.queryByText(/^Queued \d+s$/)).toBeNull();
	});

	it("immediately shows a confirmed queue for an agent without steering", async () => {
		setHeldAfterMs(5000);
		const view = await testing.openConversations([
			conversation({
				title: "Login",
				status: "running",
				taking: "queue",
				messages: [
					message("user", "go"),
					{
						...message("user", "and the logout"),
						queued: true,
						at: new Date(testing.wall.now()).toISOString(),
					},
				],
			}),
		]);
		const queue = view.getByRole("list", { name: "messages sending" });
		expect(within(queue).getByText("and the logout")).toBeTruthy();
		expect(view.getAllByText("and the logout")).toHaveLength(1);
	});

	it("shows a message sent while the agent is starting as sent in the thread, not held above the composer", async () => {
		setHeldAfterMs(5000);
		const view = await testing.openConversations([
			conversation({
				title: "Login",
				status: "starting",
				taking: "queue",
				messages: [message("user", "go")],
			}),
		]);
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "and the logout");
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		expect(view.queryByRole("list", { name: "messages sending" })).toBeNull();
		expect(view.getAllByText("and the logout")).toHaveLength(1);
	});

	it("shows a message sent mid-turn in the same pending row when the server will steer it in", async () => {
		const view = await sayMidTurn("steer");

		const pending = view.getByRole("list", { name: "messages sending" });
		expect(within(pending).getAllByText("and the logout")).toHaveLength(1);
		expect(view.getAllByText("and the logout")).toHaveLength(1);
		expect(view.queryByText(/^Queued \d+s$/)).toBeNull();
	});

	it("shows a message just sent in the thread as sent, with a small Sending line, until it has waited a few seconds, then holds it above the composer", async () => {
		setHeldAfterMs(5000);
		const view = await sayMidTurn("steer");

		expect(view.queryByRole("list", { name: "messages sending" })).toBeNull();
		expect(view.getAllByText("and the logout")).toHaveLength(1);

		await act(async () => {
			testing.wall.advance(Duration.secs(5));
			testing.timer.fireTimeout(
				testing.timer.timeouts.findIndex(
					(each) => !each.disposed && each.delay.ms === 5000,
				),
			);
		});

		const held = view.getByRole("list", { name: "messages sending" });
		expect(within(held).getAllByText("and the logout")).toHaveLength(1);
		expect(view.getAllByText("and the logout")).toHaveLength(1);
	});

	it("names the layout each message is sent from, for the Stats page", async () => {
		const send = async (text: string) => {
			const view = await testing.openConversations([conversation()]);
			const box = await waitFor(() =>
				view.getByRole("textbox", { name: "Message input" }),
			);
			await typeIn(box, text);
			await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
			cleanup();
		};

		await send("at a desk");
		resize(390, 844);
		await send("on a phone").finally(() => resize(1024, 768));

		// Not the reading the page reports as it scrolls.
		const sent = testing.posts.filter((post) => !post.path.endsWith("/read"));
		expect(sent).toEqual([
			expect.objectContaining({ headers: { "splates-from": "desktop" } }),
			expect.objectContaining({ headers: { "splates-from": "phone" } }),
		]);
	});

	it("sends on Enter, keeps a new line on Shift+Enter, and stops a turn on Escape", async () => {
		const view = await testing.openConversations([conversation()]);
		const box = view.getByRole("textbox", {
			name: "Message input",
		});

		await typeIn(box, "hello");
		await act(async () =>
			fireEvent.keyDown(box, { key: "Enter", shiftKey: true }),
		);
		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([]);
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
			{ method: "POST", body: { text: "hello" } },
		]);

		await testing.say(conversation({ status: "running" }));
		await act(async () => fireEvent.keyDown(box, { key: "Escape" }));
		expect(
			testing.posted("/api/conversations/c1/cancel").map((post) => post.method),
		).toEqual(["POST"]);
	});

	it("shows a pending stop until the turn ends, ignoring repeated clicks and Escape", async () => {
		const view = await testing.openConversations([
			conversation({ status: "running" }),
		]);
		testing.holdWrites();
		const box = view.getByRole("textbox", { name: "Message input" });
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Stop generating" })),
		);
		const stopping = view.getByRole("button", { name: "Stopping…" });
		expect(stopping.hasAttribute("disabled")).toBe(true);
		expect(stopping.getAttribute("aria-busy")).toBe("true");
		expect(stopping.querySelector(".animate-spin")).toBeNull();
		await act(async () => {
			fireEvent.click(stopping);
			fireEvent.keyDown(box, { key: "Escape" });
		});
		expect(testing.posted("/api/conversations/c1/cancel")).toHaveLength(1);

		// An acknowledgement alone does not mean the agent has stopped.
		await act(async () => testing.release());
		expect(view.getByRole("button", { name: "Stopping…" })).toBe(stopping);
		await testing.say(conversation({ status: "idle" }));
		expect(view.queryByRole("button", { name: "Stopping…" })).toBeNull();
		await testing.say(conversation({ status: "running" }));
		await act(async () => fireEvent.keyDown(box, { key: "Escape" }));
		expect(view.getByRole("button", { name: "Stopping…" })).toBeTruthy();
		expect(testing.posted("/api/conversations/c1/cancel")).toHaveLength(2);
	});

	it("makes stopping available again when the server refuses the request", async () => {
		const view = await testing.openConversations([
			conversation({ status: "running" }),
		]);
		testing.refuseWrites = { reason: "busy", message: "try again" };
		const box = view.getByRole("textbox", { name: "Message input" });
		await act(async () => fireEvent.keyDown(box, { key: "Escape" }));
		expect(view.getByText("Not cancelled: try again")).toBeTruthy();
		expect(view.queryByRole("button", { name: "Stopping…" })).toBeNull();
		expect(
			view
				.getByRole("button", { name: "Stop generating" })
				.hasAttribute("disabled"),
		).toBe(false);
		testing.refuseWrites = null;
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Stop generating" })),
		);
		expect(view.getByRole("button", { name: "Stopping…" })).toBeTruthy();
		expect(testing.posted("/api/conversations/c1/cancel")).toHaveLength(2);
	});

	it("ends a turn the person stopped with a line that says so", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Stopped",
				messages: [
					message("user", "go"),
					{
						...message("agent", "Starting on it."),
						stopped: "2026-10-12T10:00:00.000Z",
					},
					message("user", "again"),
					message("agent", "Done."),
				],
			}),
		]);
		const thread = view.getByRole("region", { name: "Stopped" });

		await waitFor(() =>
			expect(thread.querySelectorAll('[data-slot="stopped"]')).toHaveLength(1),
		);
		expect(thread.querySelector('[data-slot="stopped"]')?.textContent).toBe(
			"Stopped by you",
		);
	});

	it("ends a turn a lost connection cut short with a line that says so", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Cut short",
				messages: [
					message("user", "go"),
					{
						...message("agent", "Starting on it."),
						interrupted: "2026-10-12T10:00:00.000Z",
					},
				],
			}),
		]);
		const thread = view.getByRole("region", { name: "Cut short" });

		await waitFor(() =>
			expect(thread.querySelectorAll('[data-slot="interrupted"]')).toHaveLength(
				1,
			),
		);
		expect(
			thread.querySelector('[data-slot="interrupted"]')?.textContent,
		).toContain("Connection lost");
	});

	it("offers to resume the turn a lost connection cut short, until something is said", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Cut short",
				status: "failed",
				messages: [
					message("user", "go"),
					{
						...message("agent", "Starting on it."),
						interrupted: "2026-10-12T10:00:00.000Z",
					},
				],
			}),
		]);
		const thread = view.getByRole("region", { name: "Cut short" });

		await act(async () =>
			fireEvent.click(
				await within(thread).findByRole("button", { name: "Reconnect" }),
			),
		);

		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
			{
				method: "POST",
				body: { text: "[SPLATES RECONNECT]" },
			},
		]);
		// Shown as sending, apart from the thread until the server echoes it,
		// with its directive already rendered as a chip.
		expect(
			within(view.getByRole("list", { name: "messages sending" })).getByTitle(
				"[SPLATES RECONNECT]",
			).textContent,
		).toBe("Reconnect");
	});

	it("leaves the turn a lost connection cut short as it ended while the agent comes back", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Cut short",
				status: "starting",
				messages: [
					message("user", "go"),
					{
						...message("agent", "Starting on it.", tool()),
						interrupted: "2026-10-12T10:00:00.000Z",
					},
				],
			}),
		]);
		const thread = view.getByRole("region", { name: "Cut short" });

		await within(thread).findByText("Connection lost");
		expect(within(thread).queryByText(/^Working/)).toBeNull();
	});

	it("shows auto-reconnecting progress without a manual button while the server reconnects", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Cut short",
				status: "failed",
				reconnecting: true,
				messages: [
					message("user", "go"),
					{
						...message("agent", "Starting on it."),
						interrupted: "2026-10-12T10:00:00.000Z",
					},
				],
			}),
		]);
		const thread = view.getByRole("region", { name: "Cut short" });

		await within(thread).findByText("Connection lost");
		expect(within(thread).getByText("reconnecting…")).toBeTruthy();
		expect(
			within(thread).queryByRole("button", { name: "Reconnect" }),
		).toBeNull();
	});

	it("omits recovery buttons on earlier historical interruptions in the thread", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Recovered",
				status: "idle",
				messages: [
					message("user", "first"),
					{
						...message("agent", "Halfway through."),
						interrupted: "2026-10-12T10:00:00.000Z",
					},
					message("user", "[SPLATES RECONNECT]"),
					message("agent", "Finished now."),
				],
			}),
		]);
		const thread = view.getByRole("region", { name: "Recovered" });

		await within(thread).findByText("Connection lost");
		expect(
			within(thread).queryByRole("button", { name: "Reconnect" }),
		).toBeNull();
		expect(within(thread).queryByText("reconnecting…")).toBeNull();
	});
});
