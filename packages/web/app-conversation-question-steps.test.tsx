import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	act,
	type ConversationsView,
	cleanup,
	conversation,
	fireEvent,
	message,
	Testing,
	typeIn,
	waitFor,
	within,
} from "./testing";

describe("App's question cards one question at a time on a desktop", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	const asked = (text: string) =>
		conversation({
			title: "Header",
			messages: [message("user", "fix the header"), message("agent", text)],
		});

	const plan = [
		"## 📝 Plan: wrap the header",
		"",
		"**Goal:** The header overflows on a phone.",
		"",
		"1. Which pages need it?",
		"   - (a) Todos (chosen)",
		"   - (b) Tasks",
		"2. How should a stale todo be shown?",
		"   - (a) A muted card (chosen)",
		"   - (b) A badge",
		"3. Should tablets wrap it too?",
		"   - (a) Wrap it too",
		"   - (b) Leave tablets",
		"4. Do you approve wrapping the header?",
		"   - (a) Yes, approve it",
		"   - (b) No",
	].join("\n");

	const steps = (view: ConversationsView) =>
		within(view.getByRole("navigation", { name: "question steps" }))
			.getAllByRole("button", { name: /^question/ })
			.map((step) => step.getAttribute("aria-label"));

	const shown = (view: ConversationsView) =>
		within(view.getByRole("list", { name: "questions" }))
			.getAllByRole("listitem")
			.map((each) => each.getAttribute("aria-label"));

	const click = async (view: ConversationsView, name: string | RegExp) =>
		act(async () => fireEvent.click(view.getByRole("button", { name })));

	it("shows the plan alone on the first page, with a step for each question marked as it stands", async () => {
		const view = await testing.openConversations([asked(plan)]);
		await waitFor(() =>
			view.getByRole("navigation", { name: "question steps" }),
		);

		expect(view.queryByRole("list", { name: "questions" })).toBeNull();
		expect(view.getByText(/The header overflows on a phone/)).toBeTruthy();
		expect(
			view.getByRole("button", { name: "plan" }).getAttribute("aria-current"),
		).toBe("step");
		expect(steps(view)).toEqual([
			"question 1, picked, not yet seen",
			"question 2, picked, not yet seen",
			"question 3, unanswered",
			"question 4, unanswered",
		]);

		await click(view, /^Next$/);
		expect(shown(view)).toEqual(["question 1"]);
		expect(view.queryByText(/The header overflows on a phone/)).toBeNull();
		expect(
			within(view.getByRole("navigation", { name: "question steps" }))
				.getByRole("button", { name: "question 1, answered and seen" })
				.getAttribute("aria-current"),
		).toBe("step");
	});

	it("puts a plan's lone approval question on the page after the plan", async () => {
		const view = await testing.openConversations([
			asked(
				"## 📝 Plan: wrap the header\n\n**Goal:** The header overflows.\n\n1. Do you approve wrapping the header?\n   - (a) Yes, approve it\n   - (b) No",
			),
		]);
		await waitFor(() => view.getByRole("button", { name: /^Next$/ }));

		expect(view.getByText(/The header overflows/)).toBeTruthy();
		expect(view.queryByRole("list", { name: "questions" })).toBeNull();

		await click(view, /^Next$/);
		expect(shown(view)).toEqual(["question 1"]);
		expect(view.queryByText(/The header overflows/)).toBeNull();
	});

	it("turns with Next and Back, marking a question seen once turned to, and leaves the plan on the first", async () => {
		const view = await testing.openConversations([asked(plan)]);
		await waitFor(() => view.getByRole("button", { name: /^Next$/ }));

		await click(view, /^Next$/);
		expect(shown(view)).toEqual(["question 1"]);
		await click(view, /^Next$/);
		expect(shown(view)).toEqual(["question 2"]);
		expect(view.queryByText(/The header overflows on a phone/)).toBeNull();
		expect(steps(view)[1]).toBe("question 2, answered and seen");

		await click(view, /Back/);
		expect(shown(view)).toEqual(["question 1"]);
		await click(view, /Back/);
		expect(view.getByText(/The header overflows on a phone/)).toBeTruthy();
	});

	it("goes to the first question with no answer, then ends on Review & send with grouped answers and Anything else", async () => {
		const view = await testing.openConversations([asked(plan)]);
		await waitFor(() => view.getByRole("button", { name: /Next unanswered/ }));

		await click(view, /Next unanswered/);
		expect(shown(view)).toEqual(["question 3"]);
		await act(async () =>
			fireEvent.click(
				within(view.getByRole("listitem", { name: "question 3" })).getByRole(
					"button",
					{ name: /Wrap it too/ },
				),
			),
		);
		await click(view, /Next unanswered/);
		expect(shown(view)).toEqual(["question 4"]);
		expect(view.queryByRole("textbox", { name: "Anything else" })).toBeNull();
		await act(async () =>
			fireEvent.click(
				within(view.getByRole("listitem", { name: "question 4" })).getByRole(
					"button",
					{ name: /Yes, approve it/ },
				),
			),
		);
		expect(view.queryByRole("button", { name: /Next unanswered/ })).toBeNull();

		await click(view, /^Next$/);
		expect(view.queryByRole("list", { name: "questions" })).toBeNull();
		expect(view.getByRole("textbox", { name: "Anything else" })).toBeTruthy();
		expect(view.queryByRole("button", { name: /^Next$/ })).toBeNull();
		const review = view.getByRole("button", { name: "review and send" });
		expect(review.getAttribute("aria-current")).toBe("step");
		const answers = view.getByRole("list", { name: "your answers" });
		expect(answers.textContent).toContain("Todos");
		expect(answers.textContent).toContain("Wrap it too");

		await click(view, "Send");

		expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(1);
	});

	it("jumps to a question from its step", async () => {
		const view = await testing.openConversations([asked(plan)]);
		await waitFor(() => view.getByRole("button", { name: /^question 3,/ }));

		await click(view, /^question 3,/);

		expect(shown(view)).toEqual(["question 3"]);
		expect(
			view
				.getByRole("button", { name: /^question 3,/ })
				.getAttribute("aria-current"),
		).toBe("step");
	});

	it("shows every question on Show all, and one at a time again from the footer", async () => {
		const view = await testing.openConversations([asked(plan)]);
		await waitFor(() => view.getByRole("button", { name: "Show all" }));

		await click(view, "Show all");
		expect(shown(view)).toEqual([
			"question 1",
			"question 2",
			"question 3",
			"question 4",
		]);
		expect(
			view.queryByRole("navigation", { name: "question steps" }),
		).toBeNull();

		await click(view, "One at a time");
		expect(view.queryByRole("list", { name: "questions" })).toBeNull();
		await click(view, /^Next$/);
		expect(shown(view)).toEqual(["question 1"]);
	});

	it("asks the plan's approval as an ordinary question, with no Approved checkbox", async () => {
		const view = await testing.openConversations([asked(plan)]);
		await waitFor(() => view.getByRole("button", { name: /^question 4,/ }));

		expect(steps(view)).toHaveLength(4);
		expect(view.queryByRole("checkbox", { name: "Approved" })).toBeNull();
		await click(view, /^question 4,/);
		await act(async () =>
			fireEvent.click(
				within(view.getByRole("listitem", { name: "question 4" })).getByRole(
					"button",
					{ name: /Yes, approve it/ },
				),
			),
		);
		expect(view.queryByRole("button", { name: "Approve" })).toBeNull();
		await click(view, /^Next$/);
		await click(view, "Send");

		const [sent] = testing.posted("/api/conversations/c1/prompt") as {
			body: { text: string };
		}[];
		expect(sent?.body.text).toContain(
			"> **Do you approve wrapping the header?**\n\n- (a) Yes, approve it",
		);
	});

	it("sends the other answers without approving while the approval question is unanswered", async () => {
		const view = await testing.openConversations([asked(plan)]);
		await waitFor(() => view.getByRole("button", { name: "Show all" }));

		await click(view, "Show all");
		await click(view, "Send");

		const [sent] = testing.posted("/api/conversations/c1/prompt") as {
			body: { text: string };
		}[];
		expect(sent?.body.text).toContain("Which pages need it?");
		expect(sent?.body.text).not.toContain("Do you approve");
	});

	it("gives a plan's decision its own focused step, followed by a Review & send step with decision summary and Anything else", async () => {
		const view = await testing.openConversations([
			asked(
				"## 📝 Plan: wrap the header\n\n**Goal:** The header overflows.\n\n1. Which pages need it?\n   - (a) Todos (chosen)\n   - (b) Tasks",
			),
		]);
		await waitFor(() => view.getByRole("button", { name: "plan decision" }));

		expect(view.queryByRole("list", { name: "questions" })).toBeNull();
		await click(view, /^Next$/);
		expect(shown(view)).toEqual(["question 1"]);
		expect(
			view.getByRole("button", { name: "plan decision" }).getAttribute("class"),
		).toContain("text-success");
		expect(view.getByRole("button", { name: "review and send" })).toBeTruthy();
		expect(view.queryByRole("checkbox", { name: "Approve" })).toBeNull();
		expect(view.queryByRole("textbox", { name: "Anything else" })).toBeNull();
		expect(view.queryByRole("button", { name: "Send" })).toBeNull();

		// Dedicated Decide step: the decision choices and a note box, no answer list.
		await click(view, /^Next$/);
		expect(view.queryByRole("list", { name: "questions" })).toBeNull();
		expect(view.getByText("Approve this plan?")).toBeTruthy();
		await typeIn(
			view.getByRole("textbox", { name: "Note on the decision" }),
			"Keep the logo.",
		);
		expect(view.queryByRole("list", { name: "your answers" })).toBeNull();
		expect(view.queryByRole("button", { name: "Send" })).toBeNull();
		const decide = view.getByRole("button", { name: "plan decision" });
		expect(decide.getAttribute("aria-current")).toBe("step");
		expect(decide.getAttribute("class")).toContain("bg-success");
		expect(decide.getAttribute("class")).toContain("border-success");

		await act(async () =>
			fireEvent.click(view.getByRole("checkbox", { name: "Approve" })),
		);

		// Review & send step: highlighted Decision card, grouped answers, and Anything else.
		await click(view, /^Next$/);
		expect(view.queryByText("Approve this plan?")).toBeNull();
		const decisionSummary = view.getByRole("button", {
			name: /Plan decision: Approve\. Change/,
		});
		// The note on the decision shows on its summary, not in Anything else.
		expect(decisionSummary.textContent).toContain("Keep the logo.");
		const answers = view.getByRole("list", { name: "your answers" });
		expect(answers.textContent).toContain("Which pages need it?");
		expect(answers.textContent).toContain("Todos");
		const more = view.getByRole("textbox", { name: "Anything else" });
		expect(more.textContent).not.toContain("Keep the logo.");
		await typeIn(more, "Ship it Friday.");

		// Clicking the highlighted Decision card jumps back to Decide to change it.
		await act(async () => fireEvent.click(decisionSummary));
		expect(view.getByText("Approve this plan?")).toBeTruthy();
		await click(view, "review and send");

		await click(view, "Send");
		const [sent] = testing.posted("/api/conversations/c1/prompt") as {
			body: { text: string };
		}[];
		// The note on the decision follows its line; Anything else comes last.
		const text = sent?.body.text ?? "";
		expect(text).toStartWith("Approve: wrap the header");
		expect(text.indexOf("Keep the logo.")).toBeLessThan(
			text.indexOf("> **Which pages need it?**"),
		);
		expect(text).toEndWith("> **Anything else?**\n\nShip it Friday.");
	});

	it("sends answers and a note without approving when Approve is left unchecked", async () => {
		const view = await testing.openConversations([
			asked(
				"## 📝 Plan: wrap the header\n\n**Goal:** The header overflows.\n\n1. Which pages need it?\n   - (a) Todos (chosen)\n   - (b) Tasks",
			),
		]);
		await waitFor(() => view.getByRole("button", { name: "plan decision" }));
		await click(view, "plan decision");
		expect(view.queryByRole("button", { name: "Not yet" })).toBeNull();
		const approve = view.getByRole("checkbox", {
			name: "Approve",
		}) as HTMLInputElement;
		expect(approve.checked).toBe(false);
		await typeIn(
			view.getByRole("textbox", { name: "Note on the decision" }),
			"Why only todos?",
		);
		expect(approve.checked).toBe(false);
		await click(view, "review and send");
		expect(
			view.getByRole("button", {
				name: /Plan decision: Not approved\. Change/,
			}),
		).toBeTruthy();
		await click(view, "Send");
		const [sent] = testing.posted("/api/conversations/c1/prompt") as {
			body: { text: string };
		}[];
		expect(sent?.body.text).toStartWith("Not yet: wrap the header");
		expect(sent?.body.text).toContain("Why only todos?");
	});

	it("keeps Approve checked when a note is typed after it", async () => {
		const view = await testing.openConversations([
			asked(
				"## 📝 Plan: wrap the header\n\n**Goal:** The header overflows.\n\n1. Which pages need it?\n   - (a) Todos (chosen)\n   - (b) Tasks",
			),
		]);
		await waitFor(() => view.getByRole("button", { name: "plan decision" }));
		await click(view, "plan decision");
		const approve = view.getByRole("checkbox", {
			name: "Approve",
		}) as HTMLInputElement;
		await act(async () => fireEvent.click(approve));
		await typeIn(
			view.getByRole("textbox", { name: "Note on the decision" }),
			"Ship it Friday.",
		);
		expect(approve.checked).toBe(true);
	});

	it("renders the plan decision flat under a hairline in Show all mode with no nested tinted box", async () => {
		const view = await testing.openConversations([
			asked(
				"## 📝 Plan: wrap the header\n\n**Goal:** The header overflows.\n\n1. Which pages need it?\n   - (a) Todos (chosen)\n   - (b) Tasks",
			),
		]);
		await waitFor(() => view.getByRole("button", { name: "Show all" }));
		await click(view, "Show all");

		const decision = view.getByRole("region", { name: "Plan decision" });
		expect(decision.className).toContain("rule-t");
		expect(decision.className).not.toContain("bg-success");
		expect(decision.className).not.toContain("border");
		expect(decision.className).not.toContain("rounded-xl");
	});

	it("shows a lone question as it is, with no steps", async () => {
		const view = await testing.openConversations([
			asked("1. Which pages need it?\n   - (a) Todos\n   - (b) Tasks"),
		]);
		await waitFor(() => view.getByRole("list", { name: "questions" }));

		expect(
			view.queryByRole("navigation", { name: "question steps" }),
		).toBeNull();
		expect(view.queryByRole("button", { name: "Show all" })).toBeNull();
	});
});
