import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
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

describe("App's question cards", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		jest.useRealTimers();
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

	it("shows each question as a card, the text around them as written", async () => {
		const view = await testing.openConversations([asking()]);
		await showAll(view);

		const cards = await waitFor(() =>
			view.getByRole("list", { name: "questions" }),
		);
		expect(
			within(cards)
				.getAllByRole("listitem")
				.map((card) => card.getAttribute("aria-label")),
		).toEqual(["question 1", "question 2", "question 3"]);
		expect(view.getByText("The header wraps now.")).toBeTruthy();
		expect(view.queryByText("- (a) A muted card")).toBeNull();
	});

	it("asks an escalation's questions in its card, headed as the escalation", async () => {
		const view = await testing.openConversations([asking()]);

		const escalated = await waitFor(() =>
			view.getByRole("region", { name: "escalated header" }),
		);
		expect(escalated.textContent).toContain("Escalated");
		expect(escalated.textContent).toContain("waiting on two calls");
		expect(escalated.textContent).toContain("The header wraps now.");
		expect(
			within(escalated).getByRole("list", { name: "questions" }),
		).toBeTruthy();
		expect(view.getAllByRole("region", { name: /escalated/ })).toHaveLength(1);
		expect(
			view.queryByRole("region", { name: "questions for you" }),
		).toBeNull();
	});

	it("asks questions outside an escalation in a card of their own", async () => {
		const view = await testing.openConversations([
			conversation({
				messages: [
					message("user", "fix the header"),
					message(
						"agent",
						"Working on it.\n\n1. Which pages need it?\n2. Should it wrap?",
					),
				],
			}),
		]);

		const asked = await waitFor(() =>
			view.getByRole("region", { name: "questions for you" }),
		);
		expect(within(asked).getByRole("list", { name: "questions" })).toBeTruthy();
		expect(view.queryByRole("region", { name: /escalated/ })).toBeNull();
	});

	it("shows questions once answered as a line of splates's, the card a Show away", async () => {
		const view = await testing.openConversations([
			conversation({
				messages: [
					message("user", "fix the header"),
					message(
						"agent",
						"Working on it.\n\n1. Which pages need it?\n2. Should it wrap?",
					),
					message("user", "1. all of them\n2. no"),
					message("agent", "Done."),
				],
			}),
		]);

		const line = await waitFor(() =>
			view.getByRole("note", { name: "splates" }),
		);
		expect(line.textContent).toBe("Asked 2 questionsShow");
		// The reply is a message of its own, pinned atop its turn.
		expect(view.getAllByText("all of them")).toHaveLength(1);
		expect(
			view.queryByRole("region", { name: "questions for you" }),
		).toBeNull();

		await act(async () =>
			fireEvent.click(within(line).getByRole("button", { name: "Show" })),
		);

		const asked = view.getByRole("region", { name: "questions for you" });
		expect(within(asked).getByText("all of them")).toBeTruthy();
		expect(view.getAllByText("all of them")).toHaveLength(2);
		expect(within(line).getByRole("button", { name: "Hide" })).toBeTruthy();
	});

	it("renders markdown in a question's subject and choices", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [
					message("user", "fix the header"),
					message(
						"agent",
						[
							"1. Should `Header` wrap?",
							"   - (a) **Always**",
							"   - (b) Only below `md`",
						].join("\n"),
					),
				],
			}),
		]);

		const asked = await waitFor(() => card(view, "1"));
		expect(
			[...asked.querySelectorAll("code")].map((code) => code.textContent),
		).toEqual(["Header", "md"]);
		expect(asked.querySelector("strong")?.textContent).toBe("Always");
		expect(asked.textContent).not.toContain("`");
	});

	it("shows a screenshot indented under a choice with that choice", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Actions",
				messages: [
					message("user", "restyle the actions"),
					message(
						"agent",
						[
							"1. Which style should the actions take?",
							"   - (a) A rail",
							"     ![rail](/abs/rail.png)",
							"   - (b) A panel",
							"     ![panel](/abs/panel.png)",
						].join("\n"),
					),
				],
			}),
		]);

		const asked = await waitFor(() => card(view, "1"));
		const frame = (name: string) =>
			within(asked).getByRole("button", { name: new RegExp(name) })
				.parentElement as HTMLElement;
		// Under the choice, as its alt text where the file will not load.
		expect(frame("A rail").lastElementChild?.textContent).toContain("rail");
		expect(frame("A panel").lastElementChild?.textContent).toContain("panel");
		// The screenshots are no choices of their own.
		expect(
			within(asked)
				.getAllByRole("button", { pressed: false })
				.map((each) => each.textContent),
		).toEqual(["aA rail", "bA panel"]);
	});

	it("draws a run of an agent's media in a reply as one gallery card", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Runs",
				messages: [
					message("user", "show the runs"),
					message(
						"agent",
						// The test page serves no files, so recordings stand in for screenshots.
						"Here:\n\n![first run](/abs/a.webm)\n\n![second run](/abs/b.webm)\n\nThat is all.",
					),
				],
			}),
		]);

		const run = await waitFor(() =>
			view.getByRole("button", { name: "view 2 recordings" }),
		);
		expect(run.textContent).toContain("first run · second run");
		expect(view.queryByRole("button", { name: "view first run" })).toBeNull();
	});

	it("keeps the answers in the card, never the composer, and sends them from it with anything else", async () => {
		const QUOTED = [
			"> **Which pages need it?**",
			"",
			"- (a) Todos",
			"- (b) Tasks",
			"",
			"> **How should a stale todo be shown?**",
			"",
			"- (a) A muted card",
			"",
			"only on phones",
			"",
			"> **Anything else?**",
			"",
			"Also the footer.",
		].join("\n");
		const view = await testing.openConversations([asking()]);
		await showAll(view);
		await waitFor(() => card(view, "2"));
		const choice = async (question: string, name: string) =>
			act(async () =>
				fireEvent.click(
					within(card(view, question)).getByRole("button", {
						name: new RegExp(name),
					}),
				),
			);
		const send = view.getByRole("button", {
			name: "Send",
		}) as HTMLButtonElement;
		expect(send.disabled).toBe(true);

		await choice("2", "A badge");
		await choice("1", "Tasks");
		await choice("1", "Todos");
		await choice("2", "A muted card");
		expect(
			within(card(view, "2"))
				.getByRole("button", { name: /A muted card/ })
				.getAttribute("aria-pressed"),
		).toBe("true");
		// Answered, it keeps its number.
		expect(card(view, "2").textContent).toStartWith("2 answered");
		const note = (question: string) =>
			within(card(view, question)).getByRole("textbox");
		await typeIn(note("2"), "only on phones");
		await typeIn(note("3"), "after a\nphone check");
		expect(textIn(note("2"))).toBe("only on phones");
		await typeIn(note("3"), "");
		await typeIn(
			view.getByRole("textbox", { name: "Anything else" }),
			"Also the footer.",
		);
		expect(textIn(box(view))).toBe("");
		expect(
			localStorage.getItem("splates.draft.c1:questions:1:Which pages need it?"),
		).toBe(QUOTED);
		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([]);

		await act(async () => fireEvent.click(send));

		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
			{
				method: "POST",
				body: { text: QUOTED },
			},
		]);
	});

	it("keeps the answers as a message saying why it was not sent, until sent again, when the server refuses their send", async () => {
		// Testing Library advances fake timers through the global `jest`, which bun leaves undefined.
		Object.assign(globalThis, { jest });
		jest.useFakeTimers();
		const view = await testing.openConversations([asking()]);
		await showAll(view);
		await waitFor(() => card(view, "2"));
		await act(async () =>
			fireEvent.click(
				within(card(view, "1")).getByRole("button", { name: /Tasks/ }),
			),
		);
		const draft = "splates.draft.c1:questions:1:Which pages need it?";
		expect(localStorage.getItem(draft)).toContain("Tasks");
		testing.refuseWrites = { reason: "usage", message: "cannot resume" };

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Send" })),
		);

		// Said under the answers' own bubble in the thread, with a way to inspect and send again.
		await waitFor(() => view.getByText("Couldn't send"));
		const unsentRow = view.container.querySelector(
			'[data-slot="aui_user-message-unsent"]',
		) as HTMLElement;
		await act(async () =>
			fireEvent.click(
				within(unsentRow).getByRole("button", { name: "Details" }),
			),
		);
		expect(within(unsentRow).getByText("cannot resume")).toBeTruthy();
		// Said past the moment a refusal used to last.
		await act(async () => {
			jest.advanceTimersByTime(4500);
		});
		expect(view.getByText("Couldn't send")).toBeTruthy();
		testing.refuseWrites = null;
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Retry" })),
		);
		expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(2);
	});
});
