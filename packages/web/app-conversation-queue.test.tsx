import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Duration } from "core/time";
import { setHeldAfterMs } from "./sending";
import {
	act,
	type ConversationsView,
	cleanup,
	conversation,
	fireEvent,
	message,
	Testing,
	textIn,
	todo,
	typeIn,
	waitFor,
	within,
} from "./testing";

describe("App's composer queue", () => {
	let testing: Testing;

	beforeEach(() => {
		setHeldAfterMs(0);
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
		setHeldAfterMs(5000);
	});

	const _held = [
		conversation({ id: "c1", title: "Fix login" }),
		conversation({ id: "c2", title: "Tidy tests" }),
	];
	const box = (view: ConversationsView) =>
		view.getByRole("textbox", {
			name: "Message input",
		});
	const type = (view: ConversationsView, text: string) =>
		typeIn(box(view), text);
	// A turn the agent is still working on, with a note queued for its end.
	const queuedAt = new Date(Date.now() - 30_000).toISOString();
	const working = conversation({
		id: "c1",
		title: "Fix login",
		status: "running",
		taking: "queue",
		messages: [
			message("user", "go"),
			message("agent", "On it."),
			{ ...message("user", "the second note"), queued: true, at: queuedAt },
		],
	});

	it("opens a conversation held for a queued task on the task it will be asked, queued, not an empty thread", async () => {
		const spot = {
			position: 1,
			of: 2,
			since: "2026-10-19T12:00:00.000Z",
			reason: "waits on #2",
		};
		const state = conversation({
			id: "c1",
			title: "#3 Fix the upload",
			// As one reads back after a restart, before the queue holds it again.
			status: "stopped",
			heldForTask: 3,
			queue: spot,
			createdAt: new Date(Date.now() - 30_000).toISOString(),
		});
		const view = await testing.openConversations([state], "c1");
		const thread = view.getByRole("region", { name: "#3 Fix the upload" });

		expect(view.queryByText("How can I help you today?")).toBeNull();
		expect(
			within(thread).getByRole("note", { name: "splates" }).textContent,
		).toMatch(/Task\s*#\s*3/);
		await testing.say({
			...state,
			status: "starting",
			messages: [{ ...message("user", "and the logout"), queued: true }],
		});
		await waitFor(() =>
			expect(within(thread).getByText("and the logout")).toBeTruthy(),
		);
		expect(
			within(thread).getByRole("note", { name: "splates" }).textContent,
		).toMatch(/Task\s*#\s*3/);
	});

	it("renders a Queued lane heading as a lane caption with a Board link over one slim bar per task", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Triage",
					messages: [
						message("user", "Queue the lane"),
						message(
							"agent",
							"## 🤖 Queued lane 349: Testing and engraving rework\n\nWhy: approved split.",
						),
					],
				}),
			],
			"c1",
			{
				lanes: [{ id: 349, name: "Testing and engraving rework" }],
				todos: [
					todo({
						id: 4133,
						subject: "Add comparison strip command",
						lane: 349,
						stage: "running",
						takenBy: "rule-comparison-strip",
					}),
					todo({
						id: 4136,
						subject: "Rewrite engraving guides",
						lane: 349,
						stage: "queued",
						blockedBy: [4133],
					}),
				],
				tasks: [],
			},
		);

		expect(await view.findByText(/Auto-queued lane/)).toBeTruthy();
		expect(view.getByText("Testing and engraving rework")).toBeTruthy();
		expect(view.getByRole("button", { name: "Board" })).toBeTruthy();
		const runningRow = view.getByText("#4133").closest("li") as HTMLLIElement;
		expect(within(runningRow).getByText("running")).toBeTruthy();
		expect(
			within(runningRow).queryByRole("button", { name: "View" }),
		).toBeNull();
		expect(
			within(runningRow).getByRole("button", {
				name: /Add comparison strip command/,
			}),
		).toBeTruthy();
		const queuedRow = view.getByText("#4136").closest("li") as HTMLLIElement;
		expect(within(queuedRow).getByText("queued")).toBeTruthy();
	});

	it("renders adjacent Queued lane headings in one reply as a single unified multi-lane rail", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "VexML behind bars",
					messages: [
						message("user", "Queue the sections"),
						message(
							"agent",
							[
								"## 🤖 Queued lane 417: Behind Bars pp. 479–510",
								"",
								"## 🤖 Queued lane 418: Behind Bars pp. 511–538",
							].join("\n"),
						),
					],
				}),
			],
			"c1",
			{
				lanes: [
					{ id: 417, name: "Behind Bars pp. 479–510" },
					{ id: 418, name: "Behind Bars pp. 511–538" },
				],
				todos: [
					todo({
						id: 4842,
						subject: "Extract Behind Bars rules pp. 495–510",
						lane: 417,
						stage: "running",
						takenBy: "engraving-extract-495-510",
					}),
					todo({
						id: 4844,
						subject: "Extract Behind Bars rules pp. 511–524",
						lane: 418,
						stage: "queued",
					}),
				],
				tasks: [],
			},
		);

		const region = await view.findByRole("region", {
			name: "auto-queued lanes 417,418",
		});
		expect(region.textContent).toContain("Auto-queued 2 lanes");
		expect(region.textContent).toContain("Behind Bars pp. 479–510");
		expect(region.textContent).toContain("Behind Bars pp. 511–538");
		expect(within(region).getByText("#4842")).toBeTruthy();
		expect(within(region).getByText("#4844")).toBeTruthy();
		expect(
			within(region).getAllByRole("button", { name: "Board" }),
		).toHaveLength(2);
	});

	it("opens a finished queued task's conversation from its bar", async () => {
		testing.finished = [
			{
				key: "5-1760000000000",
				id: 5,
				task: "fix-upload",
				subject: "Fix upload",
				ended: "merged",
				reason: null,
				base: "main",
				commit: "abc1234",
				startedAt: "2026-11-01T00:00:00Z",
				endedAt: "2026-11-01T01:00:00Z",
				conversation: "c2",
				took: [{ id: 12, subject: "Fix upload" }],
				plan: "",
			},
		];
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Triage",
					messages: [
						message("user", "Queue the fix"),
						message(
							"agent",
							"## 🤖 Queued #12: Fix upload\n\nWhy: Uploads time out.",
						),
					],
				}),
				conversation({ id: "c2", title: "Fix upload", archived: true }),
			],
			"c1",
			{ todos: [], tasks: [] },
		);

		expect(await view.findByText("Auto-queued task")).toBeTruthy();
		const row = view.getByText("#12").closest("li") as HTMLLIElement;
		expect(within(row).queryByText("done")).toBeNull();
		await act(async () =>
			fireEvent.click(
				await within(row).findByRole("button", { name: /Fix upload/ }),
			),
		);
		expect(
			await view.findByRole("region", { name: "Fix upload" }),
		).toBeTruthy();
		expect(location.hash).toBe("#conversations/c2");
	});

	it("looks sent in the thread until it has waited past the delay, then softens into the inline queued state", async () => {
		setHeldAfterMs(400);
		const state = conversation({
			id: "c1",
			title: "Fix login",
			status: "starting",
			messages: [
				{
					...message("user", "later note"),
					queued: true,
					at: new Date(testing.wall.now()).toISOString(),
				},
			],
		});
		const view = await testing.openConversations([state], "c1");
		expect(view.container.querySelector('[data-queued="true"]')).toBeNull();
		expect(view.getByText("later note")).toBeTruthy();
		await act(async () => {
			testing.wall.advance(Duration.ms(400));
			testing.timer.fireTimeout(
				testing.timer.timeouts.findIndex(
					(each) => !each.disposed && each.delay.ms === 400,
				),
			);
		});
		const row = view.container.querySelector(
			'[data-queued="true"]',
		) as HTMLElement;
		expect(row).toBeTruthy();
		expect(within(row).getByText("later note")).toBeTruthy();
		expect(within(row).getByText("Queued · sends once ready")).toBeTruthy();
		expect(view.getAllByText("later note")).toHaveLength(1);
	});

	it("shows a prompt waiting on a starting agent inline as queued, to edit or discard but not send now", async () => {
		const state = conversation({
			id: "c1",
			title: "Fix login",
			status: "starting",
			messages: [
				{
					...message("user", "Fix login"),
					at: new Date(Date.now() - 30_000).toISOString(),
					queued: true,
				},
			],
		});
		const view = await testing.openConversations([state], "c1");
		const queued = await waitFor(() => {
			const el = view.container.querySelector(
				'[data-queued="true"]',
			) as HTMLElement | null;
			expect(el).toBeTruthy();
			return el as HTMLElement;
		});
		expect(within(queued).getByText("Fix login")).toBeTruthy();
		expect(within(queued).getByText("Queued · sends once ready")).toBeTruthy();
		expect(within(queued).getByRole("button", { name: /Edit/ })).toBeTruthy();
		expect(
			within(queued).getByRole("button", { name: /Discard/ }),
		).toBeTruthy();
		expect(
			within(queued).queryByRole("button", { name: /Send now/ }),
		).toBeNull();
	});

	it("sends while the agent works, offering Send over Stop once something is typed", async () => {
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Fix login", status: "running" })],
			"c1",
		);
		expect(view.getByRole("button", { name: "Stop generating" })).toBeTruthy();

		await type(view, "use the second note");

		expect(view.queryByRole("button", { name: "Stop generating" })).toBeNull();
		await act(async () => fireEvent.keyDown(box(view), { key: "Enter" }));
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
				{ method: "POST", body: { text: "use the second note" } },
			]),
		);
		// Sent mid-turn, it stops nothing.
		expect(testing.posted("/api/conversations/c1/send-now")).toEqual([]);
	});

	it("shows the directives a queued message starts with as chips, ahead of its words", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Fix login",
					status: "running",
					messages: [
						message("user", "go"),
						{
							...message("user", "[SPLATES TASK alpha]\n\nthen stop"),
							queued: true,
						},
					],
				}),
			],
			"c1",
		);

		const queued = await waitFor(() => {
			const el = view.container.querySelector(
				'[data-queued="true"]',
			) as HTMLElement | null;
			expect(el).toBeTruthy();
			return el as HTMLElement;
		});
		expect(within(queued).getByTitle("[SPLATES TASK alpha]").textContent).toBe(
			"Taskalpha",
		);
		expect(within(queued).getByText("then stop")).toBeTruthy();
	});

	it("shows a directive mid-way through a queued message as a chip where it stands", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Fix login",
					status: "running",
					messages: [
						message("user", "go"),
						{ ...message("user", "then [SPLATES LANE 2] next"), queued: true },
					],
				}),
			],
			"c1",
		);

		const queued = await waitFor(() => {
			const el = view.container.querySelector(
				'[data-queued="true"]',
			) as HTMLElement | null;
			expect(el).toBeTruthy();
			return el as HTMLElement;
		});
		const chip = within(queued).getByTitle("[SPLATES LANE 2]");
		expect(chip.textContent).toBe("Lane 2");
		expect(chip.parentElement?.textContent).toBe("then Lane 2 next");
	});

	it("names a queued directive about no todo, lane or task by its label", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Fix login",
					status: "running",
					messages: [
						message("user", "go"),
						{ ...message("user", "[SPLATES CHECKPOINT]"), queued: true },
					],
				}),
			],
			"c1",
		);

		const queued = await waitFor(() => {
			const el = view.container.querySelector(
				'[data-queued="true"]',
			) as HTMLElement | null;
			expect(el).toBeTruthy();
			return el as HTMLElement;
		});
		expect(within(queued).getByTitle("[SPLATES CHECKPOINT]").textContent).toBe(
			"Checkpoint",
		);
	});

	it("shows a queued message inline in the thread to send now, interrupting the turn", async () => {
		const view = await testing.openConversations([working], "c1");
		const queued = await waitFor(() => {
			const el = view.container.querySelector(
				'[data-queued="true"]',
			) as HTMLElement | null;
			expect(el).toBeTruthy();
			return el as HTMLElement;
		});

		expect(
			within(queued).getByText("Queued · sends after this turn"),
		).toBeTruthy();
		expect(queued.textContent).toContain("the second note");
		expect(view.getAllByText(/the second note/)).toHaveLength(1);
		await act(async () =>
			fireEvent.click(within(queued).getByRole("button", { name: /Send now/ })),
		);
		expect(testing.posted("/api/conversations/c1/send-now")).toHaveLength(1);

		await act(async () => fireEvent.keyDown(box(view), { key: "Enter" }));
		expect(testing.posted("/api/conversations/c1/send-now")).toHaveLength(2);
		await type(view, "more");
		await act(async () => fireEvent.keyDown(box(view), { key: "Enter" }));
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
				{ method: "POST", body: { text: "more" } },
			]),
		);
		expect(testing.posted("/api/conversations/c1/send-now")).toHaveLength(2);
		await waitFor(() => expect(textIn(box(view))).toBe(""));
		await act(async () => fireEvent.keyDown(box(view), { key: "Enter" }));
		expect(testing.posted("/api/conversations/c1/send-now")).toHaveLength(3);
	});

	it("shows a message sent mid-turn inline behind the queued message, without sending the queue", async () => {
		const view = await testing.openConversations([working], "c1");
		await type(view, "more");
		await act(async () => fireEvent.keyDown(box(view), { key: "Enter" }));
		await waitFor(() => expect(textIn(box(view))).toBe(""));

		const items = await waitFor(() => {
			const found = [...view.container.querySelectorAll("[data-queued]")];
			expect(found).toHaveLength(2);
			return found;
		});
		expect(items.map((each) => each.textContent)).toEqual([
			expect.stringContaining("the second note"),
			expect.stringContaining("more"),
		]);
		expect(testing.posted("/api/conversations/c1/send-now")).toEqual([]);
	});

	it("holds a queued message out of the composer with Edit until the server takes it back, leaving the composer when refused", async () => {
		const view = await testing.openConversations([working], "c1");
		await type(view, "still typing");
		testing.holdWrites();
		testing.refuseWrites = { reason: "not_found", message: "already sent" };
		const queued = await waitFor(() => {
			const el = view.container.querySelector(
				'[data-queued="true"]',
			) as HTMLElement | null;
			expect(el).toBeTruthy();
			return el as HTMLElement;
		});

		await act(async () =>
			fireEvent.click(within(queued).getByRole("button", { name: /Edit/ })),
		);

		expect(textIn(box(view))).toBe("still typing");
		await act(async () => testing.release());
		await waitFor(() => expect(textIn(box(view))).toBe("still typing"));
		expect(view.getByText("Not taken back: already sent")).toBeTruthy();
	});

	it("throws a queued message away with Discard, leaving the composer as it was", async () => {
		const view = await testing.openConversations([working], "c1");
		await type(view, "still typing");
		const queued = await waitFor(() => {
			const el = view.container.querySelector(
				'[data-queued="true"]',
			) as HTMLElement | null;
			expect(el).toBeTruthy();
			return el as HTMLElement;
		});
		testing.reply = { text: "the second note", files: [] };

		await act(async () =>
			fireEvent.click(
				within(queued).getByRole("button", {
					name: "Discard the second note",
				}),
			),
		);

		expect(testing.posted("/api/conversations/c1/unqueue")).toEqual([
			{ method: "POST", body: { index: 0 } },
		]);
		expect(textIn(box(view))).toBe("still typing");
	});

	it("shows a stopped conversation's queued message inline in the thread to edit or discard, with Send now", async () => {
		const view = await testing.openConversations(
			[{ ...working, status: "stopped" }],
			"c1",
		);
		const queued = await waitFor(() => {
			const el = view.container.querySelector(
				'[data-queued="true"]',
			) as HTMLElement | null;
			expect(el).toBeTruthy();
			return el as HTMLElement;
		});

		expect(within(queued).getByText("the second note")).toBeTruthy();
		expect(within(queued).getByText("Queued · waiting to send")).toBeTruthy();
		expect(within(queued).getByRole("button", { name: /Edit/ })).toBeTruthy();
		await act(async () =>
			fireEvent.click(within(queued).getByRole("button", { name: /Send now/ })),
		);
		expect(testing.posted("/api/conversations/c1/send-now")).toHaveLength(1);

		testing.reply = { text: "the second note", files: [] };
		await act(async () =>
			fireEvent.click(
				within(queued).getByRole("button", {
					name: "Discard the second note",
				}),
			),
		);
		expect(testing.posted("/api/conversations/c1/unqueue")).toEqual([
			{ method: "POST", body: { index: 0 } },
		]);
	});

	it("takes the last queued message back into the composer with Up once the server has it", async () => {
		const view = await testing.openConversations([working], "c1");
		await type(view, "more");
		await act(async () => fireEvent.keyDown(box(view), { key: "Enter" }));
		await waitFor(() => expect(textIn(box(view))).toBe(""));

		// Still on its way, there is nothing to take back yet.
		await act(async () => fireEvent.keyDown(box(view), { key: "ArrowUp" }));
		expect(testing.posted("/api/conversations/c1/unqueue")).toEqual([]);
		await testing.say({
			...working,
			messages: [
				...working.messages,
				{
					...message("user", "more"),
					queued: true,
					at: queuedAt,
					id: testing.sentId("c1", "more"),
				},
			],
		});
		testing.reply = { text: "more", files: [] };
		await act(async () => fireEvent.keyDown(box(view), { key: "ArrowUp" }));

		expect(testing.posted("/api/conversations/c1/unqueue")).toEqual([
			{ method: "POST", body: { index: 1 } },
		]);
		await waitFor(() => expect(textIn(box(view))).toBe("more"));
	});

	it("holds a queued message out of the composer with Up until the server takes it back, leaving the composer when refused", async () => {
		const view = await testing.openConversations([working], "c1");
		testing.holdWrites();
		testing.refuseWrites = { reason: "not_found", message: "already sent" };

		await act(async () => fireEvent.keyDown(box(view), { key: "ArrowUp" }));

		expect(textIn(box(view))).toBe("");
		await act(async () => testing.release());
		await waitFor(() =>
			expect(view.getByText("Not taken back: already sent")).toBeTruthy(),
		);
		expect(textIn(box(view))).toBe("");
		expect(view.getByText("Not taken back: already sent")).toBeTruthy();
	});

	it("shows Send now only on the first inline queued message and renders attached files", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Fix login",
					status: "running",
					taking: "queue",
					messages: [
						message("user", "go"),
						{
							...message("user", "[SPLATES TASK #12]\n\ncheck the footer"),
							queued: true,
							at: queuedAt,
						},
						{
							role: "user",
							parts: [
								{
									type: "file",
									name: "report.pdf",
									title: "audit-report.pdf",
									mimeType: "application/pdf",
								},
							],
							plan: null,
							at: queuedAt,
							until: null,
							queued: true,
						},
					],
				}),
			],
			"c1",
			{
				todos: [
					todo({
						id: 12,
						subject: "Fix sticky composer footer overlap on narrow viewports",
					}),
				],
			},
		);

		const items = await waitFor(() => {
			const found = [
				...view.container.querySelectorAll<HTMLElement>('[data-queued="true"]'),
			];
			expect(found).toHaveLength(2);
			return found;
		});
		expect(
			within(items[0] as HTMLElement).getByText(
				"Queued · sends after this turn",
			),
		).toBeTruthy();
		expect(
			within(items[0] as HTMLElement).getByRole("button", { name: /Send now/ }),
		).toBeTruthy();
		expect(within(items[1] as HTMLElement).getByText("Queued")).toBeTruthy();
		expect(
			within(items[1] as HTMLElement).queryByRole("button", {
				name: /Send now/,
			}),
		).toBeNull();
		expect(view.getAllByRole("button", { name: /Send now/ })).toHaveLength(1);
		expect(
			within(items[0] as HTMLElement).getByTitle("[SPLATES TASK #12]")
				.textContent,
		).toContain("Fix sticky composer footer overlap on narrow viewports");
		expect(
			within(items[1] as HTMLElement).getByTitle("audit-report.pdf"),
		).toBeTruthy();
		// No synthetic Working indicator appears after the queued user messages.
		const trailingIndicators = [
			...view.container.querySelectorAll(
				'[data-slot="aui_assistant-message-indicator"]',
			),
		].filter(
			(indicator) =>
				((items[0] as HTMLElement).compareDocumentPosition(indicator) &
					Node.DOCUMENT_POSITION_FOLLOWING) >
				0,
		);
		expect(trailingIndicators).toHaveLength(0);
	});
});
