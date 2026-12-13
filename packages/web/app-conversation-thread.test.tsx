import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { SERVER_TOLD } from "@splates/server/conversations/browser";
import { conflictWarning, earlyWarning } from "@splates/server/server/testing";
import { CLAMP, CUT_FADE } from "./clamped";
import {
	act,
	cleanup,
	conversation,
	fireEvent,
	message,
	openRow,
	Testing,
	todo,
	toggle,
	tool,
	waitFor,
	within,
} from "./testing";

describe("App's conversation thread", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	it("shows what was said as the server streams it", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Read the note" }),
		]);

		await testing.say(
			conversation({
				title: "Read the note",
				status: "running",
				messages: [
					message("user", "what does it say?"),
					message(
						"agent",
						tool({ command: "cat note.txt", status: "in_progress" }),
						"It says **hi**.",
					),
				],
			}),
		);

		const thread = view.getByRole("region", { name: "Read the note" });
		await waitFor(() =>
			expect(thread.textContent).toContain("what does it say?"),
		);
		await waitFor(() =>
			expect(within(thread).getByText("hi").tagName).toBe("STRONG"),
		);
		expect(thread.textContent).toContain("Working");
	});

	it("stamps each message with how long ago it was said once the actions turn timestamps on, and a settled reply with when it ended", async () => {
		const minutes = (ago: number) =>
			new Date(Date.now() - ago * 60_000).toISOString();
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Read the note",
					messages: [
						{ ...message("user", "what does it say?"), at: minutes(9) },
						{
							...message("agent", "It says hi."),
							at: minutes(8),
							until: minutes(4),
						},
					],
				}),
			],
			"c1",
		);
		const thread = view.getByRole("region", { name: "Read the note" });
		const stamps = () =>
			[...thread.querySelectorAll("time")].map((each) => each.textContent);
		await waitFor(() =>
			expect(thread.textContent).toContain("what does it say?"),
		);
		expect(stamps()).toEqual([]);

		const actions = view.getByRole("navigation", { name: "actions" });
		await act(async () =>
			fireEvent.click(
				within(actions).getByRole("button", { name: "Show timestamps" }),
			),
		);

		await waitFor(() => expect(stamps()).toEqual(["9m ago", "4m ago"]));
		await act(async () =>
			fireEvent.click(
				within(actions).getByRole("button", { name: "Hide timestamps" }),
			),
		);
		expect(stamps()).toEqual([]);
	});

	it("expands and collapses all image previews per conversation from the widgets menu, showing its state", async () => {
		const png = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);
		const server = Bun.serve({
			port: 0,
			fetch: () =>
				new Response(png, { headers: { "content-type": "image/png" } }),
		});
		(
			window as unknown as { happyDOM: { setURL(url: string): void } }
		).happyDOM.setURL(`http://127.0.0.1:${server.port}/`);
		try {
			const view = await testing.openConversations(
				[
					conversation({
						id: "c1",
						title: "First thread",
						messages: [
							message("agent", "![one](/abs/one.png)\n\n![two](/abs/two.png)"),
						],
					}),
					conversation({
						id: "c2",
						title: "Second thread",
						messages: [
							message(
								"agent",
								"![three](/abs/three.png)\n\n![four](/abs/four.png)",
							),
						],
					}),
				],
				"c1",
			);
			const first = () => view.getByRole("region", { name: "First thread" });
			const toggle = () =>
				within(view.getByRole("navigation", { name: "actions" })).getByRole(
					"button",
					{ name: /^Inline previews/ },
				);

			await waitFor(() =>
				expect(
					within(first()).getByRole("button", { name: "view 2 images" }),
				).toBeTruthy(),
			);
			expect(toggle().textContent).toBe("Inline previewsCollapsed⌥⌘P");
			expect(toggle().getAttribute("aria-pressed")).toBe("false");

			await act(async () => fireEvent.click(toggle()));
			expect(toggle().textContent).toBe("Inline previewsExpanded⌥⌘P");
			expect(toggle().getAttribute("aria-pressed")).toBe("true");
			expect(
				within(first()).queryByRole("button", { name: "view 2 images" }),
			).toBeNull();
			expect(
				within(first()).getByRole("button", { name: "view one" }),
			).toBeTruthy();
			expect(
				within(first()).getByRole("button", { name: "view two" }),
			).toBeTruthy();

			await openRow(view, "Second thread");
			const second = view.getByRole("region", { name: "Second thread" });
			await waitFor(() =>
				expect(
					within(second).getByRole("button", { name: "view 2 images" }),
				).toBeTruthy(),
			);
			expect(toggle().textContent).toBe("Inline previewsCollapsed⌥⌘P");
			expect(toggle().getAttribute("aria-pressed")).toBe("false");

			await openRow(view, "First thread");
			await waitFor(() =>
				expect(toggle().textContent).toBe("Inline previewsExpanded⌥⌘P"),
			);
			expect(
				within(first()).queryByRole("button", { name: "view 2 images" }),
			).toBeNull();

			await act(async () =>
				fireEvent.keyDown(document.body, {
					code: "KeyP",
					altKey: true,
					metaKey: true,
				}),
			);
			expect(toggle().textContent).toBe("Inline previewsCollapsed⌥⌘P");
			expect(toggle().getAttribute("aria-pressed")).toBe("false");
			expect(
				within(first()).getByRole("button", { name: "view 2 images" }),
			).toBeTruthy();

			await act(async () =>
				fireEvent.keyDown(document.body, {
					code: "KeyP",
					altKey: true,
					metaKey: true,
				}),
			);
			expect(toggle().textContent).toBe("Inline previewsExpanded⌥⌘P");
			expect(toggle().getAttribute("aria-pressed")).toBe("true");
			expect(
				within(first()).queryByRole("button", { name: "view 2 images" }),
			).toBeNull();
		} finally {
			server.stop(true);
		}
	});

	it("labels a message another conversation told with a link back to it", async () => {
		const view = await testing.openConversations(
			[
				conversation({ id: "orch", title: "Orchestrate" }),
				conversation({
					id: "c1",
					title: "Read the note",
					messages: [
						{ ...message("user", "merge it"), told: "orch" },
						{ ...message("user", "thanks") },
					],
				}),
			],
			"c1",
		);
		const thread = view.getByRole("region", { name: "Read the note" });

		await waitFor(() => expect(thread.textContent).toContain("merge it"));

		const labels = thread.querySelectorAll("[data-slot=aui_user-message-told]");
		expect(labels).toHaveLength(1);
		expect(labels[0]?.textContent).toBe("from Orchestrate");
		expect(labels[0]?.querySelector("a")?.getAttribute("href")).toBe(
			"#conversations/orch",
		);
	});

	it("says under a message that the steps pop-out sent it, without the agent's prefix", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Read the note",
					messages: [
						message(
							"user",
							'(From the steps pop-out, on step 2 of 3 of "Rotate the secret": Pick the endpoint)\n\nWhich one is it?',
						),
					],
				}),
			],
			"c1",
		);
		const thread = view.getByRole("region", { name: "Read the note" });

		await waitFor(() =>
			expect(thread.textContent).toContain("Which one is it?"),
		);

		expect(thread.textContent).not.toContain("(From the steps pop-out");
		expect(
			thread.querySelector("[data-slot=aui_user-message-popped]")?.textContent,
		).toBe("Sent from the steps pop-out, on step 2 of “Rotate the secret”");
	});

	it("draws splates server's early warning as an event line, not a message", async () => {
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Read the note",
					messages: [
						{
							...message(
								"user",
								earlyWarning("c1-task", conflictWarning("main", ["state.ts"])),
							),
							told: SERVER_TOLD,
						},
					],
				}),
			],
			"c1",
		);
		const thread = view.getByRole("region", { name: "Read the note" });

		const line = await waitFor(() =>
			within(thread).getByRole("note", { name: "splates" }),
		);
		expect(line.textContent).toContain("Conflict with");
		expect(within(line).getByLabelText("Conflict")).toBeDefined();
		expect(within(line).getByTitle("Branch main")).toBeDefined();
		expect(within(line).getByTitle("state.ts")).toBeDefined();
		expect(thread.textContent).not.toContain("Splates early warning");
		expect(
			thread.querySelector("[data-slot=aui_user-message-told]"),
		).toBeNull();
	});

	it("draws an unrecognized server prompt and a handoff as event lines", async () => {
		const serverText = "A server prompt the page does not know yet.";
		const handoff =
			"[SPLATES TASK c1-task]\n\nThe agent before you on this task stopped without handing it over, so its SPLATES.md may be behind. What it said and did last is in /tmp/transcript.md: read its end before going on.";
		const view = await testing.openConversations(
			[
				conversation({
					id: "c1",
					title: "Read the note",
					messages: [
						{ ...message("user", serverText), told: SERVER_TOLD },
						message("user", handoff),
					],
				}),
			],
			"c1",
		);
		const thread = view.getByRole("region", { name: "Read the note" });

		await waitFor(() =>
			expect(
				within(thread).getAllByRole("note", { name: "splates" }),
			).toHaveLength(2),
		);
		expect(thread.textContent).toContain(
			"Told agent “A server prompt the page does not know yet”",
		);
		expect(thread.textContent).toContain("Handoff");
		expect(thread.textContent).toContain("c1-task");
		expect(thread.textContent).not.toContain("The agent before you");
		expect(within(thread).getByTitle(serverText)).toBeDefined();
		const notes = within(thread).getAllByRole("note", { name: "splates" });
		expect(
			notes.some(
				(note) => note.querySelector("p")?.getAttribute("title") === handoff,
			),
		).toBe(true);
	});

	it("leaves a reply unstamped while it is still being written", async () => {
		localStorage.setItem(
			"splates.settings",
			JSON.stringify({ "conversation.timestamps": true }),
		);
		const view = await testing.openConversations([
			conversation({ title: "Read the note" }),
		]);

		await testing.say(
			conversation({
				title: "Read the note",
				status: "running",
				messages: [
					{
						...message("user", "what does it say?"),
						at: new Date().toISOString(),
					},
					{ ...message("agent", "It says"), at: new Date().toISOString() },
				],
			}),
		);

		const thread = view.getByRole("region", { name: "Read the note" });
		await waitFor(() =>
			expect(thread.textContent).toContain("what does it say?"),
		);
		expect(
			[...thread.querySelectorAll("time")].map((each) => each.textContent),
		).toEqual(["just now"]);
	});

	it("shows the work row the agent's work will fill, saying only Working, while it has yet to do anything", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Read the note" }),
		]);

		await testing.say(
			conversation({
				title: "Read the note",
				status: "running",
				messages: [message("user", "what does it say?")],
			}),
		);

		const thread = view.getByRole("region", { name: "Read the note" });
		await waitFor(() =>
			expect(thread.querySelector('[data-slot="work"]')?.textContent).toBe(
				"Working",
			),
		);
		expect(
			thread.querySelector('[data-slot="aui_assistant-message-indicator"]'),
		).toBeNull();
	});

	it("says Working under a reply while its text streams", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Read the note" }),
		]);

		await testing.say(
			conversation({
				title: "Read the note",
				status: "running",
				messages: [
					message("user", "what does it say?"),
					message("agent", "It says"),
				],
			}),
		);

		const thread = view.getByRole("region", { name: "Read the note" });
		await waitFor(() => expect(thread.textContent).toContain("It says"));
		expect(
			within(thread).getByText("Working").closest('[role="status"]'),
		).not.toBeNull();
	});

	it("copies what the person said from a button on their message, which says it copied", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Read the note" }),
		]);
		const copied: string[] = [];
		const previousClipboard = Object.getOwnPropertyDescriptor(
			navigator,
			"clipboard",
		);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: async (text: string) => void copied.push(text) },
		});
		try {
			await testing.say(
				conversation({
					title: "Read the note",
					messages: [
						message("user", "what does it say?"),
						message("agent", "It says hi."),
					],
				}),
			);

			const thread = view.getByRole("region", { name: "Read the note" });
			const copy = await within(thread).findByRole("button", { name: "Copy" });
			await act(async () => fireEvent.click(copy));
			expect(copied).toEqual(["what does it say?"]);
			await waitFor(() =>
				expect(copy.getAttribute("data-copied")).toBe("true"),
			);
		} finally {
			if (previousClipboard !== undefined) {
				Object.defineProperty(navigator, "clipboard", previousClipboard);
			} else {
				Reflect.deleteProperty(navigator, "clipboard");
			}
		}
	});

	it("opens a link the agent wrote in a new tab, and a footnote in place", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Read the note" }),
		]);

		await testing.say(
			conversation({
				title: "Read the note",
				messages: [
					message("user", "where is it?"),
					message(
						"agent",
						"See [the docs](https://example.com) and [the note](#note).",
					),
				],
			}),
		);

		const thread = view.getByRole("region", { name: "Read the note" });
		const docs = await within(thread).findByRole("link", { name: "the docs" });
		expect(docs.getAttribute("target")).toBe("_blank");
		expect(docs.getAttribute("rel")).toBe("noreferrer noopener");
		const note = within(thread).getByRole("link", { name: "the note" });
		expect(note.getAttribute("target")).toBeNull();
	});

	it("keeps the reply in the place it held before the agent said anything", async () => {
		const view = await testing.openConversations([
			conversation({ title: "Read the note" }),
		]);
		const asked = message("user", "what does it say?");
		await testing.say(
			conversation({
				title: "Read the note",
				status: "running",
				messages: [asked],
			}),
		);
		const thread = view.getByRole("region", { name: "Read the note" });
		const reply = () =>
			thread.querySelector('[data-slot="aui_assistant-message-root"]');
		await waitFor(() => expect(reply()).not.toBeNull());
		const held = reply();

		await testing.say(
			conversation({
				title: "Read the note",
				status: "running",
				messages: [asked, message("agent", "It says hi.")],
			}),
		);

		await waitFor(() => expect(thread.textContent).toContain("It says hi."));
		// The same element, so it neither fades in again nor moves.
		expect(held?.isConnected).toBe(true);
	});

	it("shows the person's message as markdown, each line break as typed", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Reply",
				messages: [
					message(
						"user",
						"> **How should it land?**\n\nAs one commit:\n\n- squash\n- `merge`\n\nfirst line\nsecond line",
					),
				],
			}),
		]);
		const thread = view.getByRole("region", { name: "Reply" });
		const box = await waitFor(() => {
			const found = thread.querySelector(".aui-user-message-content");
			expect(found?.querySelector("blockquote strong")?.textContent).toBe(
				"How should it land?",
			);
			return found as HTMLElement;
		});
		expect(
			[...box.querySelectorAll("li")].map((item) => item.textContent),
		).toEqual(["squash", "merge"]);
		expect(box.querySelector("li code")?.textContent).toBe("merge");
		const last = [...box.querySelectorAll("p")].at(-1);
		expect(last?.querySelector("br")).not.toBeNull();
		expect(last?.textContent?.split(/\s+/)).toEqual([
			"first",
			"line",
			"second",
			"line",
		]);
	});

	it("opens a menu to copy a message from when a finger holds it", async () => {
		const written: string[] = [];
		const previousClipboard = Object.getOwnPropertyDescriptor(
			navigator,
			"clipboard",
		);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: async (text: string) => void written.push(text) },
		});
		try {
			const view = await testing.openConversations([
				conversation({
					title: "Copy",
					messages: [message("user", "ok thanks")],
				}),
			]);
			const thread = view.getByRole("region", { name: "Copy" });
			const box = await waitFor(() => {
				const found = thread.querySelector(".aui-user-message-content");
				expect(found).not.toBeNull();
				return found as HTMLElement;
			});
			const hold = async (pointerType: string) => {
				await act(async () => {
					// Restore real timers before React flushes the menu's effects.
					jest.useFakeTimers();
					try {
						fireEvent.pointerDown(box, { pointerType });
						jest.advanceTimersByTime(600);
					} finally {
						jest.useRealTimers();
					}
				});
				fireEvent.pointerUp(box, { pointerType });
			};

			await hold("mouse");
			expect(view.queryByRole("menuitem", { name: "Copy" })).toBeNull();

			await hold("touch");
			fireEvent.click(await view.findByRole("menuitem", { name: "Copy" }));
			await waitFor(() => expect(written).toEqual(["ok thanks"]));
			await waitFor(() =>
				expect(view.queryByRole("menuitem", { name: "Copy" })).toBeNull(),
			);
		} finally {
			if (previousClipboard !== undefined) {
				Object.defineProperty(navigator, "clipboard", previousClipboard);
			} else {
				Reflect.deleteProperty(navigator, "clipboard");
			}
		}
	});

	it("keeps a message of a skill alone in the turn it comes in, unstuck, so it takes none of a turn's scroll", async () => {
		const view = await testing.openConversations([
			conversation({
				messages: [
					message("user", "fix the header"),
					message("agent", "Looking at it."),
					message("user", "/simplify"),
					message("agent", "Simplified it."),
					message("user", "/simplify and the footer"),
				],
			}),
		]);

		await waitFor(() => view.getByText("Simplified it."));
		const turns = [...document.querySelectorAll('[data-slot="aui_turn"]')];
		expect(turns.map((turn) => turn.firstElementChild?.textContent)).toEqual([
			expect.stringContaining("fix the header"),
			expect.stringContaining("/simplify and the footer"),
		]);
		const skill = view.getByText("/simplify").closest('[data-role="user"]');
		expect(skill?.closest('[data-slot="aui_turn"]')).toBe(turns[0]);
		expect(skill?.className).not.toContain("sticky");
	});

	it("scrolls the thread at once, even when asked to glide", async () => {
		const view = await testing.openConversations([
			conversation({ id: "c1", title: "Fix login" }),
		]);
		const thread = view.container.ownerDocument.querySelector(
			'[data-slot="aui_thread-viewport"]',
		) as HTMLElement;

		thread.scrollTo({ top: 40, behavior: "smooth" });

		// A glide would land on a later tick.
		expect(thread.scrollTop).toBe(40);
	});

	it("follows the bottom as an open timeline of work still going on grows, until the person scrolls up", async () => {
		// Resizes the page has no layout to make, as the timeline grows.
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
					title: "Run tests",
					status: "running",
					messages: [
						message("user", "run the tests"),
						message(
							"agent",
							tool({ command: "bun test", status: "in_progress" }),
						),
					],
				}),
			]);
			const thread = document.querySelector(
				'[data-slot="aui_thread-viewport"]',
			) as HTMLElement;
			const work = await waitFor(() => {
				const found = thread.querySelector<HTMLElement>(
					'[data-slot="work"] > [data-slot="collapsible"]',
				);
				expect(found).not.toBeNull();
				return found as HTMLElement;
			});
			let height = 1000;
			Object.defineProperty(thread, "scrollHeight", { get: () => height });
			Object.defineProperty(thread, "clientHeight", { get: () => 500 });
			// Model the browser's clamping for both assistant-ui and work follow.
			let top = 0;
			Object.defineProperty(thread, "scrollTop", {
				get: () => top,
				set: (next: number) => {
					top = Math.max(0, Math.min(next, height - 500));
				},
			});
			const scroll = async (top: number) => {
				thread.scrollTop = top;
				await act(async () => fireEvent.scroll(thread));
			};
			const grow = async (by: number) => {
				height += by;
				await act(async () => {
					for (const fire of watchers) {
						fire();
					}
				});
			};
			await scroll(500);

			// Opened mid-turn, even folded work keeps the latest in view.
			await grow(100);
			expect(thread.scrollTop).toBe(600);

			await scroll(600);
			toggle(work, true);
			await grow(200);
			expect(thread.scrollTop).toBe(800);

			await scroll(700);
			await grow(200);
			expect(thread.scrollTop).toBe(700);

			await scroll(1000);
			await grow(150);
			expect(thread.scrollTop).toBe(1150);
			expect(view.getAllByText(/Working/).length).toBeGreaterThan(0);
		} finally {
			globalThis.ResizeObserver = real;
		}
	});

	it("ends the last reply with why the agent stopped, the error folded until shown", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Broke",
				status: "failed",
				error: "Claude exited with code 1",
				messages: [message("user", "go"), message("agent", "On it.")],
			}),
		]);
		const thread = view.getByRole("region", { name: "Broke" });

		const line = await within(thread).findByRole("alert");
		expect(line.closest('[data-role="assistant"]')?.textContent).toContain(
			"On it.",
		);
		expect(within(line).getByText("The agent stopped")).toBeTruthy();
		expect(within(line).getByRole("button", { name: "Retry" })).toBeTruthy();
		expect(within(line).getByRole("button", { name: "Details" })).toBeTruthy();
		expect(within(line).queryByText("Claude exited with code 1")).toBeNull();
		await act(async () =>
			fireEvent.click(within(line).getByRole("button", { name: "Details" })),
		);
		expect(line.textContent).toContain("Claude exited with code 1");
		expect(within(line).getByRole("button", { name: "Hide" })).toBeTruthy();
		expect(within(line).getByRole("button", { name: "Copy" })).toBeTruthy();
		expect(
			view
				.getByRole("textbox", { name: "Message input" })
				.getAttribute("contenteditable"),
		).toBe("true");
	});

	it("retries a stopped agent by telling it to continue", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Broke",
				status: "failed",
				error: "Claude exited with code 1",
				messages: [message("user", "go"), message("agent", "On it.")],
			}),
		]);
		const thread = view.getByRole("region", { name: "Broke" });

		await act(async () =>
			fireEvent.click(
				await within(thread).findByRole("button", { name: "Retry" }),
			),
		);

		expect(testing.posted("/api/conversations/c1/prompt")).toEqual([
			{ method: "POST", body: { text: "Continue" } },
		]);
	});

	it("shows the idle-stop notice in the composer placeholder with no top banner", async () => {
		const view = await testing.openConversations([
			conversation({
				status: "stopped",
				stoppedIdle: "2026-10-14T10:00:00.000Z",
			}),
		]);

		expect(
			view.container.ownerDocument.querySelector('[data-slot="idle-banner"]'),
		).toBeNull();
		const box = await view.findByRole("textbox", { name: "Message input" });
		expect(box.getAttribute("aria-placeholder")).toBe(
			"Stopped after 30m idle. Send a message to continue.",
		);
	});

	it("shows where an agent waits to start in a composer ThreadBar and moves it to the front", async () => {
		const since = new Date(Date.now() - 5 * 60_000).toISOString();
		const view = await testing.openConversations([
			conversation({
				status: "starting",
				queue: { position: 3, of: 4, since, reason: "paused" },
			}),
		]);

		const bar = view.container.ownerDocument.querySelector(
			'[data-slot="queue-bar"]',
		);
		expect(bar).not.toBeNull();
		expect(bar?.querySelector("[data-thread-bar]")).not.toBeNull();
		expect(bar?.textContent).toContain("Waiting to start");
		expect(bar?.textContent).toContain("3rd of 4");
		expect(bar?.textContent).toContain("queue paused");
		expect(bar?.textContent).toContain("5m");
		expect(bar?.querySelector("svg")?.getAttribute("class")).toContain(
			"text-warning",
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Start next" })),
		);
		const moved = testing.posts.find((post) => post.path.includes("/position"));
		expect(moved?.method).toBe("PUT");
		expect(JSON.parse(String(moved?.body))).toEqual({ position: 1 });
	});

	it("marks a wait past a minute with warning tone and offers Open Queue", async () => {
		const since = new Date(Date.now() - 5 * 60_000).toISOString();
		const view = await testing.openConversations([
			conversation({
				status: "starting",
				queue: { position: 1, of: 1, since, reason: "no worker up" },
			}),
		]);

		const bar = view.container.ownerDocument.querySelector(
			'[data-slot="queue-bar"]',
		);
		expect(bar?.textContent).toContain("Waiting to start");
		expect(bar?.textContent).toContain("no worker up");
		expect(bar?.querySelector("svg")?.getAttribute("class")).toContain(
			"text-warning",
		);
		expect(
			view.getByRole("link", { name: /Open Queue/ }).getAttribute("href"),
		).toBe("#tasks");
	});

	it("uses info tone and no Queue link for a routine starting wait under a minute", async () => {
		const since = new Date(Date.now() - 20_000).toISOString();
		const view = await testing.openConversations([
			conversation({
				status: "starting",
				heldForTask: 3,
				queue: { position: 1, of: 1, since, reason: "starting" },
			}),
		]);

		const bar = view.container.ownerDocument.querySelector(
			'[data-slot="queue-bar"]',
		);
		expect(bar?.textContent).toContain("Waiting to start");
		expect(bar?.textContent).toContain("1st of 1");
		expect(bar?.textContent).toContain("starting");
		expect(bar?.querySelector("svg")?.getAttribute("class")).toContain(
			"text-info",
		);
		expect(view.queryByRole("link", { name: /Open Queue/ })).toBeNull();
	});

	it("shows a held task waiting on its blocker with info tone and no Start next button", async () => {
		const since = new Date(Date.now() - 30 * 60_000).toISOString();
		const view = await testing.openConversations([
			conversation({
				status: "starting",
				heldForTask: 3,
				queue: { position: 2, of: 2, since, reason: "waits on #2" },
			}),
		]);

		const bar = view.container.ownerDocument.querySelector(
			'[data-slot="queue-bar"]',
		);
		expect(bar?.textContent).toContain("Waiting to start");
		expect(bar?.textContent).toContain("2nd of 2");
		expect(bar?.textContent).toContain("waits on #2");
		expect(bar?.querySelector("svg")?.getAttribute("class")).toContain(
			"text-info",
		);
		expect(view.queryByRole("button", { name: "Start next" })).toBeNull();
		expect(view.queryByRole("link", { name: /Open Queue/ })).toBeNull();
	});

	it("shows a start failure with expandable details, Queue link, and Retry", async () => {
		const since = new Date().toISOString();
		const view = await testing.openConversations([
			conversation({
				status: "starting",
				heldForTask: 3,
				queue: {
					position: 1,
					of: 1,
					since,
					reason: "could not start: hook_failed: install exited 1",
				},
			}),
		]);

		const bar = view.container.ownerDocument.querySelector(
			'[data-slot="queue-bar"]',
		) as HTMLElement;
		expect(bar.textContent).toContain("Could not start");
		expect(bar.textContent).toContain("hook_failed: install exited 1");
		expect(bar.querySelector("svg")?.getAttribute("class")).toContain(
			"text-destructive",
		);
		expect(within(bar).queryByRole("link", { name: /Open Queue/ })).toBeNull();

		await act(async () =>
			fireEvent.click(within(bar).getByRole("button", { name: /Details/ })),
		);
		expect(
			within(bar).getByText("Fix what that says, then retry."),
		).toBeTruthy();
		expect(
			within(bar)
				.getByRole("link", { name: /Open Queue/ })
				.getAttribute("href"),
		).toBe("#tasks");

		await act(async () =>
			fireEvent.click(within(bar).getByRole("button", { name: "Retry" })),
		);
		const retried = testing.posts.find((post) =>
			post.path.includes("/api/todos/3/retry"),
		);
		expect(retried?.method).toBe("POST");
	});

	it("shows a removed blocker with destructive tone and navigation CTA", async () => {
		const since = new Date().toISOString();
		const view = await testing.openConversations([
			conversation({
				status: "starting",
				heldForTask: 3,
				queue: {
					position: 1,
					of: 1,
					since,
					reason: "needs you: #412",
				},
			}),
		]);

		const bar = view.container.ownerDocument.querySelector(
			'[data-slot="queue-bar"]',
		) as HTMLElement;
		expect(bar.textContent).toContain("Blocked by removed #412");
		expect(bar.textContent).toContain("unlink or restore to start");
		expect(bar.querySelector("svg")?.getAttribute("class")).toContain(
			"text-destructive",
		);
		expect(within(bar).getByRole("button", { name: /Open #3/ })).toBeTruthy();
	});

	it("keeps the default composer placeholder for an agent stopped otherwise", async () => {
		const view = await testing.openConversations([
			conversation({ status: "stopped" }),
		]);

		expect(
			view.container.ownerDocument.querySelector('[data-slot="idle-banner"]'),
		).toBeNull();
		const box = await view.findByRole("textbox", { name: "Message input" });
		expect(box.getAttribute("aria-placeholder")).toBe("Send a message...");
	});

	it("says a failed turn on a reply of its own when the thread holds none", async () => {
		const view = await testing.openConversations([
			conversation({ error: "Internal error" }),
		]);

		const line = await view.findByRole("alert");
		expect(line.textContent).toContain("The last turn failed");
		expect(line.closest('[data-role="assistant"]')).toBeTruthy();
		expect(view.queryByText("Internal error")).toBeNull();
	});

	it("clamps a long initial message whether entered through the composer or started from a task", async () => {
		const previousScroll = Object.getOwnPropertyDescriptor(
			HTMLElement.prototype,
			"scrollHeight",
		);
		const previousClient = Object.getOwnPropertyDescriptor(
			HTMLElement.prototype,
			"clientHeight",
		);
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get: () => 400,
		});
		Object.defineProperty(HTMLElement.prototype, "clientHeight", {
			configurable: true,
			get: () => 96,
		});
		try {
			const startText =
				"[SPLATES TASK long-task]\n\nsplates server started this task for queued task #7 from the queue, which lane 2 queued:\n\nVery long task body";
			const view = await testing.openConversations(
				[
					conversation({
						id: "composer",
						title: "Composer start",
						messages: [
							message("user", "line 1\nline 2\nline 3\nline 4\nline 5"),
						],
					}),
					conversation({
						id: "task",
						title: "long-task",
						messages: [{ ...message("user", startText), told: SERVER_TOLD }],
					}),
				],
				"composer",
				{
					todos: [
						todo({
							id: 7,
							subject: "Long task",
							text: "Paragraph one.\n\nParagraph two.\n\nParagraph three.",
						}),
					],
				},
			);

			const composerThread = view.getByRole("region", {
				name: "Composer start",
			});
			const userButton = await waitFor(() =>
				within(composerThread).getByRole("button", { name: "Show all" }),
			);
			const userClamped = userButton.querySelector(
				"[class*='max-h-24']",
			) as HTMLElement;
			expect(userClamped).not.toBeNull();
			expect(userClamped.className).toContain(CLAMP);
			expect(userClamped.className).toContain(CUT_FADE);
			await act(async () => fireEvent.click(userButton));
			expect(userButton.getAttribute("aria-expanded")).toBe("true");
			expect(userClamped.className).toContain("md:max-h-[50dvh]");

			await act(async () => fireEvent.click(view.getByText("long-task")));
			const taskThread = view.getByRole("region", { name: "long-task" });
			const card = await within(taskThread).findByRole("article", {
				name: "Task #7",
			});
			const cardButton = within(card).getByRole("button", { name: "Show all" });
			const cardClamped = card.querySelector(
				"[class*='max-h-24']",
			) as HTMLElement;
			expect(cardClamped).not.toBeNull();
			expect(cardClamped.className).toContain(CLAMP);
			expect(cardClamped.className).toContain(CUT_FADE);
			await act(async () => fireEvent.click(cardButton));
			expect(cardButton.getAttribute("aria-expanded")).toBe("true");
			expect(cardClamped.className).not.toContain(CLAMP);
		} finally {
			Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
			Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
			Object.defineProperties(HTMLElement.prototype, {
				...(previousScroll ? { scrollHeight: previousScroll } : {}),
				...(previousClient ? { clientHeight: previousClient } : {}),
			});
		}
	});
});
