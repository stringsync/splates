import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	act,
	cleanup,
	conversation,
	details,
	fireEvent,
	message,
	newWith,
	snapshot,
	Testing,
	textIn,
	todo,
	typeIn,
	waitFor,
	within,
} from "./testing";

describe("App's composer references", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	const board = {
		todos: [todo({ id: 12, subject: "Retry the upload on a 413", lane: 3 })],
		lanes: [{ id: 3, name: "Uploads" }],
	};

	/**
	 * A new conversation on `on`, its composer's box, a key pressed in
	 * it, the list `#` opens, and the row highlighted there.
	 */
	const opened = async (on = board) => {
		const view = await testing.openConversations([], null, on);
		await newWith(view, "Claude");
		const box = view.getByRole("textbox", { name: "Message input" });
		const list = () => view.getByRole("listbox", { name: "references" });
		return {
			view,
			box,
			key: (name: string) =>
				act(async () => fireEvent.keyDown(box, { key: name })),
			list,
			highlighted: () =>
				list().querySelector("[data-highlighted]")?.textContent,
		};
	};

	it("offers finished tasks by number", async () => {
		testing.finished = [
			{
				key: "77-1760000000000",
				id: 77,
				task: "finished-upload",
				subject: "Finished upload",
				ended: "merged",
				reason: null,
				base: "main",
				commit: "abc1234",
				startedAt: "2026-11-01T00:00:00Z",
				endedAt: "2026-11-01T01:00:00Z",
				conversation: null,
				took: [],
				plan: "## Goal\n\nFinished upload",
			},
		];
		const { view, box } = await opened();
		await typeIn(box, "#77");
		const option = await waitFor(() =>
			view.getByRole("option", { name: /Finished upload/ }),
		);
		await act(async () => fireEvent.click(option));
		await waitFor(() =>
			expect(within(box).getByTitle("[SPLATES TASK #77]")).toBeTruthy(),
		);
	});

	it("offers a queued task a finished task took up, by the start of its number", async () => {
		testing.finished = [
			{
				key: "5-1760000000000",
				id: 5,
				task: "finished-upload",
				subject: "Finished upload",
				ended: "merged",
				reason: null,
				base: "main",
				commit: "abc1234",
				startedAt: "2026-11-01T00:00:00Z",
				endedAt: "2026-11-01T01:00:00Z",
				conversation: null,
				took: [{ id: 1200, subject: "Queued retry" }],
				plan: "## Goal\n\nFinished upload",
			},
		];
		const { view, box } = await opened();
		await typeIn(box, "#12");
		await waitFor(() =>
			expect(view.getByRole("option", { name: /Queued retry/ })).toBeTruthy(),
		);
	});

	it("lists splates's items by category for a #, and writes the one picked as a chip", async () => {
		const { view, box } = await opened();

		await typeIn(box, "#");
		const categories = await waitFor(() =>
			view.getByRole("listbox", { name: "references" }),
		);
		expect(
			within(categories)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["Directives", "Board", "Tasks", "Projects"]);
		await act(async () =>
			fireEvent.click(
				within(categories).getByRole("option", { name: /Board/ }),
			),
		);
		const todos = view.getByRole("listbox", { name: "references" });
		expect(
			within(todos)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["Retry the upload on a 413#12"]);

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		await waitFor(() =>
			expect(within(box).getByTitle("[SPLATES TASK #12]")).toBeTruthy(),
		);
		expect(textIn(box)).toBe("[SPLATES TASK #12] ");
		expect(testing.posted("/api/conversations")).toEqual([]);
	});

	it("reaches Back with the arrow keys in a category, and goes back on Enter", async () => {
		const { view, box } = await opened();
		const key = (name: string) =>
			act(async () => fireEvent.keyDown(box, { key: name }));
		const highlighted = () =>
			view
				.getByRole("listbox", { name: "references" })
				.querySelector("[data-highlighted]")?.textContent;

		await typeIn(box, "#");
		await waitFor(() => view.getByRole("listbox", { name: "references" }));
		await key("ArrowDown");
		await key("Enter");
		expect(highlighted()).toBe("Retry the upload on a 413#12");

		await key("ArrowUp");
		expect(highlighted()).toBe("Back");
		await key("ArrowDown");
		expect(highlighted()).toBe("Retry the upload on a 413#12");
		await key("ArrowDown");
		expect(highlighted()).toBe("Back");

		await key("Enter");
		expect(
			within(view.getByRole("listbox", { name: "references" }))
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["Directives", "Board", "Tasks", "Projects"]);
		expect(textIn(box)).toBe("#");
		expect(testing.posted("/api/conversations")).toEqual([]);
	});

	it("keeps the row the arrow keys are on while the pointer rests on the list", async () => {
		const { box, key, list, highlighted } = await opened({
			todos: [1, 2, 3].map((id) => todo({ id, subject: `Todo ${id}` })),
			lanes: [],
		});
		const point = (subject: string, left: number) =>
			act(async () =>
				fireEvent.mouseMove(
					within(list()).getByRole("option", {
						name: new RegExp(subject),
					}),
					{ clientX: left, clientY: 10 },
				),
			);

		await typeIn(box, "#");
		await waitFor(list);
		await key("ArrowDown");
		await key("Enter");
		expect(highlighted()).toBe("Todo 1#1");

		// Rows scrolling under a pointer that stays put, or only trembles.
		await point("Todo 3", 100);
		await point("Todo 3", 102);
		expect(highlighted()).toBe("Todo 1#1");
		await key("ArrowDown");
		await point("Todo 1", 101);
		expect(highlighted()).toBe("Todo 2#2");

		// A pointer that really moves takes the highlight.
		await point("Todo 3", 120);
		expect(highlighted()).toBe("Todo 3#3");
		await point("Todo 1", 121);
		expect(highlighted()).toBe("Todo 1#1");
	});

	it("keeps the row the arrow keys are on as the board changes", async () => {
		const todos = [1, 2, 3].map((id) => todo({ id, subject: `Todo ${id}` }));
		const { box, key, list, highlighted } = await opened({ todos, lanes: [] });

		await typeIn(box, "#");
		await waitFor(list);
		await key("ArrowDown");
		await key("Enter");
		await key("ArrowDown");
		expect(highlighted()).toBe("Todo 2#2");

		// A todo added above it, as another agent might while the list is open.
		testing.served = snapshot({
			todos: [todo({ id: 4, subject: "Todo 4" }), ...todos],
			lanes: [],
			tasks: [details({ task: "alpha" })],
		});
		await act(async () => testing.stream?.onmessage?.());
		await waitFor(() =>
			expect(
				within(list()).getByRole("option", { name: /Todo 4/ }),
			).toBeTruthy(),
		);
		expect(highlighted()).toBe("Todo 2#2");
		await key("ArrowDown");
		expect(highlighted()).toBe("Todo 3#3");

		await typeIn(box, "#Todo");
		await waitFor(() => expect(highlighted()).toBe("Todo 4#4"));
	});

	it("searches every category for what follows the #", async () => {
		const { view, box } = await opened();

		await typeIn(box, "see #upl");
		const found = await waitFor(() => {
			const el = view.getByRole("listbox", { name: "references" });
			expect(within(el).getAllByRole("option").length).toBeGreaterThan(0);
			return el;
		});
		expect(
			within(found)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["Retry the upload on a 413#12"]);
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		await waitFor(() =>
			expect(within(box).getByTitle("[SPLATES TASK #12]")).toBeTruthy(),
		);
		expect(textIn(box)).toBe("see [SPLATES TASK #12] ");
	});

	it("writes a project picked after a #, and sends it as typed", async () => {
		testing.projects = [
			{
				slug: "shop",
				root: "/Users/me/shop",
				gone: false,
				focused: false,
				conversations: [],
				waiting: 0,
			},
		];
		const { view, box } = await opened();

		await typeIn(box, "match #shop");
		const found = await waitFor(() => {
			const el = view.getByRole("listbox", { name: "references" });
			expect(within(el).getAllByRole("option").length).toBeGreaterThan(0);
			return el;
		});
		expect(
			within(found)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["shop/Users/me/shop"]);
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		await waitFor(() => expect(textIn(box)).toBe("match #shop "));
		expect(within(box).getByRole("button", { name: "shop" })).toBeTruthy();
		testing.reply = conversation({ id: "c9", status: "starting" });
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c9/prompt")).toEqual([
				{ method: "POST", body: { text: "match #shop" } },
			]),
		);
	});

	it("searches current conversation names and writes a UUID chip that opens the conversation", async () => {
		const id = "550e8400-e29b-41d4-a716-446655440000";
		const view = await testing.openConversations([
			conversation({ id: "c1", name: "Current thread" }),
			conversation({ id, name: "Upload investigation", archived: true }),
		]);
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "see #invest");
		const list = await waitFor(() => {
			const el = view.getByRole("listbox", { name: "references" });
			within(el).getByRole("option", { name: /Upload investigation/ });
			return el;
		});
		expect(
			within(list).getByRole("option", { name: /Upload investigation/ })
				.textContent,
		).toContain(id);
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await waitFor(() => expect(textIn(box)).toBe(`see #${id} `));
		const link = within(box).getByRole("link", {
			name: "Upload investigation",
		});
		expect(link.getAttribute("href")).toBe(`#conversations/${id}`);
		await testing.say(
			conversation({ id, name: "Renamed discussion", archived: true }),
		);
		await waitFor(() =>
			expect(
				within(box)
					.getByRole("link", { name: "Renamed discussion" })
					.getAttribute("href"),
			).toBe(`#conversations/${id}`),
		);
		expect(textIn(box)).toBe(`see #${id} `);

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
				{ method: "POST", body: { text: `see #${id}` } },
			]),
		);
		// The link is drawn from the server's copy, in the thread.
		await testing.say(
			conversation({
				id: "c1",
				name: "Current thread",
				messages: [
					{
						...message("user", `see #${id}`),
						id: testing.sentId("c1", `see #${id}`),
					},
				],
			}),
		);
		await waitFor(() =>
			expect(
				view
					.getAllByRole("link", { name: "Renamed discussion" })
					.some((each) => each.getAttribute("href") === `#conversations/${id}`),
			).toBe(true),
		);
	});

	it("runs a conversation's action picked after a #, writing nothing", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Fix login" }),
		]);
		const box = view.getByRole("textbox", {
			name: "Message input",
		});

		await typeIn(box, "#archi");
		await waitFor(() => view.getByRole("listbox", { name: "references" }));
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		expect(testing.posted("/api/conversations/c1/archived")).toEqual([
			{ method: "PUT", body: { archived: true } },
		]);
		// Archived, it goes on to a new conversation, leaving no draft behind.
		await waitFor(() => expect(location.hash).toBe("#conversations/new"));
		expect(localStorage.getItem("splates.draft.c1") ?? "").toBe("");
	});

	it("groups # search results into sections by match type, caps each section, and arrows across sections", async () => {
		const view = await testing.openConversations(
			[
				conversation({ id: "c1", name: "Current thread" }),
				conversation({ id: "c2", name: "Upload investigation" }),
			],
			null,
			{
				todos: [1, 2, 3, 4, 5, 6, 7].map((id) =>
					todo({ id, subject: `Upload item ${id}` }),
				),
				lanes: [],
				tasks: [details({ task: "upload-retry" })],
			},
		);
		const box = view.getByRole("textbox", { name: "Message input" });
		await typeIn(box, "#upload");
		const list = await waitFor(() => {
			const el = view.getByRole("listbox", { name: "references" });
			within(el).getByRole("group", { name: "Board" });
			return el;
		});

		const boardGroup = within(list).getByRole("group", { name: "Board" });
		expect(within(boardGroup).getAllByRole("option")).toHaveLength(5);
		expect(boardGroup.textContent).toContain("5 of 7");

		const taskGroup = within(list).getByRole("group", { name: "Tasks" });
		expect(
			within(taskGroup)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["upload-retryworking"]);

		const conversationGroup = within(list).getByRole("group", {
			name: "Conversations",
		});
		expect(
			within(conversationGroup)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["Upload investigationc2"]);

		for (let i = 0; i < 5; i++) {
			await act(async () => fireEvent.keyDown(box, { key: "ArrowDown" }));
		}
		expect(list.querySelector("[data-highlighted]")?.textContent).toBe(
			"upload-retryworking",
		);
	});

	it("debounces # search while typing and flushes immediately on Enter", async () => {
		const { view, box } = await opened({
			todos: [
				todo({ id: 12, subject: "Retry the upload on a 413" }),
				todo({ id: 120, subject: "Upload metrics" }),
			],
			lanes: [],
		});
		await typeIn(box, "#1");
		const list = await waitFor(() =>
			view.getByRole("listbox", { name: "references" }),
		);
		expect(
			within(list).queryByRole("option", { name: /Retry the upload/ }),
		).toBeNull();

		await typeIn(box, "#12");
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await waitFor(() =>
			expect(within(box).getByTitle("[SPLATES TASK #12]")).toBeTruthy(),
		);
	});
});
