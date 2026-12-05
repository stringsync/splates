import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { AutopickBuddy } from "./auto-brand";
import { BuddyAvatar, BuddyStatusRow } from "./buddy-avatar";
import { NOD, noteSend } from "./buddy-listen";
import { NAP } from "./buddy-motion";
import {
	cleanup,
	conversation,
	fireEvent,
	message,
	render,
	Testing,
	tool,
	turn,
	waitFor,
	within,
} from "./testing";

describe("BuddyAvatar", () => {
	afterEach(cleanup);

	it("renders the stacked-plate buddy with a corner brand pin for every agent and a fallback bot mark", () => {
		const agents = [
			"claude",
			"gemini",
			"codex",
			"kimi",
			"antigravity",
			"opencode",
			"typesafe",
			"custom-agent",
		] as const;

		const rendered = agents.map((agent) => {
			const view = render(<BuddyAvatar agent={agent} name={agent} />);
			const root = view.container.querySelector('[data-slot="buddy-avatar"]');
			const pin = view.container.querySelector(
				'[data-slot="buddy-avatar-pin"]',
			);
			const result = {
				agent: root?.getAttribute("data-agent"),
				hasPinSvg: pin?.querySelector("svg") !== null,
				isBotFallback: pin?.querySelector("svg.lucide-bot") !== null,
			};
			view.unmount();
			return result;
		});

		expect(rendered).toEqual([
			{ agent: "claude", hasPinSvg: true, isBotFallback: false },
			{ agent: "gemini", hasPinSvg: true, isBotFallback: false },
			{ agent: "codex", hasPinSvg: true, isBotFallback: false },
			{ agent: "kimi", hasPinSvg: true, isBotFallback: false },
			{ agent: "antigravity", hasPinSvg: true, isBotFallback: false },
			{ agent: "opencode", hasPinSvg: true, isBotFallback: false },
			{ agent: "typesafe", hasPinSvg: true, isBotFallback: false },
			{ agent: "custom-agent", hasPinSvg: true, isBotFallback: true },
		]);
	});

	it.each([
		[0, 2],
		[1, 3],
		[4, 3],
	])("shows %i merges with the intended plate count", (mergeCount, total) => {
		const view = render(<BuddyAvatar agent="codex" mergeCount={mergeCount} />);
		const plates = view.container.querySelectorAll(
			"svg > rect, .buddy-inner > rect",
		);
		expect(plates).toHaveLength(total);
	});

	it("defaults to 32px with a proportionally scaled corner pin", () => {
		const view = render(<BuddyAvatar agent="gemini" name="Gemini" />);
		const root = view.container.querySelector(
			'[data-slot="buddy-avatar"]',
		) as HTMLElement | null;
		const pin = view.container.querySelector(
			'[data-slot="buddy-avatar-pin"]',
		) as HTMLElement | null;
		expect(root?.style.width).toBe("32px");
		expect(root?.style.height).toBe("32px");
		expect(pin?.style.width).toBe("17px");
		expect(pin?.style.height).toBe("17px");
	});

	it("keeps one set of parts across poses so each pose springs from the last", () => {
		const view = render(<BuddyAvatar agent="claude" state="idle" />);
		const root = () =>
			view.container.querySelector('[data-slot="buddy-avatar"]');
		const eyes = view.container.querySelector('[data-slot="buddy-eyes"]');
		const shown = () =>
			[...view.container.querySelectorAll(".buddy-lids[data-shown]")].map(
				(lids) => lids.getAttribute("data-slot"),
			);
		expect([root()?.getAttribute("data-state"), shown()]).toEqual(["idle", []]);

		view.rerender(<BuddyAvatar agent="claude" state="merged" />);
		expect([
			root()?.getAttribute("data-state"),
			root()?.getAttribute("data-moment"),
			shown(),
		]).toEqual(["merged", "hop", ["buddy-happy"]]);
		expect(view.container.querySelector('[data-slot="buddy-eyes"]')).toBe(eyes);

		view.rerender(<BuddyAvatar agent="claude" state="napping" />);
		expect(shown()).toEqual(["buddy-shut"]);
		view.rerender(<BuddyAvatar agent="claude" state="idle" />);
		expect(root()?.getAttribute("data-moment")).toBe("wake");
	});

	it("naps once idle long past, and stays awake while idle only briefly", () => {
		const agent = { id: "claude", name: "Claude" };
		const state = (since: number) => {
			const view = render(
				<BuddyStatusRow agent={agent} state="idle" idleSince={since} />,
			);
			const pose = view.container
				.querySelector('[data-slot="buddy-avatar"]')
				?.getAttribute("data-state");
			view.unmount();
			return pose;
		};
		expect([
			state(Date.now() - NAP.ms - 60_000),
			state(Date.now() - 60_000),
		]).toEqual(["napping", "idle"]);
	});

	it("plays no moment when it mounts straight into a pose", () => {
		const view = render(<BuddyAvatar agent="codex" state="merged" />);
		const root = view.container.querySelector('[data-slot="buddy-avatar"]');
		expect(root?.getAttribute("data-state")).toBe("merged");
		expect(root?.hasAttribute("data-moment")).toBe(false);
	});

	it("plays a moment across rows on a real change of the tracked pose, and settles after it", async () => {
		const working = render(
			<BuddyAvatar agent="gemini" state="testing" track="m-across" />,
		);
		working.unmount();
		const passed = render(
			<BuddyAvatar agent="gemini" state="passed" track="m-across" />,
		);
		const root = () =>
			passed.container.querySelector('[data-slot="buddy-avatar"]');
		expect(root()?.getAttribute("data-moment")).toBe("passed");
		await waitFor(
			() => expect(root()?.getAttribute("data-state")).toBe("working"),
			{ timeout: 3000 },
		);
		passed.unmount();

		const again = render(
			<BuddyAvatar agent="gemini" state="passed" track="m-across" />,
		);
		const remounted = again.container.querySelector(
			'[data-slot="buddy-avatar"]',
		);
		expect([
			remounted?.getAttribute("data-state"),
			remounted?.hasAttribute("data-moment"),
		]).toEqual(["working", false]);
	});
});

describe("Living Buddy in conversation threads", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	it("renders a single living Buddy on the latest assistant turn and keeps earlier turns clean", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Multi turn",
				agent: "gemini",
				messages: [
					message("user", "First question"),
					message("agent", "First answer."),
					message("user", "Second question"),
					message("agent", "Second answer."),
				],
			}),
		]);
		const thread = await waitFor(() =>
			view.getByRole("region", { name: "Multi turn" }),
		);
		await waitFor(() => expect(thread.textContent).toContain("Second answer."));

		const avatars = thread.querySelectorAll('[data-slot="buddy-avatar"]');
		expect(avatars).toHaveLength(1);
		expect(avatars[0]?.getAttribute("data-agent")).toBe("gemini");
		expect(avatars[0]?.getAttribute("data-state")).toBe("idle");
		expect(
			avatars[0]?.closest('[data-slot="aui_assistant-message-root"]')
				?.textContent,
		).toContain("Second answer.");
	});

	it("rides inside the active working row with the shared spinner and moves down when a new turn starts", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Live thread",
				agent: "claude",
				messages: [
					message("user", "Check the icon"),
					message("agent", "Looks clean."),
				],
			}),
		]);
		const thread = await waitFor(() =>
			view.getByRole("region", { name: "Live thread" }),
		);
		await waitFor(() => expect(thread.textContent).toContain("Looks clean."));
		expect(
			thread
				.querySelector('[data-slot="buddy-avatar"]')
				?.getAttribute("data-state"),
		).toBe("idle");

		await testing.say({
			...turn(
				[tool({ id: "t1", command: "bun test", status: "in_progress" })],
				{
					status: "running",
				},
			),
			title: "Live thread",
			agent: "claude",
		});
		await waitFor(() => within(thread).getByText(/^Working/));

		const avatars = thread.querySelectorAll('[data-slot="buddy-avatar"]');
		expect(avatars).toHaveLength(1);
		expect(avatars[0]?.getAttribute("data-state")).toBe("testing");
		const workRow = thread.querySelector('[data-slot="work"]');
		expect(workRow?.contains(avatars[0] as Node)).toBe(true);
		expect(workRow?.querySelector("svg.animate-spin")).not.toBeNull();
	});

	it("shows happy squint eyes when the latest turn merged a task", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Merged turn",
				agent: "codex",
				messages: [
					...["spacing", "labels", "colors"].flatMap((task) => [
						message("user", `Land the ${task} fix`),
						message(
							"agent",
							`## ✅ Merged ${task} onto main\n\nUpdated the ${task}.`,
						),
					]),
					message("user", "Land the header fix"),
					message(
						"agent",
						"## ✅ Merged header onto main\n\nThe header wraps cleanly now.",
					),
				],
			}),
		]);
		const thread = await waitFor(() =>
			view.getByRole("region", { name: "Merged turn" }),
		);
		await waitFor(() =>
			expect(
				thread
					.querySelector('[data-slot="buddy-avatar"]')
					?.getAttribute("data-state"),
			).toBe("merged"),
		);

		const status = thread.querySelector('[data-slot="buddy-status"]');
		expect(status?.textContent).toContain("Merged onto main · 4 merges here");
		expect(status?.querySelectorAll("svg > rect")).toHaveLength(1);
		expect(
			thread
				.querySelector('[data-slot="buddy-eyes"]')
				?.getAttribute("data-expression"),
		).toBe("merged");
	});
});

describe("Buddy waiting on the user", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	it("stays in the bottom status row, waiting, when the turn ends on a question", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Asking",
				agent: "claude",
				messages: [
					message("user", "Retire the endpoint"),
					message(
						"agent",
						"1. Should the old upload endpoint stay for a release?\n   - (a) Keep it for one release (chosen)\n   - (b) Remove it now",
					),
				],
			}),
		]);
		const thread = await waitFor(() =>
			view.getByRole("region", { name: "Asking" }),
		);
		await waitFor(() =>
			expect(
				[...thread.querySelectorAll('[data-slot="buddy-avatar"]')].map(
					(buddy) => [
						buddy.closest('[data-slot="buddy-status"]') !== null,
						buddy.getAttribute("data-state"),
					],
				),
			).toEqual([[true, "waiting"]]),
		);
	});
});

describe("AutopickBuddy", () => {
	afterEach(cleanup);

	it("pins Autopick's spark on the buddy in place of an agent mark", () => {
		const view = render(<AutopickBuddy size={56} />);
		const root = view.container.querySelector('[data-slot="buddy-avatar"]');
		const pin = view.container.querySelector('[data-slot="buddy-avatar-pin"]');
		expect({
			agent: root?.getAttribute("data-agent"),
			floats: root?.classList.contains("buddy-greet-float"),
			twinkles: pin?.querySelector("svg.buddy-spark-twinkle") !== null,
		}).toEqual({ agent: "auto", floats: true, twinkles: true });
	});
});

describe("BuddyStatusRow listening", () => {
	afterEach(cleanup);

	it("turns toward the composer while the user writes, keeping the row's own state", () => {
		const view = render(
			<BuddyStatusRow
				agent={{ id: "claude", name: "Claude", track: "t" }}
				state="merged"
				listening
			/>,
		);
		const row = view.container.querySelector('[data-slot="buddy-status"]');
		const avatar = view.container.querySelector('[data-slot="buddy-avatar"]');
		expect([
			row?.getAttribute("data-state"),
			avatar?.getAttribute("data-state"),
		]).toEqual(["merged", "listening"]);
	});

	it("nods once just after a send, only on the live Buddy", async () => {
		noteSend(Date.now());
		const view = render(
			<>
				<BuddyAvatar agent="claude" track="live" />
				<BuddyAvatar agent="claude" />
			</>,
		);
		const nods = () =>
			[...view.container.querySelectorAll('[data-slot="buddy-avatar"]')].map(
				(avatar) => avatar.hasAttribute("data-nod"),
			);
		expect(nods()).toEqual([true, false]);
		await waitFor(() => expect(nods()).toEqual([false, false]), {
			timeout: NOD.ms + 500,
		});
	});
});

describe("BuddyStatusRow offering the next conversation", () => {
	afterEach(cleanup);

	it("names the next conversation and opens it on a tap, with a hop on landing", async () => {
		const opened: string[] = [];
		const view = render(
			<BuddyStatusRow
				agent={{ id: "claude", name: "Claude" }}
				state="working"
				next={{ title: "Learn tab lessons", go: () => opened.push("learn") }}
			/>,
		);
		const row = view.getByRole("button", { name: /Next: Learn tab lessons/ });
		fireEvent.click(row);
		await waitFor(() => expect(opened).toEqual(["learn"]));
		cleanup();
		const landed = render(
			<BuddyStatusRow agent={{ id: "claude", name: "Claude" }} state="idle" />,
		);
		expect(
			landed.container
				.querySelector('[data-slot="buddy-avatar"]')
				?.hasAttribute("data-hop"),
		).toBe(true);
	});

	it("stays a plain status line with nothing to offer", () => {
		const view = render(
			<BuddyStatusRow agent={{ id: "claude", name: "Claude" }} state="idle" />,
		);
		expect(view.queryByRole("button")).toBeNull();
		expect(view.container.textContent).not.toContain("Next");
	});
});
