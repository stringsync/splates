import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ConversationState } from "@splates/server/conversations";
import { type Needing, need } from "@splates/server/plans/browser";
import { needOfExternal } from "@splates/server/plans/testing";
import type { RunState } from "@splates/server/ship";
import type { Details } from "@splates/server/tasks";
import { Notifier } from "./notifier";
import { Settings } from "./settings";
import { conversation, details, message } from "./testing";

describe("Notifier", () => {
	let settings: Settings;
	let focused: boolean;
	let notifier: Notifier;
	const runs = conversation({ id: "c1", title: "Fix", status: "running" });
	const fails = conversation({ id: "c2", title: "Lint", status: "running" });
	const beta = details({ task: "beta" });

	beforeEach(() => {
		Object.assign(FakeNotification, {
			permission: "default",
			answer: "granted",
			shown: [],
		});
		Object.assign(globalThis, { Notification: FakeNotification });
		settings = new Settings(localStorage);
		focused = false;
		notifier = new Notifier(settings, () => focused);
	});

	afterEach(() => {
		localStorage.clear();
		Reflect.deleteProperty(globalThis, "Notification");
	});

	it("tells nothing on its first look, then of a row that comes to wait", () => {
		expect(notifier.look([row(runs)], name, NOW)).toEqual([]);
		const asks = {
			...runs,
			ask: {
				type: "permission" as const,
				id: "t1",
				at: "2026-10-11T10:59:00.000Z",
				title: "rm -rf build",
				options: [],
			},
		};
		expect(
			notifier
				.look([row(asks)], name, NOW)
				.map(({ title, body }) => [title, body]),
		).toEqual([["Fix", "Wants to run: rm -rf build"]]);
		// One wait tells once, so a long one never nags.
		expect(notifier.look([row(asks)], name, NOW)).toEqual([]);
	});

	it("tells of a conversation that finishes its turn, with its last words, or fails", () => {
		notifier.look([row(runs), row(fails)], name, NOW);

		expect(
			notifier
				.look(
					[
						row({
							...runs,
							status: "idle",
							messages: [
								message(
									"agent",
									"\n## ✅ Merged **fix** onto `main`\n\nThe fix is in.",
								),
							],
						}),
						row({ ...fails, status: "failed", error: "agent exited" }),
					],
					name,
					NOW,
				)
				.map(({ title, body }) => [title, body]),
		).toEqual([
			["Fix", "✅ Merged fix onto main"],
			["Lint", "Failed: agent exited"],
		]);
	});

	it("tells only of the kinds the settings ask for", async () => {
		notifier.look([row(runs), row(fails)], name, NOW);
		await settings.set("notifications.waiting", false);

		expect(
			notifier
				.look(
					[
						row({ ...runs, status: "idle" }),
						row({ ...fails, status: "failed" }),
					],
					name,
					NOW,
				)
				.map(({ title, body }) => [title, body]),
		).toEqual([["Fix", "Its turn is over"]]);
	});

	it("tells nothing of an external agent's task that asks, as it asks in its own session", () => {
		notifier.look([row(null, beta)], name, NOW);

		expect(
			notifier.look(
				[row(null, { ...beta, ...quietOn("Which call?") })],
				name,
				NOW,
			),
		).toEqual([]);
	});

	it("tells nothing of a task left by archiving its conversation, the person's own doing", () => {
		const taken = { ...beta, takenBy: "c1" };
		notifier.look([row(null, taken)], name, NOW);

		expect(
			notifier.look(
				[
					{
						conversation: null,
						task: taken,
						need: needOfExternal(taken, [{ ...runs, archived: true }]),
					},
				],
				name,
				NOW,
			),
		).toEqual([]);
	});

	it("says in one plain line what a waiting row wants, under a short name", () => {
		const named = {
			...runs,
			title: "A conversation named by its whole first line",
		};
		notifier.look([row(named), row(reviewed("running"))], name, NOW);

		expect(
			notifier
				.look(
					[
						row({
							...named,
							ask: {
								type: "question",
								id: "q1",
								at: "2026-10-11T10:59:00.000Z",
								message: `**Which** of these should land first? ${"x".repeat(80)}`,
								fields: [],
							},
						}),
						row(reviewed("idle")),
					],
					name,
					NOW,
				)
				.map(({ title, body }) => [title, body]),
		).toEqual([
			[
				"A conversation named by its whole first…",
				`Asks: Which of these should land first? ${"x".repeat(39)}…`,
			],
			["Board", "Ready for review"],
		]);
	});

	it("tells once of a running conversation with no word for the quiet time", async () => {
		await settings.set("notifications.quietAfter", 5);
		const said = {
			...message("agent", "running the tests"),
			at: "2026-10-11T10:55:00.000Z",
			until: "2026-10-11T10:58:00.000Z",
		};
		const talked = { ...runs, messages: [said] };
		const later = Date.parse(said.until) + 5 * 60_000;
		notifier.look([row(talked)], name, later - 1);

		expect(
			notifier
				.look([row(talked)], name, later)
				.map(({ title, body }) => [title, body]),
		).toEqual([["Fix", "Quiet for 5 minutes"]]);
		expect(notifier.look([row(talked)], name, later + 60_000)).toEqual([]);
	});

	it("shows notices only while on and away from the page unless set to, opening the row on a click", async () => {
		const fix = row(conversation({ id: "c1", title: "Fix" }));
		const notice = { row: fix, title: "Fix finished", body: "Done" };
		const opened: Needing[] = [];

		notifier.show([notice], (each) => opened.push(each));
		expect(FakeNotification.shown).toEqual([]);

		await settings.set("notifications.on", true);
		focused = true;
		notifier.show([notice], (each) => opened.push(each));
		expect(FakeNotification.shown).toEqual([]);

		focused = false;
		notifier.show([notice], (each) => opened.push(each));
		const [shown] = FakeNotification.shown;
		expect([shown?.title, shown?.opts]).toEqual([
			"Fix finished",
			{ body: "Done", tag: "conversation c1" },
		]);
		shown?.onclick?.();
		expect(opened).toEqual([fix]);
		expect(shown?.closed).toBe(true);

		// In front too, once the settings say so.
		await settings.set("notifications.inFront", true);
		focused = true;
		notifier.show([notice], (each) => opened.push(each));
		expect(FakeNotification.shown).toHaveLength(2);
	});

	it("notifies for ship prompts, failures, and completions independently of agent notifications", async () => {
		const running = ship("r1", "running");
		expect(notifier.lookShips(null)).toEqual([]);
		expect(notifier.lookShips([running])).toEqual([]);

		const prompted = notifier.lookShips([
			ship("r1", "running", [
				{
					id: "publish",
					does: "Publish to npm",
					status: "waiting",
					prompts: [
						{
							id: "p1",
							prompt: { kind: "confirm", question: "Publish 1.4.0?" },
							at: 1,
						},
					],
				},
			]),
		]);
		expect(prompted.map(({ title, body }) => [title, body])).toEqual([
			["Ship needs you: Publish to npm", "@stringsync/mdom: Publish 1.4.0?"],
		]);

		const opened: string[] = [];
		// Agent notifications on alone does not show ship notices.
		await settings.set("notifications.on", true);
		notifier.showShips(prompted, (id) => opened.push(id));
		expect(FakeNotification.shown).toEqual([]);

		// Ship notifications on works even when agent notifications are off.
		await settings.set("notifications.on", false);
		await settings.set("notifications.ships.on", true);
		focused = true;
		notifier.showShips(prompted, (id) => opened.push(id));
		expect(FakeNotification.shown).toEqual([]);

		focused = false;
		notifier.showShips(prompted, (id) => opened.push(id));
		expect(FakeNotification.shown.map((each) => each.title)).toEqual([
			"Ship needs you: Publish to npm",
		]);
		FakeNotification.shown[0]?.onclick?.();
		expect(opened).toEqual(["r1"]);

		// Ship inFront works independently of agent inFront.
		await settings.set("notifications.ships.inFront", true);
		focused = true;
		const failed = notifier.lookShips([
			ship("r1", "failed", [
				{
					id: "publish",
					does: "Publish to npm",
					status: "failed",
					error: "2FA expired",
					prompts: [],
				},
			]),
		]);
		notifier.showShips(failed, (id) => opened.push(id));
		const done = notifier.lookShips([
			ship(
				"r1",
				"done",
				[
					{
						id: "publish",
						does: "Publish to npm",
						status: "done",
						prompts: [],
					},
				],
				"1.4.0",
			),
		]);
		notifier.showShips(done, (id) => opened.push(id));
		expect(
			FakeNotification.shown.map((each) => [each.title, each.opts.body]),
		).toEqual([
			["Ship needs you: Publish to npm", "@stringsync/mdom: Publish 1.4.0?"],
			["Ship failed: Publish to npm", "@stringsync/mdom: 2FA expired"],
			["Shipped", "@stringsync/mdom 1.4.0"],
		]);

		// Resetting on null (project switch) establishes a fresh baseline without spamming.
		expect(notifier.lookShips(null)).toEqual([]);
		expect(
			notifier.lookShips([
				ship("r2", "done", [
					{
						id: "publish",
						does: "Publish to npm",
						status: "done",
						prompts: [],
					},
				]),
			]),
		).toEqual([]);
	});
});

/** A browser that notifies, keeping what it was asked to show. */
class FakeNotification {
	static permission: NotificationPermission = "default";
	static answer: NotificationPermission = "granted";
	static shown: FakeNotification[] = [];
	static requestPermission = async () => {
		FakeNotification.permission = FakeNotification.answer;
		return FakeNotification.answer;
	};
	onclick: (() => void) | null = null;
	closed = false;
	constructor(
		readonly title: string,
		readonly opts: NotificationOptions,
	) {
		FakeNotification.shown.push(this);
	}
	close(): void {
		this.closed = true;
	}
}

const row = (
	held: ConversationState | null,
	task: Details | null = null,
): Needing => ({ conversation: held, task, need: need(task, held, NOW) });

/** A task whose agent, outside the page, went quiet an hour ago asking `text`. */
const quietOn = (text: string): Partial<Details> => ({
	activeAt: "2026-10-11T10:00:00.000Z",
	plan: `# t\n\n## Blocked\n\n- [ ] 1. ${text}\n`,
});

/** A conversation whose last reply asks for a review, running or not. */
const reviewed = (status: ConversationState["status"]): ConversationState =>
	conversation({
		id: "c3",
		title: "Board",
		status,
		messages: [
			message(
				"agent",
				'## 🔍 Ready to merge board onto main\n\nThe board fits at 390px.\n\nReply "merge", or say what to change.',
			),
		],
	});

const name = (each: Needing) =>
	each.conversation?.title ?? each.task?.task ?? "";

const NOW = Date.parse("2026-10-11T11:00:00.000Z");

const ship = (
	id: string,
	status: RunState["status"],
	steps: {
		id: string;
		does: string;
		status: RunState["targets"][number]["steps"][number]["status"];
		error?: string;
		prompts: RunState["targets"][number]["steps"][number]["prompts"];
	}[] = [
		{ id: "publish", does: "Publish to npm", status: "running", prompts: [] },
	],
	released?: string,
): RunState => ({
	id,
	started: 1,
	status,
	notes: [],
	targets: [
		{
			name: "@stringsync/mdom",
			command: "bin/mdom ship",
			dependencies: [],
			...(released !== undefined && { released }),
			steps: steps.map((step) => ({
				...step,
				dependencies: [],
				output: [],
			})),
		},
	],
});
