import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { launcherOf } from "../agents";
import { FakeAgent, say } from "../agents/testing";
import { Scheduler } from "../workers/testing";
import type { ConversationPlacer } from "./host";
import { type Conversation, Conversations } from "./index";
import { IDLE_STOP } from "./state";
import { eventually, once, type SlotEvent, until } from "./testing";

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };
const DIR = "/repo/.git/splates/conversations";

describe("Conversations holding agent slots", () => {
	let fs: FakeFs;
	let timer: FakeTimer;
	let clock: FakeWallClock;
	let agent: FakeAgent;
	let limit: number;
	let scheduler: Scheduler;
	let placer: ConversationPlacer;
	let conversations: Conversations;

	beforeEach(async () => {
		fs = new FakeFs();
		for (const tree of [
			"/repo",
			"/repo-splates/login",
			"/repo-splates/signup",
			"/repo-splates/docs",
		]) {
			await fs.mkdir(tree);
		}
		timer = new FakeTimer();
		clock = new FakeWallClock(Date.parse("2026-12-01T10:00:00Z"));
		agent = new FakeAgent();
		limit = 2;
		scheduler = new Scheduler(
			{ workers: () => [{ id: "local", awake: true }] },
			clock,
			{ limit: () => limit },
		);
		placer = {
			events: scheduler.events,
			take: async (asked, signal) => {
				const grant = await scheduler.take(
					{ ...asked, project: "/repo" },
					signal,
				);
				return {
					worker: grant.worker,
					lost: grant.lost,
					drains: grant.drains,
					replaces: grant.replaces,
					dispose: grant.dispose,
					launch: agent.launch,
				};
			},
			hold: (asked, worker) => {
				const grant = scheduler.hold({ ...asked, project: "/repo" }, worker);
				return {
					worker: grant.worker,
					lost: grant.lost,
					drains: grant.drains,
					replaces: grant.replaces,
					dispose: grant.dispose,
					resume: launcherOf(agent.launch).resume,
				};
			},
			spot: (id) => {
				const entry = scheduler.spot(id);
				return entry === null
					? null
					: {
							position: entry.position,
							of: scheduler.queue().length,
							since: new Date(entry.since).toISOString(),
							reason: entry.reason,
						};
			},
			slots: () => ({ active: scheduler.active(), limit: limit }),
		};
		conversations = open();
	});

	afterEach(() => conversations.disposeAsync());

	const open = () =>
		new Conversations(DIR, [AGENT], {
			fs,
			timer,
			clock,
			ids: new CounterIdProvider(),
			launch: agent.launch,
			placer,
		});

	/** Starts an agent on `task` as the server's queue starts one. */
	const automatic = async (task: string) =>
		conversations.start("fake", {
			task,
			cwd: `/repo-splates/${task}`,
			automatic: true,
		});

	/** Starts an agent the person starts, on no task. */
	const own = async () => {
		const conversation = await conversations.start("fake", {
			task: null,
			cwd: "/repo",
		});
		await until(conversation, "idle");
		return conversation;
	};

	/** Has the agent's next turn end on `text`. */
	const replies = (text: string) => {
		agent.turn = async (client, sessionId) => {
			await client.sessionUpdate({ sessionId, update: say(text) });
			return "end_turn";
		};
	};

	const kinds = (conversation: Conversation) =>
		(conversation.state.slots ?? []).map((event: SlotEvent) =>
			event.kind === "slot-freed" ? `freed:${event.reason}` : "acquired",
		);

	it("records the slot an agent takes, with how many run and the limit", async () => {
		const conversation = await own();
		expect(conversation.state.slots).toEqual([
			{
				kind: "slot-acquired",
				active: 1,
				limit: 2,
				reengaged: false,
				at: "2026-12-01T10:00:00.000Z",
			},
		]);
	});

	it("holds an automatic first start while slots are full, letting the person's own past", async () => {
		const one = await automatic("login");
		const two = await automatic("signup");
		await until(one, "idle");
		await until(two, "idle");
		const three = await automatic("docs");
		await once(three, () => three.state.queue !== null);
		expect(three.state.queue?.reason).toBe("slots full (2/2)");

		const mine = await own();
		expect(mine.state.slots?.[0]).toMatchObject({ active: 3, limit: 2 });
		expect(three.state.status).toBe("starting");

		await mine.stop();
		await one.stop();
		await until(three, "idle");
		expect(kinds(three)).toEqual(["acquired"]);
	});

	it("keeps its slot while waiting on the person, freeing it once its turn ends on a Done card", async () => {
		const conversation = await own();
		replies("1. Which one?\n   Why.\n   - (a) This (chosen)\n");
		await conversation.prompt("look");
		await until(conversation, "idle");
		expect(scheduler.active()).toBe(1);

		replies("## ✅ Done: looked into it\n\nNothing to change.");
		await conversation.prompt("go");
		await until(conversation, "stopped");
		expect(scheduler.active()).toBe(0);
		expect(conversation.state.slots?.at(-1)).toMatchObject({
			kind: "slot-freed",
			reason: "done",
			active: 0,
		});
	});

	it("frees its slot on a Blocked card", async () => {
		const conversation = await own();
		replies("## ⏸ Blocked login: waiting on #812\n\nBack on the board.");
		await conversation.prompt("go");
		await until(conversation, "stopped");
		expect(kinds(conversation)).toEqual(["acquired", "freed:blocked"]);
	});

	it("frees its slot as merged once the turn that merged ends", async () => {
		const release = Promise.withResolvers<void>();
		agent.turn = async () => {
			await release.promise;
			return "end_turn";
		};
		const conversation = await automatic("login");
		await conversation.prompt("merge it");
		await until(conversation, "running");
		conversation.move(null, "/repo", null, null, { merged: true });
		release.resolve();
		await until(conversation, "stopped");
		expect(kinds(conversation)).toEqual(["acquired", "freed:merged"]);
	});

	it("frees its slot as removed when its task goes without merging", async () => {
		const conversation = await automatic("login");
		await until(conversation, "idle");
		conversation.move(null, "/repo");
		await until(conversation, "stopped");
		expect(kinds(conversation)).toEqual(["acquired", "freed:removed"]);
	});

	it("frees its slot when archived, stopped or left idle", async () => {
		const archived = await own();
		await archived.archive();
		expect(kinds(archived)).toEqual(["acquired", "freed:archived"]);

		const stopped = await own();
		await stopped.stop();
		expect(kinds(stopped)).toEqual(["acquired", "freed:stopped"]);

		const idle = await own();
		for (const entry of timer.timeouts) {
			if (!entry.disposed && entry.delay.ms === IDLE_STOP.ms) {
				entry.disposed = true;
				entry.callback();
			}
		}
		await until(idle, "stopped");
		expect(kinds(idle)).toEqual(["acquired", "freed:idle"]);
		expect(scheduler.active()).toBe(0);
	});

	it("frees its slot when its agent disconnects", async () => {
		const conversation = await own();
		await conversation.close("the agent hung up");
		expect(kinds(conversation)).toEqual(["acquired", "freed:disconnected"]);
	});

	it("marks it re-engaged when the person takes it up after it freed its slot, past the limit, until it frees again", async () => {
		limit = 1;
		const other = await own();
		const conversation = await own();
		await conversation.stop();
		expect(conversation.state.reengaged).toBeUndefined();

		await conversation.prompt("one more thing");
		await until(conversation, "idle");
		expect(conversation.state.slots?.at(-1)).toMatchObject({
			kind: "slot-acquired",
			reengaged: true,
			active: 2,
			limit: 1,
		});
		expect(conversation.state.reengaged).toEqual({
			at: "2026-12-01T10:00:00.000Z",
			over: true,
		});

		await conversation.stop();
		expect(conversation.state.reengaged).toBeUndefined();
		await other.stop();
	});

	it("never holds a re-engaged automatic conversation on the limit", async () => {
		limit = 1;
		const queued = await automatic("login");
		await until(queued, "idle");
		await queued.stop();
		await own();
		await queued.prompt("carry on");
		await until(queued, "idle");
		expect(scheduler.active()).toBe(2);
	});

	it("reads its slot events and re-engaged state back after a restart", async () => {
		const conversation = await own();
		await conversation.stop();
		await conversation.prompt("again");
		await until(conversation, "idle");
		await conversation.stop();
		await conversation.prompt("and again");
		await until(conversation, "idle");
		const kept = conversation.state.slots;
		await conversation.shutDown();

		const reread = open();
		const [read] = await reread.list();
		await eventually(() => (read?.state.slots?.length ?? 0) > 4);
		expect(read?.state.slots?.slice(0, 4)).toEqual(kept?.slice(0, 4));
		// The last run kept its slot as it went down: once its agent is not
		// taken back, the slot is freed, ending the re-engagement.
		expect(read?.state.slots?.at(-1)).toMatchObject({
			kind: "slot-freed",
			reason: "stopped",
		});
		expect(read?.state.reengaged).toBeUndefined();
		await reread.disposeAsync();
	});
});
