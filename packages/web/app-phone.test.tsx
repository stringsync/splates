import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { SWIPE_PX } from "./phone-swipe";
import {
	act,
	cleanup,
	clickShown,
	conversation,
	details,
	fireEvent,
	message,
	resize,
	Testing,
	todo,
	tool,
	toThread,
	typeIn,
	waitFor,
	within,
} from "./testing";

describe("App on a phone", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
		resize(390, 844);
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
		resize(1024, 768);
	});

	/** The Header conversation as the inbox lists it, summarized. */
	const headerSummary = () => {
		const [, first] = [
			message("user", "fix the header"),
			message("agent", bareReport),
		];
		return conversation({
			id: "c1",
			title: "Header",
			task: "alpha",
			summary: true,
			messages: [message("user", "fix the header"), first as never],
		});
	};

	/** Opens task `name's dialog on the Queue page, as a link to it does. */
	const openTaskAt = async (name: string) => {
		await act(async () => {
			location.hash = `#tasks/${name}`;
			window.dispatchEvent(new HashChangeEvent("hashchange"));
		});
		await waitFor(() =>
			expect(document.querySelector('[role="dialog"]')).not.toBeNull(),
		);
	};

	it("keeps an empty inbox as home and in the menu without the conversation service", async () => {
		const view = await testing.open({ tasks: [] });
		expect(view.getByRole("region", { name: "inbox" })).toBeTruthy();
		await waitFor(() =>
			expect(view.getByText("No conversations yet.")).toBeTruthy(),
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);
		expect(
			view.getByRole("button", { name: "Inbox" }).getAttribute("aria-current"),
		).toBe("page");
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Boards" })),
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Inbox" })),
		);
		expect(view.getByRole("region", { name: "inbox" })).toBeTruthy();
	});

	it("keeps the inbox and menu while loading, then shows its empty state", async () => {
		testing.talk = { agents: [], conversations: [] };
		const release = testing.holdSnapshots();
		const view = testing.render({ tasks: [] });
		expect(view.getByRole("region", { name: "inbox" })).toBeTruthy();
		expect(view.getByRole("status", { name: "Loading inbox" })).toBeTruthy();
		expect(view.queryByText(/No conversations yet/)).toBeNull();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);
		expect(view.getByRole("button", { name: "Inbox" })).toBeTruthy();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Inbox" })),
		);
		await act(async () => release());
		await waitFor(() =>
			expect(
				view.getByText("No conversations yet. Start one below."),
			).toBeTruthy(),
		);
		expect(view.queryByRole("status", { name: "Loading inbox" })).toBeNull();
	});

	const report = [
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
	/** `report` without the words ahead of its questions. */
	const bareReport = report.split("\n").slice(2).join("\n");
	/** Task alpha, asking what `report` asks. */
	const asking = details({
		task: "alpha",
		plan: [
			"# alpha",
			"",
			"## Blocked",
			"",
			"- [ ] 1. Which pages need it?",
			"- [ ] 2. How should a stale todo be shown?",
			"- [ ] 3. Ready to merge?",
		].join("\n"),
	});

	it("shows the board of a task's lane as a chip on its inbox", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", task: "alpha", title: "Fix login" })],
			null,
			{
				tasks: [details({ task: "alpha", lease: "held" })],
				todos: [
					todo({ id: 1, subject: "Fix login", takenBy: "alpha", lane: 1 }),
				],
				lanes: [{ id: 1, name: "Now", board: 2 }],
				boards: [
					{ id: 1, name: "Main", position: 1 },
					{ id: 2, name: "Daily", position: 2 },
				],
			},
		);
		const inbox = view.getByRole("region", { name: "inbox" });

		expect(within(inbox).getByTitle("Board Daily")).toBeTruthy();
		expect(within(inbox).queryByTitle("Board Main")).toBeNull();
	});

	it("lists the agents newest first in its inbox, each saying what it waits on", async () => {
		const view = await testing.openConversations(
			[
				conversation({ id: "c1", title: "Quiet", status: "stopped" }),
				conversation({ id: "c2", title: "Broke", status: "failed" }),
			],
			null,
			// No external agents, which would list as working.
			{ tasks: [] },
		);

		const inbox = view.getByRole("region", { name: "inbox" });
		expect(
			within(inbox)
				.getAllByRole("region")
				.map((group) => group.getAttribute("aria-label")),
		).toEqual(["Conversations"]);
		const waiting = within(inbox).getByRole("region", {
			name: "Conversations",
		});
		expect(waiting.textContent).toContain("Broke");
		expect(waiting.textContent).toContain("Failed");
		// No line atop counts them; the rows' own marks say so.
		const count = /^(\d+|Nothing) waiting on you$/;
		expect(within(inbox).queryByRole("button", { name: count })).toBeNull();
		expect(within(inbox).queryByRole("status", { name: count })).toBeNull();
	});

	/** The inbox with another project, zebra, listed beside this one. */
	const inZebraAndHere = async () => {
		localStorage.clear();
		testing.everywhere = [
			{
				project: "zebra",
				repo: "zebra",
				root: "/code/zebra",
				trunk: "main",
				tasks: [],
				laneNames: [],
				worktreeRoot: "/code/worktrees",
				lanesTaken: {},
				conversations: [
					conversation({
						id: "z1",
						title: "Stripes",
						status: "running",
						createdAt: "2026-10-02T00:00:00.000Z",
					}),
					conversation({
						id: "z2",
						title: "Zebra broke",
						status: "failed",
						createdAt: "2026-10-01T00:00:00.000Z",
					}),
				],
			},
		];
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Mine", status: "running" })],
			null,
			{ tasks: [] },
		);
		const inbox = view.getByRole("region", { name: "inbox" });
		await waitFor(() => within(inbox).getByRole("region", { name: "zebra" }));
		return inbox;
	};

	it("shows every project, the page's own first, each newest first, another's opening on its page", async () => {
		const inbox = await inZebraAndHere();
		expect(
			within(inbox)
				.getAllByRole("region")
				.map((group) => group.getAttribute("aria-label")),
		).toEqual(["wren", "zebra"]);
		const zebra = within(inbox).getByRole("region", { name: "zebra" });
		expect(
			within(zebra)
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual([
			expect.stringContaining("Stripes"),
			expect.stringContaining("Zebra broke"),
		]);
		expect(
			within(zebra).queryByRole("status", { name: "1 waiting on you" }),
		).toBeNull();

		await act(async () =>
			fireEvent.click(
				within(zebra).getByRole("button", { name: /Zebra broke/ }),
			),
		);
		const there = new URL(String(testing.visited[0]));
		expect(there.searchParams.get("project")).toBe("zebra");
		expect(there.hash).toBe("#conversations/z2");
	});

	it("starts a conversation in the page's own project from its +", async () => {
		const inbox = await inZebraAndHere();
		await act(async () =>
			fireEvent.click(
				within(inbox).getByRole("button", {
					name: "New conversation in wren",
				}),
			),
		);
		expect(location.hash).toBe("#conversations/new");
		expect(testing.visited).toEqual([]);
	});

	it("starts a conversation in another project from its +, on its page", async () => {
		const inbox = await inZebraAndHere();
		await act(async () =>
			fireEvent.click(
				within(inbox).getByRole("button", {
					name: "New conversation in zebra",
				}),
			),
		);
		const there = new URL(String(testing.visited[0]));
		expect(there.searchParams.get("project")).toBe("zebra");
		expect(there.hash).toBe("#conversations/new");
	});

	it("folds a project away on its name, as this browser keeps it", async () => {
		const inbox = await inZebraAndHere();
		const zebra = within(inbox).getByRole("region", { name: "zebra" });

		await act(async () =>
			fireEvent.click(within(zebra).getByRole("button", { name: /^zebra/ })),
		);

		expect(within(zebra).queryByRole("button", { name: /Stripes/ })).toBeNull();
		expect(
			JSON.parse(localStorage.getItem("splates.sidebar.collapsed") ?? "[]"),
		).toEqual(["zebra"]);
	});

	it("leaves a task its conversation left, and one at work outside the page, and one asking outside it, to the Tasks page", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c9", task: "delta", archived: true })],
			null,
			{
				tasks: [
					details({ task: "delta", takenBy: "c9" }),
					details({ task: "gamma", lease: "held", activeAt: hoursAgo(2) }),
					details({
						task: "omega",
						activeAt: hoursAgo(2),
						plan: "# omega\n\n## Blocked\n\n- [ ] 1. Which look?\n",
					}),
				],
			},
		);

		const inbox = view.getByRole("region", { name: "inbox" });
		expect(inbox.textContent).not.toContain("delta");
		expect(inbox.textContent).not.toContain("gamma");
		expect(inbox.textContent).not.toContain("omega");
		expect(
			within(inbox).queryByRole("region", { name: "Conversations" }),
		).toBeNull();
	});

	it("nests a subagent under the agent it reports to, which is answered for it", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "orch", title: "Orchestrator", status: "idle" })],
			null,
			{
				tasks: [
					details({
						task: "sub",
						caller: "orch",
						activeAt: "2026-10-11T10:00:00.000Z",
						plan: "# sub\n\n## Blocked\n\n- [ ] 1. Which look?\n",
					}),
				],
			},
		);

		const waiting = within(
			view.getByRole("region", { name: "inbox" }),
		).getByRole("region", { name: "Conversations" });
		expect(within(waiting).getByRole("heading").textContent).toBe(
			"Conversations · 1",
		);
		// Its task is the Tasks page's: its wait shows on the one it reports to.
		const [orchestrator, ...others] = within(waiting).getAllByRole("button");
		expect(orchestrator?.title).toContain("sub: Which look?");
		expect(others.map((button) => button.getAttribute("aria-label"))).toEqual([
			"Conversation actions",
		]);

		await openTaskAt("sub");
		const note = view.getByRole("note", { name: "subagent" });
		expect(note.textContent).toContain("A subagent of Orchestrator");
		await act(async () =>
			fireEvent.click(
				within(note).getByRole("button", { name: "Orchestrator" }),
			),
		);

		expect(location.hash).toBe("#conversations/orch");
	});

	it("names a subagent's parent, its task, and the type and model it was started on", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "orch",
					name: "Worker protocol",
					status: "running",
					task: "worker-protocol",
					messages: [
						message(
							"agent",
							tool({
								id: "agent1",
								title: "Map the cards",
								kind: "think",
								subagent: { type: "Explore", model: "haiku" },
							}),
							tool({
								id: "add1",
								command: "splates add sub --goal 'Map them'",
								parent: "agent1",
							}),
						),
					],
				}),
			],
			null,
			{ tasks: [details({ task: "sub", caller: "orch" })] },
		);

		await openTaskAt("sub");
		const note = view.getByRole("note", { name: "subagent" });
		expect(note.textContent).toContain(
			"A subagent of Worker protocol on worker-protocol, which it reports to.",
		);
		expect(
			within(note).getByText("Map the cards · Explore · haiku"),
		).toBeTruthy();
	});

	it("renames, marks unread and archives a conversation from its inbox action button", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Fix login", status: "stopped" })],
			null,
			{ tasks: [] },
		);
		const inbox = view.getByRole("region", { name: "inbox" });
		const actions = async (name: string) => {
			const row = within(inbox).getByRole("button", { name: RegExp(name) });
			const controls = within(row.parentElement as HTMLElement);
			await act(async () =>
				fireEvent.click(
					controls.getByRole("button", { name: "Conversation actions" }),
				),
			);
			return view.getByRole("dialog", { name });
		};

		let menu = await actions("Fix login");
		// The action button opens the sheet without opening the conversation.
		expect(location.hash).not.toBe("#conversations/c1");
		await act(async () =>
			fireEvent.click(within(menu).getByRole("button", { name: "Rename" })),
		);
		const box = within(menu).getByRole("textbox", {
			name: "Rename Fix login",
		});
		await act(async () =>
			fireEvent.change(box, { target: { value: "Login" } }),
		);
		await act(async () =>
			fireEvent.click(within(menu).getByRole("button", { name: "Save" })),
		);
		expect(testing.posted("/api/conversations/c1/name")).toEqual([
			{ method: "PUT", body: { name: "Login" } },
		]);
		// Pending until the server streams it back.
		expect(
			within(inbox).getByRole("button", { name: /Fix login/ }),
		).toBeTruthy();
		await testing.say(
			conversation({
				id: "c1",
				title: "Fix login",
				name: "Login",
				status: "stopped",
			}),
		);
		expect(
			within(inbox).getByRole("button", { name: /Login/ }).textContent,
		).toStartWith("Login");

		menu = await actions("Login");
		await act(async () =>
			fireEvent.click(
				within(menu).getByRole("button", { name: "Mark as unread" }),
			),
		);
		expect(testing.posted("/api/conversations/c1/unread")).toEqual([
			{ method: "PUT", body: { unread: true } },
		]);

		await testing.say(
			conversation({
				id: "c1",
				title: "Fix login",
				name: "Login",
				status: "stopped",
				unread: true,
			}),
		);
		menu = await actions("Login");
		// Marked unread already, so it offers that no more.
		expect(
			within(menu).queryByRole("button", { name: "Mark as unread" }),
		).toBeNull();
		await act(async () =>
			fireEvent.click(within(menu).getByRole("button", { name: "Archive" })),
		);
		expect(testing.posted("/api/conversations/c1/archived")).toEqual([
			{ method: "PUT", body: { archived: true } },
		]);
		// Held until the server files it.
		expect(within(inbox).queryByRole("button", { name: /Login/ })).toBeTruthy();
		await testing.say(
			conversation({
				id: "c1",
				title: "Fix login",
				name: "Login",
				status: "stopped",
				unread: true,
				archived: true,
			}),
		);
		expect(within(inbox).queryByRole("button", { name: /Login/ })).toBeNull();
	});

	it("opens a conversation tapped with a little diagonal finger drift", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Fix login", status: "stopped" })],
			null,
			{ tasks: [] },
		);
		const row = view.getByRole("button", { name: /Fix login/ });

		await act(async () => {
			fireEvent.pointerDown(row, { clientX: 300, clientY: 100 });
			fireEvent.pointerMove(row, { clientX: 288, clientY: 112 });
			fireEvent.pointerUp(row, { clientX: 288, clientY: 112 });
			fireEvent.click(row);
		});

		expect(location.hash).toBe("#conversations/c1");
	});

	it("keeps inbox swipes from archiving and confirms archiving a running conversation from its sheet", async () => {
		const view = await testing.openConversations(
			[
				conversation({ id: "c1", title: "Fix login", status: "stopped" }),
				conversation({ id: "c2", title: "Add search", status: "running" }),
			],
			null,
			{ tasks: [] },
		);
		const inbox = view.getByRole("region", { name: "inbox" });
		const swipe = async (name: RegExp) => {
			const row = within(inbox).getByRole("button", { name });
			await act(async () => {
				fireEvent.pointerDown(row, { clientX: 300, clientY: 100 });
				fireEvent.pointerMove(row, { clientX: 40, clientY: 104 });
				fireEvent.pointerUp(row, { clientX: 40, clientY: 104 });
			});
		};
		await swipe(/Fix login/);
		await swipe(/Add search/);
		expect(testing.posted("/api/conversations/c1/archived")).toEqual([]);
		expect(testing.posted("/api/conversations/c2/archived")).toEqual([]);
		expect(view.queryByRole("dialog")).toBeNull();

		const row = within(inbox).getByRole("button", { name: /Add search/ });
		await act(async () =>
			fireEvent.click(
				within(row.parentElement as HTMLElement).getByRole("button", {
					name: "Conversation actions",
				}),
			),
		);
		const menu = view.getByRole("dialog", { name: "Add search" });
		await act(async () =>
			fireEvent.click(within(menu).getByRole("button", { name: "Archive" })),
		);
		const confirm = view.getByRole("dialog", { name: "Archive Add search?" });
		expect(testing.posted("/api/conversations/c2/archived")).toEqual([]);
		await act(async () =>
			fireEvent.click(within(confirm).getByRole("button", { name: "Archive" })),
		);
		expect(testing.posted("/api/conversations/c2/archived")).toEqual([
			{ method: "PUT", body: { archived: true } },
		]);
	});

	it("archives an open conversation swiped left from the right edge, landing in the inbox without an undo", async () => {
		const view = await testing.openConversations(
			[
				conversation({ id: "c1", title: "Fix login", status: "stopped" }),
				conversation({ id: "c2", title: "Add search", status: "stopped" }),
			],
			"c1",
			{ tasks: [] },
		);
		const edge = await view.findByTestId("edge-swipe");
		const swipe = async (by: number) => {
			await act(async () => {
				fireEvent.pointerDown(edge, { clientX: 380, clientY: 300 });
				fireEvent.pointerMove(edge, { clientX: 380 - by, clientY: 304 });
				fireEvent.pointerUp(edge, { clientX: 380 - by, clientY: 304 });
			});
		};

		await swipe(SWIPE_PX - 20);
		expect(testing.posted("/api/conversations/c1/archived")).toEqual([]);

		await swipe(SWIPE_PX + 20);
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/archived")).toEqual([
				{ method: "PUT", body: { archived: true } },
			]),
		);
		await waitFor(() =>
			expect(view.getByRole("region", { name: "inbox" })).toBeTruthy(),
		);
		expect(view.queryByRole("button", { name: /Undo/ })).toBeNull();
		expect(view.queryByText("Archived Fix login")).toBeNull();
	});

	it("archives from the right edge when the browser cancels a pull that was already far enough, and not a short one", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Fix login", status: "stopped" })],
			"c1",
			{ tasks: [] },
		);
		const edge = await view.findByTestId("edge-swipe");
		const cancelled = async (by: number) => {
			await act(async () => {
				fireEvent.pointerDown(edge, { clientX: 380, clientY: 300 });
				fireEvent.pointerMove(edge, { clientX: 380 - by, clientY: 304 });
				fireEvent.pointerCancel(edge);
			});
		};

		await cancelled(SWIPE_PX - 20);
		expect(testing.posted("/api/conversations/c1/archived")).toEqual([]);

		await cancelled(SWIPE_PX + 20);
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/archived")).toEqual([
				{ method: "PUT", body: { archived: true } },
			]),
		);
		await waitFor(() =>
			expect(view.getByRole("region", { name: "inbox" })).toBeTruthy(),
		);
	});

	it("has no composer along the inbox's bottom, the pen starting a conversation", async () => {
		const view = await testing.openConversations([], null);

		expect(
			view.queryByRole("textbox", { name: "Start a conversation" }),
		).toBeNull();
	});

	it("starts a new conversation from the pen atop any other page", async () => {
		const view = await testing.openConversations([], null);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);
		const drawer = await waitFor(() =>
			view.getByRole("dialog", { name: "Pages" }),
		);
		await act(async () =>
			fireEvent.click(within(drawer).getByRole("button", { name: /Stats/ })),
		);
		expect(location.hash).toBe("#stats");

		await act(async () =>
			fireEvent.click(
				await waitFor(() =>
					view.getByRole("button", { name: "New conversation" }),
				),
			),
		);

		expect(location.hash).toBe("#conversations/new");
		expect(view.getByRole("region", { name: "new conversation" })).toBeTruthy();
	});

	it("goes between the project's pages from the menu without destination chips, back going home", async () => {
		const view = await testing.openConversations([], null);
		const length = history.length;
		const openPage = async (name: string) => {
			await act(async () =>
				fireEvent.click(view.getByRole("button", { name: "Open menu" })),
			);
			const drawer = await view.findByRole("dialog", { name: "Pages" });
			await act(async () =>
				fireEvent.click(within(drawer).getByRole("button", { name })),
			);
		};
		expect(view.queryByRole("navigation", { name: "pages" })).toBeNull();
		await openPage("Boards");
		await openPage("Creds");
		expect(location.hash).toBe("#creds");
		await openPage("Autopick");
		expect(location.hash).toBe("#auto-pick");

		expect(history.length).toBe(length + 1);

		await act(
			() =>
				new Promise<void>((resolve) => {
					addEventListener("popstate", () => resolve(), { once: true });
					history.back();
				}),
		);
		expect(location.hash).toBe("#conversations");
	});

	it("goes back to the inbox from any page the menu opened, however many it opened", async () => {
		const view = await testing.openConversations([], null);
		const length = history.length;
		const pick = async (name: RegExp) => {
			await act(async () =>
				fireEvent.click(view.getByRole("button", { name: "Open menu" })),
			);
			const drawer = await waitFor(() =>
				view.getByRole("dialog", { name: "Pages" }),
			);
			await act(async () =>
				fireEvent.click(within(drawer).getByRole("button", { name })),
			);
		};
		await pick(/Stats/);
		await pick(/Stats/);
		await pick(/Creds/);

		expect(location.hash).toBe("#creds");
		expect(history.length).toBe(length + 1);
		await act(
			() =>
				new Promise<void>((resolve) => {
					addEventListener("popstate", () => resolve(), { once: true });
					history.back();
				}),
		);
		expect(location.hash).toBe("#conversations");
		expect(view.getByRole("region", { name: "inbox" })).toBeTruthy();
	});

	it("answers questions one at a time, in a sheet the bar above the composer opens", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [
					message("user", "fix the header"),
					message("agent", bareReport),
				],
			}),
		]);
		await toThread(view);

		// In the thread, a line in place of the card.
		expect(view.queryByRole("list", { name: "questions" })).toBeNull();
		const bar = await waitFor(() =>
			within(
				view.getByRole("complementary", { name: "Waiting on you" }),
			).getByRole("button", { name: /3 questions for you/ }),
		);
		await act(async () => fireEvent.click(bar));
		const sheet = await waitFor(() =>
			view.getByRole("dialog", { name: "3 questions for you" }),
		);
		const shown = () =>
			within(sheet)
				.getAllByRole("listitem")
				.map((card) => card.getAttribute("aria-label"));
		expect(shown()).toEqual(["question 1"]);
		const nav = within(sheet).getByRole("navigation", {
			name: "question steps",
		});
		expect(
			within(nav)
				.getAllByRole("button", { name: /^question / })
				.map((step) => step.textContent),
		).toEqual(["1", "2", "3"]);
		expect(
			within(nav)
				.getByRole("button", { name: /^question 1,/ })
				.getAttribute("aria-current"),
		).toBe("step");
		// What else to say waits for a screen of its own, opened when asked.
		expect(
			within(sheet).queryByRole("textbox", { name: "Anything else" }),
		).toBeNull();
		expect(within(sheet).queryByRole("button", { name: "Back" })).toBeNull();
		const button = (name: string | RegExp) =>
			within(sheet).getByRole("button", { name });

		// A pick, of one or all that apply, leaves it to Next to go on.
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: /Todos/ })),
		);
		expect(shown()).toEqual(["question 1"]);
		await act(async () => fireEvent.click(button("Next")));
		expect(shown()).toEqual(["question 2"]);
		await act(async () => {
			jest.useFakeTimers();
			try {
				fireEvent.click(
					within(sheet).getByRole("button", { name: /A muted card/ }),
				);
				jest.advanceTimersByTime(400);
			} finally {
				jest.useRealTimers();
			}
		});
		expect(shown()).toEqual(["question 2"]);
		expect(within(sheet).queryByRole("button", { name: "Send" })).toBeNull();
		await act(async () => fireEvent.click(button("Next")));
		expect(shown()).toEqual(["question 3"]);

		await act(async () => fireEvent.click(button("Back")));
		expect(shown()).toEqual(["question 2"]);
		await act(async () => fireEvent.click(button("Next")));

		// The last question goes on to what else to say, where Send is.
		expect(shown()).toEqual(["question 3"]);
		expect(button("Next")).toBeTruthy();
		expect(within(sheet).queryByRole("button", { name: "Send" })).toBeNull();
		expect(
			within(sheet).queryByRole("textbox", { name: "Anything else" }),
		).toBeNull();
		await act(async () => fireEvent.click(button("Next")));

		// Its screen: what else to say, each question a tap back, and Send.
		expect(within(sheet).queryByRole("list", { name: "questions" })).toBeNull();
		expect(
			within(sheet).getByRole("textbox", { name: "Anything else" }),
		).toBeTruthy();
		expect(button("Send")).toBeTruthy();
		const answers = within(sheet).getByRole("list", { name: "your answers" });
		expect(within(answers).getAllByLabelText("answered")).toHaveLength(2);
		await act(async () =>
			fireEvent.click(within(answers).getAllByRole("button")[0] as HTMLElement),
		);
		expect(shown()).toEqual(["question 1"]);
	});

	it("keeps a question sheet's Send off until the reply holds something, as on a desktop", async () => {
		const asked = "1. Which pages need it?\n   - (a) Todos\n   - (b) Tasks";
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [message("user", "fix the header"), message("agent", asked)],
			}),
		]);
		await toThread(view);
		await clickShown(() =>
			within(
				view.getByRole("complementary", { name: "Waiting on you" }),
			).getByRole("button", { name: /for you/ }),
		);
		const sheet = await waitFor(() => view.getByRole("dialog"));
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		const send = within(sheet).getByRole("button", {
			name: "Send",
		}) as HTMLButtonElement;

		expect(send.disabled).toBe(true);
		await act(async () => fireEvent.click(send));
		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([]);

		await typeIn(
			within(sheet).getByRole("textbox", { name: "Anything else" }),
			"Only the todos.",
		);
		expect(send.disabled).toBe(false);
	});

	it("leaves the bar above the composer out while the card's own line is in sight", async () => {
		const real = globalThis.IntersectionObserver;
		// The one line in the thread, as the observer last watched it.
		let watched: ((ratio: number) => void) | null = null;
		globalThis.IntersectionObserver = class {
			constructor(private readonly callback: IntersectionObserverCallback) {}
			observe(target: Element) {
				watched = (ratio) =>
					this.callback(
						[{ target, intersectionRatio: ratio } as IntersectionObserverEntry],
						{} as IntersectionObserver,
					);
			}
			disconnect() {}
		} as unknown as typeof IntersectionObserver;
		const scroll = (ratio: number) => act(async () => watched?.(ratio));
		try {
			const view = await testing.openConversations([
				conversation({
					title: "Header",
					messages: [
						message("user", "fix the header"),
						message("agent", bareReport),
					],
				}),
			]);
			await toThread(view);
			const bar = () =>
				view.queryByRole("complementary", { name: "Waiting on you" });
			await waitFor(() => expect(bar()).toBeTruthy());

			await scroll(1);
			expect(bar()).toBeNull();
			// The line reads as the bar did, so either is the same tap.
			expect(
				view.getByRole("button", { name: /3 questions for you\s*Answer/ }),
			).toBeTruthy();

			await scroll(0.2);
			expect(bar()).toBeTruthy();
		} finally {
			globalThis.IntersectionObserver = real;
		}
	});

	it("goes on from a typed answer to the next question's field, keeping the keyboard up", async () => {
		const media = window.matchMedia;
		window.matchMedia = (query) =>
			query === "(pointer: coarse)"
				? ({
						matches: true,
						addEventListener: () => {},
						removeEventListener: () => {},
					} as unknown as MediaQueryList)
				: media.call(window, query);
		try {
			const view = await testing.openConversations([
				conversation({
					title: "Header",
					messages: [
						message("user", "fix the header"),
						message(
							"agent",
							"1. What looks wrong at 390px?\n2. What else should change?",
						),
					],
				}),
			]);
			await toThread(view);
			await clickShown(() =>
				within(
					view.getByRole("complementary", { name: "Waiting on you" }),
				).getByRole("button", { name: /2 questions for you/ }),
			);
			const sheet = await waitFor(() =>
				view.getByRole("dialog", { name: "2 questions for you" }),
			);
			const first = within(sheet).getByRole("textbox", { name: "Answer to 1" });
			await act(async () => first.focus());

			await act(async () => fireEvent.keyDown(first, { key: "Enter" }));

			const second = within(sheet).getByRole("textbox", {
				name: "Answer to 2",
			});
			expect(document.activeElement === second).toBe(true);

			// From the last question, Enter goes on to what else to say.
			await act(async () => fireEvent.keyDown(second, { key: "Enter" }));
			expect(document.activeElement === second).toBe(false);
			expect(
				within(sheet).getByRole("textbox", { name: "Anything else" }),
			).toBeTruthy();
		} finally {
			window.matchMedia = media;
		}
	});

	it("keeps the field typed in above the keyboard as it comes up after the focus", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [
					message("user", "fix the header"),
					message("agent", "1. What looks wrong at 390px?"),
				],
			}),
		]);
		await toThread(view);
		await clickShown(() =>
			within(
				view.getByRole("complementary", { name: "Waiting on you" }),
			).getByRole("button", { name: /1 question for you/ }),
		);
		const sheet = await waitFor(() =>
			view.getByRole("dialog", { name: "1 question for you" }),
		);
		const body = sheet.querySelector("[data-sheet]") as HTMLElement;
		const field = within(sheet).getByRole("textbox", { name: "Answer to 1" });
		// The sheet ends where the window does; the field sits well down it.
		body.getBoundingClientRect = () =>
			DOMRect.fromRect({ x: 0, y: 56, width: 390, height: innerHeight - 56 });
		const foot = innerHeight - 100;
		field.getBoundingClientRect = () =>
			DOMRect.fromRect({ x: 0, y: foot - 40, width: 390, height: 40 });
		// The sheet focuses it as it opens, before the keyboard is up.
		await act(async () => field.focus());
		await act(() => new Promise((done) => requestAnimationFrame(done)));
		const from = body.scrollTop;

		// The keyboard comes up only once the field has the focus.
		const shown = innerHeight - 300;
		await act(async () => resize(390, shown));

		await waitFor(() =>
			expect(body.scrollTop).toBe(from + foot - (shown - 12)),
		);
	});

	it("keeps the field typed in above the keyboard as it grows a line with no input event", async () => {
		// The field's resizes, fired by hand, as the page has no layout to make.
		const watchers = new Set<() => void>();
		const real = globalThis.ResizeObserver;
		globalThis.ResizeObserver = class {
			private readonly fire: () => void;
			constructor(changed: ResizeObserverCallback) {
				this.fire = () => changed([], this as unknown as ResizeObserver);
			}
			observe() {
				watchers.add(this.fire);
			}
			unobserve() {}
			disconnect() {
				watchers.delete(this.fire);
			}
		} as unknown as typeof ResizeObserver;
		try {
			const view = await testing.openConversations([
				conversation({
					title: "Header",
					messages: [
						message("user", "fix the header"),
						message("agent", "1. What looks wrong at 390px?"),
					],
				}),
			]);
			await toThread(view);
			await clickShown(() =>
				within(
					view.getByRole("complementary", { name: "Waiting on you" }),
				).getByRole("button", { name: /1 question for you/ }),
			);
			const sheet = await waitFor(() =>
				view.getByRole("dialog", { name: "1 question for you" }),
			);
			const body = sheet.querySelector("[data-sheet]") as HTMLElement;
			const field = within(sheet).getByRole("textbox", {
				name: "Answer to 1",
			});
			// The keyboard is up, and the field ends just above the sheet's foot.
			const end = innerHeight;
			body.getBoundingClientRect = () =>
				DOMRect.fromRect({ x: 0, y: 56, width: 390, height: end - 56 });
			let foot = end - 20;
			field.getBoundingClientRect = () =>
				DOMRect.fromRect({ x: 0, y: foot - 40, width: 390, height: 40 });
			await act(async () => field.focus());
			await act(() => new Promise((done) => requestAnimationFrame(done)));
			const from = body.scrollTop;

			// A new line, laid out by the editor itself, takes it under the foot.
			foot = end + 24;
			await act(async () => {
				for (const fire of watchers) {
					fire();
				}
			});

			await waitFor(() => expect(body.scrollTop).toBe(from + 24 + 12));
		} finally {
			globalThis.ResizeObserver = real;
		}
	});

	it("counts nothing on a sheet of one question, sending from it", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [
					message("user", "fix the header"),
					message("agent", "1. Which pages need it?\n   - [a] Todos"),
				],
			}),
		]);
		await toThread(view);

		await clickShown(() =>
			within(
				view.getByRole("complementary", { name: "Waiting on you" }),
			).getByRole("button", { name: /1 question for you/ }),
		);
		const sheet = await waitFor(() =>
			view.getByRole("dialog", { name: "1 question for you" }),
		);
		expect(sheet.textContent).not.toContain("of 1");
		expect(sheet.textContent).not.toContain("answered");

		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		expect(within(sheet).getByRole("button", { name: "Send" })).toBeTruthy();
	});

	it("asks a plan sheet's approval as an ordinary question, sent with Send, with no Approved checkbox", async () => {
		const plan = [
			"## 📝 Plan: rename the Stop button",
			"",
			"**Goal:** The label says Stop when it pauses.",
			"**After:** The button says Pause.",
			"",
			"1. Do you approve renaming the Stop button?",
			"   - (a) Yes, approve it",
			"   - (b) No",
		].join("\n");
		const view = await testing.openConversations([
			conversation({
				title: "Header",
				messages: [message("user", "rename Stop"), message("agent", plan)],
			}),
		]);
		await toThread(view);

		await clickShown(() =>
			within(
				view.getByRole("complementary", { name: "Waiting on you" }),
			).getByRole("button", { name: /A plan for you/ }),
		);
		const sheet = await waitFor(() =>
			view.getByRole("dialog", { name: "A plan for you" }),
		);
		// The plan is a page of its own; the approval question follows it.
		expect(
			within(sheet).queryByText("Do you approve renaming the Stop button?"),
		).toBeNull();
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		expect(
			within(sheet).getByText("Do you approve renaming the Stop button?"),
		).toBeTruthy();
		expect(
			within(sheet).queryByRole("checkbox", { name: "Approved" }),
		).toBeNull();

		await act(async () =>
			fireEvent.click(
				within(sheet).getByRole("button", { name: /Yes, approve it/ }),
			),
		);
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		const send = within(sheet).getByRole("button", {
			name: "Send",
		}) as HTMLButtonElement;
		expect(send.disabled).toBe(false);
		expect(send.className).not.toContain("bg-success");
		await act(async () => fireEvent.click(send));
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(1),
		);
		await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
	});

	it("steps a plan sheet through Decide then Review & send with desktop step pills, disabled Send, and undo-decision behavior", async () => {
		const plan = [
			"## 📝 Plan: retry uploads",
			"",
			"**Goal:** Retry failed uploads once.",
		].join("\n");
		const view = await testing.openConversations([
			conversation({
				title: "Uploads",
				messages: [message("user", "retry uploads"), message("agent", plan)],
			}),
		]);
		await toThread(view);

		await clickShown(() =>
			within(
				view.getByRole("complementary", { name: "Waiting on you" }),
			).getByRole("button", { name: /A plan for you/ }),
		);
		const sheet = await waitFor(() =>
			view.getByRole("dialog", { name: "A plan for you" }),
		);
		const header = sheet.querySelector("header");
		expect(header?.textContent).toContain("Awaiting approval");
		expect(sheet.querySelector("[data-card]")?.textContent).not.toContain(
			"Awaiting approval",
		);
		// Uses the desktop step pill bar without desktop's Show all button.
		const steps = within(sheet).getByRole("navigation", {
			name: "question steps",
		});
		// The plan sits alone on the first page, ahead of Decide.
		expect(
			within(steps)
				.getByRole("button", { name: "plan" })
				.getAttribute("aria-current"),
		).toBe("step");
		expect(
			within(sheet).queryByRole("textbox", { name: "Note on the decision" }),
		).toBeNull();
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		expect(
			within(steps)
				.getByRole("button", { name: "plan decision" })
				.getAttribute("aria-current"),
		).toBe("step");
		expect(
			within(steps).getByRole("button", { name: "review and send" }),
		).toBeTruthy();
		expect(
			within(steps).queryByRole("button", { name: "Show all" }),
		).toBeNull();
		// Decide step takes a note on the decision under its choices.
		expect(
			within(sheet).getByRole("textbox", { name: "Note on the decision" }),
		).toBeTruthy();

		// Jumping to Review with nothing checked and no note keeps pinned Send disabled.
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		const send = within(sheet).getByRole("button", {
			name: "Send",
		}) as HTMLButtonElement;
		expect(send.closest("[data-pinned]")).not.toBeNull();
		expect(send.className).not.toContain("bg-black");
		expect(send.disabled).toBe(true);
		await act(async () => fireEvent.click(send));
		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([]);

		// Tap the decision summary card to return to Decide, check Approve, then Review.
		await act(async () =>
			fireEvent.click(
				within(sheet).getByRole("button", {
					name: /Plan decision: Not approved\. Change/,
				}),
			),
		);
		const approve = within(sheet).getByRole("checkbox", {
			name: "Approve",
		}) as HTMLInputElement;
		await act(async () => fireEvent.click(approve));
		expect(approve.checked).toBe(true);
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		expect(
			within(sheet).getByRole("button", {
				name: /Plan decision: Approve\. Change/,
			}),
		).toBeTruthy();
		expect(
			(within(sheet).getByRole("button", { name: "Send" }) as HTMLButtonElement)
				.disabled,
		).toBe(false);

		// Clicking Change and unchecking Approve turns Send back off when the reply is empty.
		await act(async () =>
			fireEvent.click(
				within(sheet).getByRole("button", {
					name: /Plan decision: Approve\. Change/,
				}),
			),
		);
		const approveAgain = within(sheet).getByRole("checkbox", {
			name: "Approve",
		}) as HTMLInputElement;
		await act(async () => fireEvent.click(approveAgain));
		expect(approveAgain.checked).toBe(false);
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		const sendAfterUndo = within(sheet).getByRole("button", {
			name: "Send",
		}) as HTMLButtonElement;
		expect(sendAfterUndo.disabled).toBe(true);
		await act(async () => fireEvent.click(sendAfterUndo));
		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([]);
	});

	it("closes a question sheet on Send even when the agent is running and queues the reply", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Header",
					status: "running",
					taking: "queue",
					messages: [
						message("user", "fix the header"),
						{
							...message(
								"agent",
								"1. Keep the old endpoint?\n   - (a) Yes (chosen)\n   - (b) No",
							),
							parts: [
								{
									type: "text",
									text: "1. Keep the old endpoint?\n   - (a) Yes (chosen)\n   - (b) No",
								},
								...message("agent", tool({ id: "t1", command: "ls" })).parts,
							],
						},
					],
				}),
			],
			"c1",
		);
		await clickShown(() =>
			within(
				view.getByRole("complementary", { name: "Waiting on you" }),
			).getByRole("button", { name: /1 question for you/ }),
		);
		const sheet = await waitFor(() =>
			view.getByRole("dialog", { name: "1 question for you" }),
		);
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Send" })),
		);

		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(1),
		);
		await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
	});

	it("closes a plan sheet on Send even when the agent is running and queues the reply", async () => {
		const plan = [
			"## 📝 Plan: retry uploads",
			"",
			"**Goal:** Retry failed uploads once.",
		].join("\n");
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Uploads",
					status: "running",
					taking: "queue",
					messages: [
						message("user", "retry uploads"),
						{
							...message("agent", plan),
							parts: [
								{ type: "text", text: plan },
								...message("agent", tool({ id: "t1", command: "ls" })).parts,
							],
						},
					],
				}),
			],
			"c1",
		);
		await clickShown(() =>
			within(
				view.getByRole("complementary", { name: "Waiting on you" }),
			).getByRole("button", { name: /A plan for you/ }),
		);
		const sheet = await waitFor(() =>
			view.getByRole("dialog", { name: "A plan for you" }),
		);
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("checkbox", { name: "Approve" })),
		);
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Next" })),
		);
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Send" })),
		);

		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(1),
		);
		await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
	});

	it("leaves a sheet closed when the inbox opens a message with words beside its questions", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Header",
					task: "alpha",
					messages: [
						message("user", "fix the header"),
						message("agent", report),
					],
				}),
			],
			null,
			{ tasks: [asking] },
		);

		await act(async () =>
			fireEvent.click(
				within(view.getByRole("region", { name: "Conversations" })).getByRole(
					"button",
					{ name: /alpha/ },
				),
			),
		);

		await waitFor(() => expect(location.hash).toBe("#conversations/c1"));
		await waitFor(() =>
			expect(view.getByText("The header wraps now.")).toBeTruthy(),
		);
		expect(view.queryByRole("dialog")).toBeNull();
	});

	it("closes a sheet the inbox opened onto the conversation behind it", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Header",
					task: "alpha",
					messages: [
						message("user", "fix the header"),
						message("agent", bareReport),
					],
				}),
			],
			null,
			{ tasks: [asking] },
		);

		await act(async () =>
			fireEvent.click(
				within(view.getByRole("region", { name: "Conversations" })).getByRole(
					"button",
					{ name: /alpha/ },
				),
			),
		);
		const sheet = await waitFor(() =>
			view.getByRole("dialog", { name: "3 questions for you" }),
		);
		expect(
			within(sheet).queryByRole("button", { name: "Conversation" }),
		).toBeNull();
		await act(async () =>
			fireEvent.click(within(sheet).getByRole("button", { name: "Close" })),
		);

		await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
		expect(location.hash).toBe("#conversations/c1");
		expect(view.getByText("fix the header")).toBeTruthy();
	});

	it("keeps open the sheet the inbox opened as the conversation is read whole", async () => {
		const summary = headerSummary();
		// Read whole, the agent's message gains the tool calls a summary drops.
		const [call] = message("agent", tool({ id: "t1", command: "ls" })).parts;
		testing.wholes.c1 = {
			...summary,
			summary: undefined,
			messages: summary.messages.map((each, at) =>
				at === 1 ? { ...each, parts: [call as never, ...each.parts] } : each,
			),
		};
		const view = await testing.openConversations([summary], null, {
			tasks: [asking],
		});

		await act(async () =>
			fireEvent.click(
				within(view.getByRole("region", { name: "Conversations" })).getByRole(
					"button",
					{ name: /alpha/ },
				),
			),
		);
		await waitFor(() =>
			view.getByRole("dialog", { name: "3 questions for you" }),
		);
		await waitFor(() => expect(view.getByText("Worked")).toBeTruthy());
		expect(
			view.getByRole("dialog", { name: "3 questions for you" }),
		).toBeTruthy();
	});

	it("counts on its header's way back the other agents waiting on you", async () => {
		const view = await testing.openConversations([
			conversation({
				id: "c1",
				title: "Broke",
				status: "failed",
				createdAt: "2026-10-11T10:02:00.000Z",
			}),
			conversation({
				id: "c2",
				title: "Also broke",
				status: "failed",
				createdAt: "2026-10-11T10:01:00.000Z",
			}),
		]);
		expect(location.hash).toBe("#conversations/c1");
		view.getByRole("status", { name: "1 waiting on you" });
		expect(view.queryByRole("button", { name: /^Next waiting/ })).toBeNull();

		await act(async () =>
			fireEvent.click(
				view.getByRole("button", { name: "Back to conversations" }),
			),
		);

		expect(location.hash).toBe("#conversations");
	});

	it("counts the agents waiting on you on any other page's menu, which leads to the inbox", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Broke",
					status: "failed",
					createdAt: "2026-10-11T10:02:00.000Z",
				}),
				conversation({
					id: "c2",
					title: "Also broke",
					status: "failed",
					createdAt: "2026-10-11T10:01:00.000Z",
				}),
			],
			null,
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);
		const drawer = await waitFor(() =>
			view.getByRole("dialog", { name: "Pages" }),
		);
		await act(async () =>
			fireEvent.click(within(drawer).getByRole("button", { name: /Stats/ })),
		);
		expect(location.hash).toBe("#stats");

		expect(view.getByRole("status", { name: "2 waiting on you" })).toBeTruthy();
		expect(view.queryByRole("button", { name: /Next waiting/ })).toBeNull();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);
		const pages = await waitFor(() =>
			view.getByRole("dialog", { name: "Pages" }),
		);
		await act(async () =>
			fireEvent.click(within(pages).getByRole("button", { name: /Inbox/ })),
		);

		expect(location.hash).toBe("#conversations");
	});

	it("keeps no branding, and the project switcher in the drawer and every bar, titling the inbox and pages", async () => {
		const view = await testing.openConversations([], null);
		const inbox = view.getByRole("region", { name: "inbox" });
		expect(
			within(inbox).getByRole("button", { name: "Switch project" }),
		).toBeTruthy();
		expect(
			within(inbox).queryByRole("img", { name: /Spinning Plates|slot / }),
		).toBeNull();

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);
		const drawer = await waitFor(() =>
			view.getByRole("dialog", { name: "Pages" }),
		);
		expect(
			within(drawer).getByRole("button", { name: "Switch project" }),
		).toBeTruthy();
		expect(
			within(drawer).queryByRole("img", { name: /Spinning Plates|slot / }),
		).toBeNull();
		await act(async () =>
			fireEvent.click(within(drawer).getByRole("button", { name: /Stats/ })),
		);
		await waitFor(() => expect(location.hash).toBe("#stats"));

		const bar = await waitFor(() => {
			const header = view.container.querySelector("header");
			expect(header).not.toBeNull();
			return header as HTMLElement;
		});
		expect(
			within(bar).getByRole("button", { name: "Switch project" }),
		).toBeTruthy();
		expect(
			within(bar).queryByRole("img", { name: /Spinning Plates|slot / }),
		).toBeNull();
		await waitFor(() => view.getByRole("heading", { name: "Stats" }));
		expect(view.queryByRole("navigation", { name: "pages" })).toBeNull();
		expect(within(bar).queryByRole("heading", { name: "Stats" })).toBeNull();
	});

	it("keeps its drawer's header to one line, leaving out the project's path", async () => {
		const view = await testing.openConversations([], null, {
			path: "/work/demo-repo",
		});
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);
		const drawer = await waitFor(() =>
			view.getByRole("dialog", { name: "Pages" }),
		);

		expect(drawer.textContent).not.toContain("/work/demo-repo");
	});

	it("opens phone widgets from the header, with a visible close control, and returns focus there", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Look around" })],
			"c1",
		);
		const toggle = view.getByRole("button", { name: "Widgets" });
		expect(toggle.closest("header")).not.toBeNull();
		toggle.focus();
		await act(async () => fireEvent.click(toggle));
		const widgets = view.getByRole("region", { name: "widgets" });
		const close = within(widgets).getByRole("button", {
			name: /^Close$/,
		});
		expect(document.activeElement).toBe(close);
		await act(async () => fireEvent.click(close));
		expect(widgets.inert).toBe(true);
		expect(document.activeElement).toBe(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
	});

	it("heads a conversation with its name without a project switcher, its task's branch atop its widgets", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", task: "alpha", title: "Fix login" })],
			"c1",
			{ tasks: [details({ task: "alpha" })] },
		);
		const bar = view
			.getByRole("button", { name: "Back to conversations" })
			.closest("header");
		expect(bar).not.toBeNull();
		expect(
			within(bar as HTMLElement).getByRole("heading", { name: "alpha" }),
		).toBeTruthy();
		expect(
			within(bar as HTMLElement).queryByRole("button", {
				name: "Switch project",
			}),
		).toBeNull();
		expect(view.queryByRole("img", { name: "branch" })).toBeNull();

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Widgets" })),
		);
		const actions = view.getByRole("navigation", { name: "actions" });
		await act(async () =>
			fireEvent.click(
				within(actions).getByRole("button", { name: "task/alpha" }),
			),
		);

		expect(
			await waitFor(() => view.getByRole("dialog", { name: "alpha" })),
		).toBeDefined();
	});

	it("takes up a task from atop a main-tree conversation's widgets", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Look around" })],
			"c1",
			{ tasks: [details({ task: "beta" })] },
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Widgets" })),
		);
		const actions = view.getByRole("navigation", { name: "actions" });
		await act(async () =>
			fireEvent.click(within(actions).getByRole("button", { name: /main/ })),
		);

		expect(
			(await waitFor(() => view.getAllByRole("menuitem"))).map(
				(each) => each.textContent,
			),
		).toContain("beta");
	});

	it("keeps Update out of a conversation's bar, its place in the inbox's and the drawer's, and the version in the kebab", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Broke" })],
			"c1",
			{ release: { running: "0.0.43", newest: "0.0.44" } },
		);
		expect(location.hash).toBe("#conversations/c1");
		await waitFor(() => view.getByText("Broke"));
		expect(view.queryByRole("button", { name: "Update" })).toBeNull();
		expect(view.queryByTitle(/^Current version/)).toBeNull();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "More" })),
		);
		await waitFor(() => view.getByText(/^splates v/));
		await waitFor(() =>
			view.getByRole("menuitem", { name: "Power: restart to update" }),
		);
		await act(async () => fireEvent.keyDown(document.body, { key: "Escape" }));

		await act(async () =>
			fireEvent.click(
				view.getByRole("button", { name: "Back to conversations" }),
			),
		);

		await waitFor(() => view.getByRole("button", { name: "Update" }));
	});

	it("keeps Update out of the drawer while one waits", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Broke" })],
			null,
			{ release: { running: "0.0.43", newest: "0.0.44" } },
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);

		const drawer = await waitFor(() => view.getByRole("dialog"));
		expect(within(drawer).queryByRole("button", { name: "Update" })).toBeNull();
	});

	it("starts a new conversation with the same agent from a conversation's bar", async () => {
		const view = await testing.openConversations([
			conversation({ id: "c1", title: "Broke", agent: "codex" }),
		]);
		expect(location.hash).toBe("#conversations/c1");
		// A phone starts one from the inbox, mostly: the kebab keeps it here.
		expect(view.queryByRole("button", { name: "New conversation" })).toBeNull();

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "More" })),
		);
		await clickShown(() =>
			view.getByRole("menuitem", { name: "New conversation" }),
		);

		expect(location.hash).toBe("#conversations/new/codex");
		const starting = view.getByRole("region", { name: "new conversation" });
		expect(
			within(starting).getByRole("button", { name: "Pick an agent" })
				.textContent,
		).toContain("Codex");
	});

	it("opens a shell in the main tree from the new conversation's picker, listed in the inbox until closed", async () => {
		const view = await testing.openConversations([], null);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "New conversation" })),
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Pick an agent" })),
		);
		await clickShown(() => view.getByRole("menuitem", { name: "Terminal" }));

		expect(location.hash).toBe("#conversations/terminal/1");
		// Its bar says where it runs once the page has drawn it.
		await waitFor(() =>
			expect(
				view.getByRole("region", { name: "terminal" }).textContent,
			).toContain("in the main tree"),
		);
		expect(testing.shells.map((shell) => shell.task)).toEqual([null]);
		// Its bar keeps to the way back; closing it waits in the kebab.
		expect(
			view.queryByRole("button", { name: "Close the terminal" }),
		).toBeNull();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "More" })),
		);
		await waitFor(() =>
			view.getByRole("menuitem", { name: "Close the terminal" }),
		);
		await act(async () =>
			fireEvent.keyDown(document.activeElement ?? document.body, {
				key: "Escape",
			}),
		);

		await act(async () =>
			fireEvent.click(
				view.getByRole("button", { name: "Back to conversations" }),
			),
		);
		const terminals = view.getByRole("region", { name: "Terminals" });
		await act(async () =>
			fireEvent.click(
				within(terminals).getByRole("button", { name: /^Terminal 1/ }),
			),
		);
		expect(location.hash).toBe("#conversations/terminal/1");
		expect(testing.shells).toHaveLength(1);

		await act(async () =>
			fireEvent.click(
				view.getByRole("button", { name: "Back to conversations" }),
			),
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Close Terminal 1" })),
		);
		expect(testing.shells[0]?.readyState).toBe(3);
		expect(view.queryByRole("region", { name: "Terminals" })).toBeNull();
	});

	it("nests a conversation's shell under it in the inbox, and marks it while a command runs", async () => {
		const running = {
			id: "b1",
			name: "Start the dev server",
			command: "bun dev",
			subagent: null,
			state: "running" as const,
			output: "/tmp/b1.output",
		};
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Serve it",
					status: "stopped",
					wakes: true,
					background: [
						running,
						{ ...running, id: "b2", name: "Old build", state: "completed" },
					],
				}),
			],
			"c1",
			{ tasks: [] },
		);
		await act(async () => {
			fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
		});
		const [shell] = testing.shells;
		await act(async () => shell?.accept());
		await act(async () =>
			fireEvent.click(
				view.getByRole("button", { name: "Back to conversations" }),
			),
		);

		const recent = within(
			view.getByRole("region", { name: "inbox" }),
		).getByRole("region", { name: "Conversations" });
		expect(
			within(recent)
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual([expect.stringContaining("Serve it"), "TerminalShell up"]);
		expect(recent.textContent).not.toContain("Old build");
		expect(
			within(recent).getByRole("status", {
				name: "waiting on background commands",
			}),
		).toBeTruthy();

		await act(async () =>
			fireEvent.click(
				within(recent).getByRole("button", { name: /^Terminal/ }),
			),
		);
		expect(location.hash).toBe("#conversations/c1/terminal");
		await act(async () =>
			fireEvent.click(
				view.getByRole("button", { name: "Back to conversations" }),
			),
		);
	});

	it("matches phone queued row circles and Archived row sizing and placement to conversation rows", async () => {
		testing.everywhere = [
			{
				project: "wren",
				repo: "wren",
				root: "/repo",
				trunk: "main",
				tasks: [],
				laneNames: [],
				worktreeRoot: "/code/worktrees",
				lanesTaken: {},
				conversations: [],
			},
		];
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Fix login" })],
			null,
			{
				todos: [
					todo({
						id: 1,
						subject: "Blocked follow-up",
						stage: "queued",
						blockedBy: [2],
					}),
					todo({ id: 2, subject: "Unqueued blocker", stage: "available" }),
				],
				lanes: [],
			},
		);

		const inbox = view.getByRole("region", { name: "inbox" });
		const queue = await waitFor(() =>
			within(inbox).getByRole("list", { name: /queue$/ }),
		);
		const queuedRow = queue.querySelector("button[data-row]") as HTMLElement;
		expect(queuedRow.className).toContain("min-h-16");
		expect(queuedRow.className).toContain("pl-4");
		const queuedCircle = queuedRow.querySelector(
			"span.rounded-full",
		) as HTMLElement;
		expect(queuedCircle.className).toContain("size-10");
		expect(queuedCircle.querySelector("svg")?.getAttribute("class")).toContain(
			"size-5",
		);

		const archived = within(inbox).getByRole("button", { name: "Archived" });
		expect(archived.parentElement?.className).toContain("border-t");
		expect(archived.className).toContain("w-full");
		expect(archived.className).toContain("min-h-16");
		expect(archived.className).toContain("px-4");
		const archivedCircle = archived.querySelector(
			"span.rounded-full",
		) as HTMLElement;
		expect(archivedCircle.className).toContain("size-10");
		expect(
			archivedCircle.querySelector("svg")?.getAttribute("class"),
		).toContain("size-5");
	});

	it("opens Settings from the phone drawer footer without duplicating Archived from Inbox", async () => {
		testing.talk = { agents: [], conversations: [] };
		const view = await testing.open();

		expect(view.getByRole("button", { name: "Archived" })).toBeTruthy();

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Open menu" })),
		);
		const drawer = await waitFor(() =>
			view.getByRole("dialog", { name: "Pages" }),
		);
		expect(
			within(drawer).queryByRole("button", { name: "Archived" }),
		).toBeNull();

		const settings = within(drawer).getByRole("button", { name: "Settings" });
		expect(settings.className).toContain("h-12");

		await act(async () => fireEvent.click(settings));
		await waitFor(() =>
			expect(view.queryByRole("dialog", { name: "Pages" })).toBeNull(),
		);
		expect(view.getByRole("region", { name: "Settings" })).toBeTruthy();
	});
});

function hoursAgo(hours: number): string {
	return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}
