import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { ConversationState } from "@splates/server/conversations";
import {
	act,
	type ConversationsView,
	cleanup,
	conversation,
	fireEvent,
	message,
	Testing,
	textIn,
	typeIn,
	waitFor,
	within,
} from "./testing";

describe("App's question card keys", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	const report = [
		"## ⚠️ Escalated header: waiting on two calls",
		"",
		"The header wraps now.",
		"",
		"1. Which pages need it?",
		"   - [a] Todos",
		"   - [b] Tasks",
		"2. How should a stale todo be shown?",
		"   - (a) A muted card",
		"   - (b) A badge",
		"3. Ready to merge?",
	].join("\n");

	const asking = (status: ConversationState["status"] = "idle") =>
		conversation({
			title: "Header",
			status,
			messages: [message("user", "fix the header"), message("agent", report)],
		});

	const box = (view: ConversationsView) =>
		view.getByRole("textbox", {
			name: "Message input",
		});

	const card = (view: ConversationsView, question: string) =>
		view.getByRole("listitem", { name: `question ${question}` });

	/** Shows every question down the card, as it shows one at a time. */
	const showAll = async (view: ConversationsView) => {
		const all = await waitFor(() =>
			view.getByRole("button", { name: "Show all" }),
		);
		await act(async () => fireEvent.click(all));
	};

	it("answers by keyboard alone: letters pick, Enter goes on, and sends from anything else", async () => {
		const view = await testing.openConversations([asking()]);
		const first = await waitFor(() =>
			within(card(view, "1")).getByRole("button", { name: /Todos/ }),
		);
		// Ready to answer as soon as it shows.
		await waitFor(() => expect(document.activeElement === first).toBe(true));
		const key = async (key: string, options = {}) =>
			act(async () =>
				fireEvent.keyDown(document.activeElement as Element, {
					key,
					...options,
				}),
			);

		await key("b");
		await key("a");
		expect(
			within(card(view, "1"))
				.getAllByRole("button", { pressed: true })
				.map((each) => each.textContent),
		).toEqual(["aTodos", "bTasks"]);
		expect(document.activeElement === first).toBe(true);
		await key("Enter");
		expect(document.activeElement?.textContent).toContain("A muted card");
		await key("ArrowDown");
		expect(document.activeElement?.textContent).toContain("A badge");
		await key("b");
		await key("Enter");
		expect(
			document.activeElement === within(card(view, "3")).getByRole("textbox"),
		).toBe(true);
		await typeIn(document.activeElement as HTMLElement, "soon");
		await key("Enter");
		const more = view.getByRole("textbox", { name: "Anything else" });
		expect(document.activeElement === more).toBe(true);
		await typeIn(more, "Thanks");
		await key("Enter", { shiftKey: true });
		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([]);
		await key("Enter");

		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
			{
				method: "POST",
				body: {
					text: [
						"> **Which pages need it?**",
						"",
						"- (a) Todos",
						"- (b) Tasks",
						"",
						"> **How should a stale todo be shown?**",
						"",
						"- (b) A badge",
						"",
						"> **Ready to merge?**",
						"",
						"soon",
						"",
						"> **Anything else?**",
						"",
						"Thanks",
					].join("\n"),
				},
			},
		]);
	});

	it("scrolls the card to its top as it arrives, clear of the person's message", async () => {
		const scrolled: Element[] = [];
		const scroll = spyOn(
			HTMLElement.prototype,
			"scrollIntoView",
		).mockImplementation(function (this: HTMLElement) {
			scrolled.push(this);
		});
		try {
			const view = await testing.openConversations([asking()]);
			const first = await waitFor(() =>
				within(card(view, "1")).getByRole("button", { name: /Todos/ }),
			);
			await waitFor(() => expect(document.activeElement === first).toBe(true));
			const asked = view.getByRole("region", { name: "escalated header" });
			// The thread keeps to it as it places itself.
			expect(new Set(scrolled)).toEqual(new Set([asked]));
			expect(asked.style.scrollMarginTop).toMatch(/^\d+(\.\d+)?px$/);
		} finally {
			scroll.mockRestore();
		}
	});

	it("scrolls the whole next question into view on Enter, clear of the composer", async () => {
		const view = await testing.openConversations([asking()]);
		await showAll(view);
		const first = await waitFor(() =>
			within(card(view, "1")).getByRole("button", { name: /Todos/ }),
		);
		await waitFor(() => expect(document.activeElement === first).toBe(true));
		const scrolled: Element[] = [];
		const scroll = spyOn(
			HTMLElement.prototype,
			"scrollIntoView",
		).mockImplementation(function (this: HTMLElement) {
			scrolled.push(this);
		});
		try {
			await act(async () => fireEvent.keyDown(first, { key: "Enter" }));
			await act(async () =>
				fireEvent.keyDown(document.activeElement as Element, {
					key: "Enter",
				}),
			);
		} finally {
			scroll.mockRestore();
		}

		expect(scrolled).toEqual([card(view, "2"), card(view, "3")]);
		const thread = view.container.ownerDocument.querySelector(
			'[data-slot="aui_thread-viewport"]',
		) as HTMLElement;
		expect(thread.style.scrollPaddingBottom).toMatch(/^\d+px$/);
	});

	it("sends with ⌘Enter from any question", async () => {
		const view = await testing.openConversations([asking()]);
		const step = await waitFor(() =>
			view.getByRole("button", { name: /^question 3,/ }),
		);
		await act(async () => fireEvent.click(step));
		const note = await waitFor(() =>
			within(card(view, "3")).getByRole("textbox"),
		);
		await typeIn(note, "after a check");
		await act(async () =>
			fireEvent.keyDown(note, { key: "Enter", metaKey: true }),
		);

		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
			{
				method: "POST",
				body: { text: "> **Ready to merge?**\n\nafter a check" },
			},
		]);
	});

	it("submits on Enter from a plan card's review page after stepping from Decide by keyboard", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [
					message("user", "fix the header"),
					message(
						"agent",
						"## 📝 Plan: wrap the header\n\n**Goal:** The header overflows.\n\n1. Which pages need it?\n   - (a) Todos (chosen)\n   - (b) Tasks",
					),
				],
			}),
		]);
		const first = await waitFor(() =>
			within(card(view, "1")).getByRole("button", { name: /Todos/ }),
		);
		await act(async () => first.focus());
		await waitFor(() => expect(document.activeElement === first).toBe(true));

		// Q1 -> Decide -> approve -> Review -> submit, all with Enter.
		await act(async () =>
			fireEvent.keyDown(document.activeElement as Element, { key: "Enter" }),
		);
		const approve = view.getByRole("radio", { name: "Approve & merge" });
		expect(
			document.activeElement ===
				view.getByRole("radio", { name: "Reply only" }),
		).toBe(true);
		await act(async () => fireEvent.click(approve));
		await act(async () => fireEvent.keyDown(approve, { key: "Enter" }));

		const more = view.getByRole("textbox", { name: "Anything else" });
		expect(document.activeElement === more).toBe(true);
		await act(async () =>
			fireEvent.keyDown(document.activeElement as Element, { key: "Enter" }),
		);

		const [sent] = testing.posted("/api/conversations/c1/prompt") as {
			body: { text: string };
		}[];
		expect(sent?.body.text).toStartWith("Approve: wrap the header");
	});

	it("submits on Enter after turning to the review page via Next or the Review step", async () => {
		const view = await testing.openConversations([asking()]);
		const first = await waitFor(() =>
			within(card(view, "1")).getByRole("button", { name: /Todos/ }),
		);
		await act(async () => fireEvent.click(first));

		// Jump straight to Review via the step pill, then submit with Enter.
		const review = view.getByRole("button", { name: "review and send" });
		await act(async () => {
			review.focus();
			fireEvent.click(review);
		});
		const more = view.getByRole("textbox", { name: "Anything else" });
		expect(document.activeElement === more).toBe(true);
		await act(async () =>
			fireEvent.keyDown(document.activeElement as Element, { key: "Enter" }),
		);

		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
			{
				method: "POST",
				body: { text: "> **Which pages need it?**\n\n- (a) Todos" },
			},
		]);
	});

	it("never takes the focus for a plan card, as it arrives or turns to review", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [
					message("user", "fix the header"),
					message(
						"agent",
						"## 📝 Plan: wrap the header\n\n**Goal:** The header overflows.",
					),
				],
			}),
		]);
		const review = await waitFor(() =>
			view.getByRole("button", { name: "review and send" }),
		);
		expect(document.activeElement === document.body).toBe(true);

		await act(async () => fireEvent.click(review));
		const more = view.getByRole("textbox", { name: "Anything else" });
		expect(document.activeElement === more).toBe(false);
	});

	it("keeps a note that starts like a choice as typed, picking nothing", async () => {
		const view = await testing.openConversations([asking()]);
		await showAll(view);
		const second = await waitFor(() => card(view, "2"));
		const note = within(second).getByRole("textbox");

		for (const typed of ["a", "a ", "a lot"]) {
			await typeIn(note, typed);
			expect(textIn(note)).toBe(typed);
		}
		expect(
			within(second)
				.getByRole("button", { name: /A muted card/ })
				.getAttribute("aria-pressed"),
		).toBe("false");
	});

	it("labels how each question picks, and marks the agent's pick", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [
					message("user", "fix the header"),
					message(
						"agent",
						[
							"1. How should a stale todo be shown?",
							"   - (a) A muted card (chosen)",
							"   - (b) A badge",
						].join("\n"),
					),
				],
			}),
		]);
		const first = await waitFor(() => card(view, "1"));

		expect(within(first).getByText("Pick one")).toBeTruthy();
		expect(
			within(first).getByRole("button", { name: /A muted card/ }).textContent,
		).toContain("Recommended");
		expect(within(first).queryByText(/\(chosen\)/)).toBeNull();
		expect(
			within(card(view, "1")).queryByText("Select all that apply"),
		).toBeNull();
	});

	it("puts an order question's choices in order by its buttons and Alt with the arrows, sending the letters", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Settings",
				messages: [
					message("user", "add settings pages"),
					message(
						"agent",
						[
							"1. In what order should the pages land?",
							"   - a. Profile",
							"   - b. Billing",
							"   - c. Notifications",
						].join("\n"),
					),
				],
			}),
		]);
		const first = await waitFor(() => card(view, "1"));
		const order = () =>
			within(first)
				.getAllByRole("listitem")
				.map(
					(row) => row.textContent?.match(/Profile|Billing|Notifications/)?.[0],
				);

		expect(
			within(first).getByText("Put in order, first at the top"),
		).toBeTruthy();
		await act(async () =>
			fireEvent.click(within(first).getByRole("button", { name: "Move c up" })),
		);
		expect(order()).toEqual(["Profile", "Notifications", "Billing"]);
		const top = within(first).getAllByRole("listitem")[0] as HTMLElement;
		await act(async () => top.focus());
		await act(async () =>
			fireEvent.keyDown(top, { key: "ArrowDown", altKey: true }),
		);
		expect(order()).toEqual(["Notifications", "Profile", "Billing"]);
		await act(async () =>
			fireEvent.keyDown(top, { key: "Enter", metaKey: true }),
		);

		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
			{
				method: "POST",
				body: {
					text: [
						"> **In what order should the pages land?**",
						"",
						"1. (c) Notifications",
						"2. (a) Profile",
						"3. (b) Billing",
					].join("\n"),
				},
			},
		]);
	});

	it("answers an order question with the order as it stands", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Settings",
				messages: [
					message("user", "add settings pages"),
					message(
						"agent",
						"1. In what order?\n   - a. Profile\n   - b. Billing",
					),
				],
			}),
		]);
		const first = await waitFor(() => card(view, "1"));
		await act(async () =>
			fireEvent.click(
				within(first).getByRole("button", { name: "Keep this order" }),
			),
		);

		expect(
			within(first).getByRole("button", { name: "Clear order" }),
		).toBeTruthy();
	});

	it("shows questions replied to as a line of splates's, opening on the answers sent, never asking them again", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [
					message("user", "fix the header"),
					message("agent", report),
					message("user", "1. a, b\n2. b: only on phones\n\nAlso the footer."),
					message("agent", "Done."),
				],
			}),
		]);
		const line = await waitFor(() =>
			view.getByRole("note", { name: "splates" }),
		);
		expect(line.textContent).toBe("Asked 3 questionsheaderShow");
		expect(view.queryByRole("region", { name: "escalated header" })).toBeNull();

		await act(async () =>
			fireEvent.click(within(line).getByRole("button", { name: "Show" })),
		);

		const panel = view.getByRole("region", { name: "escalated header" });
		const second = within(panel).getByRole("listitem", {
			name: "question 2",
		});
		const badge = within(second).getByRole("button", {
			name: /A badge/,
		}) as HTMLButtonElement;
		expect(badge.getAttribute("aria-pressed")).toBe("true");
		expect(badge.disabled).toBe(true);
		expect(within(second).getByText("only on phones")).toBeTruthy();
		expect(within(panel).queryByRole("textbox")).toBeNull();
		expect(
			within(
				within(panel).getByRole("group", { name: "Anything else" }),
			).getByText("Also the footer."),
		).toBeTruthy();
		// The reply stays a message of its own, beside the card's copy of it.
		expect(view.getAllByText(/Also the footer\./)).toHaveLength(2);
		expect(textIn(box(view))).toBe("");
	});

	it("waits for the agent to finish writing before showing cards", async () => {
		const view = await testing.openConversations([asking("running")]);
		await waitFor(() => expect(view.getByText("fix the header")).toBeTruthy());
		// Held back whole, not shown as text to jump into a card.
		expect(view.queryByText(/The header wraps now/)).toBeNull();
		expect(view.queryByRole("list", { name: "questions" })).toBeNull();

		await testing.say(asking("idle"));

		await waitFor(() =>
			expect(view.getByRole("list", { name: "questions" })).toBeTruthy(),
		);
	});
});
