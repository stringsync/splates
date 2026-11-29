import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeTimer } from "core/time/testing";
import { laneAdd, laneQueue, taskAdd, taskUpdate } from "../board";
import type { QueueSpot } from "../conversations";
import { Testing } from "../testing";
import { queueAdd, queueRemove } from "./commands";
import {
	type HeldConversation,
	type HeldConversations,
	QueueRunner,
	type QueueStart,
} from "./runner";
import { FakeAdmission, FakePicker, GOVERNED, GOVERNED_SINCE } from "./testing";

describe("QueueRunner", () => {
	let deps: Testing;
	let started: QueueStart[];
	/**
	 * What a start does once counted: take its queued task, naming its held
	 * conversation, as `splates add --task --held` does.
	 */
	let starting: (start: QueueStart) => Promise<void>;
	let runner: QueueRunner;
	/** Every start under way, for `settled` to wait out. */
	let pending: Promise<void>[];
	let held: FakeHeld;
	let picker: FakePicker;
	let timer: FakeTimer;
	/** Whether the runner is paused, as the server's records say. */
	let paused: boolean;
	/** Whether the machine's load holds the queue back. */
	let overloaded: boolean;
	/** Whether the quota reserve holds agent-queued tasks. */
	let reserved: boolean;
	/** Why a benchmark holds every start, or null. */
	let benchmark: string | null;
	/** The deferred tasks sent back to their conversations, by id. */
	let resumed: number[];
	/** The governor's admission gate, where a test wires one. */
	let gate: FakeAdmission | undefined;

	/** Waits out every start under way, and the runner's note that it ended. */
	const settled = async (): Promise<void> => {
		await Promise.allSettled(pending);
		await Bun.sleep(0);
	};

	/** Lets the gap after the last start pass, waiting out what that starts. */
	const gapPasses = async (): Promise<void> => {
		timer.fireTimeouts();
		await runner.sweep();
		await settled();
	};

	const watch = (): QueueRunner =>
		QueueRunner.watch({
			queued: () => deps.tasks.stored(),
			tasks: async () => (await deps.service.list()).map(({ task }) => task),
			picker,
			start: (each) => {
				started.push(each);
				const start = starting(each);
				pending.push(start);
				return start;
			},
			resume: async (task) => {
				resumed.push(task.id);
				return true;
			},
			held,
			paused: () => paused,
			overloaded: () => overloaded,
			...(gate === undefined ? {} : { admission: gate }),
			benchmark: () => benchmark,
			reserve: async () =>
				reserved
					? { reserve: 0.25, agents: [], frees: "2026-11-23T15:00:00Z" }
					: null,
			log: new MemoryLogger(),
			timer,
		});

	beforeEach(async () => {
		deps = await Testing.open();
		started = [];
		pending = [];
		held = new FakeHeld();
		picker = new FakePicker();
		timer = new FakeTimer();
		paused = false;
		overloaded = false;
		reserved = false;
		benchmark = null;
		resumed = [];
		gate = undefined;
		starting = async (each) => {
			await (await deps.tasks.find(each.queued.id)).take(each.task);
			if (each.held !== undefined) {
				held.hand(each.held);
			}
		};
		runner = watch();
		// `watch` checks the queue at once; left running, that check can read
		// a test's tasks as it queues them and start them before the test does
		await runner.sweep();
	});

	afterEach(async () => {
		runner.dispose();
		await deps[Symbol.asyncDispose]();
	});

	it("starts a deferred task in a fresh conversation once its blockers merge instead of waking the old thread", async () => {
		const blocker = await deps.tasks.add("Build the client", null);
		const deferred = await deps.tasks.add("Retry on 413", null);
		await deferred.defer(
			{
				why: "Needs the client.",
				blockedBy: [blocker.id],
			},
			{ task: "alpha", conversation: "talk" },
		);
		// Even a legacy deferred task with notify set must not wake its old conversation.
		await deps.tasks.revise(deferred.id, (state) =>
			state.deferred === undefined
				? state
				: { ...state, deferred: { ...state.deferred, notify: true } },
		);
		await queueAdd(deps, [deferred.id]);

		await runner.sweep();
		expect(resumed).toEqual([]);
		expect(started).toEqual([]);

		await (await deps.tasks.find(blocker.id)).remove("abc123");
		await runner.sweep();
		await settled();

		expect(resumed).toEqual([]);
		expect(started.map(({ queued }) => queued.id)).toEqual([deferred.id]);
	});

	it("still notifies an open taken task whose blocker-add blockers ended", async () => {
		const blocker = await deps.tasks.add("Build the client", null);
		const open = await deps.tasks.add("Retry on 413", null);
		await open.take("alpha");
		await open.block({
			blockedBy: [blocker.id],
			task: "alpha",
			conversation: "talk",
		});

		await runner.sweep();
		expect(resumed).toEqual([]);

		await (await deps.tasks.find(blocker.id)).remove("abc123");
		await runner.sweep();
		await runner.sweep();
		await settled();

		expect(resumed).toEqual([open.id]);
		expect(started).toEqual([]);
	});

	it("starts nothing that is not queued", async () => {
		await taskAdd(deps, "Totals first", null, {
			assignee: { agent: "claude" },
		});

		await runner.sweep();

		expect(started).toEqual([]);
	});

	it("starts queued tasks in dependency order, once each, on the model each names or Autopick's", async () => {
		await taskAdd(deps, "Breakdowns", null, {
			assignee: { agent: "claude", model: "sonnet" },
		});
		await taskAdd(deps, "Totals first", null);
		await taskUpdate(deps, 1, { blockedBy: [2] });
		await queueAdd(deps, [1, 2]);

		await runner.sweep();
		await settled();
		await runner.sweep();

		expect(
			started.map(({ task, queued, pick }) => ({
				task,
				number: queued.id,
				pick,
			})),
		).toEqual([{ task: "totals-first", number: 2, pick: { agent: "claude" } }]);
	});

	it("starts a queued lane's tasks as their blockers land, and keeps one blocked outside it queued", async () => {
		await laneAdd(deps, "Licensing");
		await taskAdd(deps, "Store licenses", null, { lane: 1 });
		await taskAdd(deps, "Check them", null, { lane: 1, blockedBy: [1] });
		await taskAdd(deps, "Elsewhere", null);
		await taskAdd(deps, "Bill them", null, { lane: 1, blockedBy: [3] });
		await laneQueue(deps, 1, true);

		await runner.sweep();
		await settled();

		expect(started.map(({ queued }) => queued.id)).toEqual([1]);
		expect((await deps.tasks.find(2)).state.stage).toBe("queued");
		expect((await deps.tasks.find(4)).state.stage).toBe("queued");

		await (await deps.tasks.find(1)).remove("abc123");
		await gapPasses();

		expect(started.map(({ queued }) => queued.id)).toEqual([1, 2]);
	});

	it("asks the agent to groom an ungroomed task in Backlog before working it, and not one in a lane", async () => {
		await taskAdd(deps, "Raw", null);
		await taskAdd(deps, "Groomed", null, { lane: "new" });
		await queueAdd(deps, [1, 2]);

		await runner.sweep();
		await settled();
		await gapPasses();

		const prompts = new Map(
			started.map(({ queued, prompt }) => [queued.id, prompt]),
		);
		expect(prompts.get(1)).toContain("Groom it first");
		expect(prompts.get(2)).not.toContain("Groom it first");
	});

	it("starts nothing while paused, saying so on each held conversation, and starts them on the sweep after a resume", async () => {
		await taskAdd(deps, "One", null, { assignee: { agent: "claude" } });
		await taskAdd(deps, "Two", null, {
			blockedBy: [1],
			assignee: { agent: "claude" },
		});
		await queueAdd(deps, [1, 2]);
		paused = true;

		await runner.sweep();
		await settled();
		expect(started).toEqual([]);
		expect(held.placed()).toEqual([
			{ queued: 1, position: 1, reason: "paused" },
		]);

		paused = false;
		await runner.sweep();
		await settled();
		expect(started.map(({ queued }) => queued.id)).toEqual([1]);
	});

	it("starts nothing while a benchmark holds the machine, saying why on each held conversation, and starts once it ends", async () => {
		await taskAdd(deps, "One", null, { assignee: { agent: "claude" } });
		await queueAdd(deps, [1]);
		benchmark = "waiting for benchmark: vexml render";
		overloaded = true;

		await runner.sweep();
		await settled();
		expect(started).toEqual([]);
		expect(held.placed()).toEqual([
			{ queued: 1, position: 1, reason: "waiting for benchmark: vexml render" },
		]);

		benchmark = null;
		overloaded = false;
		await runner.sweep();
		await settled();
		expect(started.map(({ queued }) => queued.id)).toEqual([1]);
	});

	it("holds an agent-queued task inside the quota reserve, never the person's, and starts it once a window frees up", async () => {
		await taskAdd(deps, "Mine", null, { assignee: { agent: "claude" } });
		await taskAdd(deps, "Theirs", null, { assignee: { agent: "claude" } });
		await queueAdd(deps, [1]);
		await queueAdd(deps, [2], {
			by: {
				by: "agent",
				conversation: "c1",
				task: null,
				root: { conversation: "c0", task: null },
			},
		});
		reserved = true;

		await runner.sweep();
		await settled();
		expect(started.map(({ queued }) => queued.id)).toEqual([1]);
		expect([...runner.holds().keys()]).toEqual([2]);

		reserved = false;
		await gapPasses();
		expect(started.map(({ queued }) => queued.id)).toEqual([1, 2]);
		expect(runner.holds().size).toBe(0);
	});

	it("starts nothing while the machine is overloaded, saying so, and starts on the sweep after the load falls", async () => {
		await taskAdd(deps, "One", null, { assignee: { agent: "claude" } });
		await queueAdd(deps, [1]);
		overloaded = true;

		await runner.sweep();
		await settled();
		expect(started).toEqual([]);
		expect(held.placed()).toEqual([
			{ queued: 1, position: 1, reason: "machine busy" },
		]);

		overloaded = false;
		await runner.sweep();
		await settled();
		expect(started.map(({ queued }) => queued.id)).toEqual([1]);
	});

	it("while the governor governs, asks its gate instead of the load, saying why each waits and since when", async () => {
		await taskAdd(deps, "One", null, { assignee: { agent: "claude" } });
		await taskAdd(deps, "Two", null, { assignee: { agent: "claude" } });
		await queueAdd(deps, [1, 2]);
		runner.dispose();
		gate = new FakeAdmission();
		runner = watch();
		// The per-project load hold would hold everything: it is not asked.
		overloaded = true;

		await runner.sweep();
		await settled();
		expect(started).toEqual([]);
		expect(held.placed()).toEqual([
			{ queued: 1, position: 1, reason: GOVERNED },
			{ queued: 2, position: 2, reason: GOVERNED },
		]);
		expect([...held.spots.values()][0]?.since).toBe(
			new Date(GOVERNED_SINCE).toISOString(),
		);
		expect(runner.demand()).toMatchObject({
			ready: 2,
			starting: 0,
			busy: false,
		});

		gate.admitted.add(1);
		await runner.sweep();
		await settled();
		expect(started.map(({ queued }) => queued.id)).toEqual([1]);
		expect(gate.taken).toEqual([1]);
	});

	it("holds every start for a benchmark ahead of the governor's gate, which takes none meanwhile", async () => {
		await taskAdd(deps, "One", null, { assignee: { agent: "claude" } });
		await queueAdd(deps, [1]);
		runner.dispose();
		gate = new FakeAdmission();
		gate.admitted.add(1);
		runner = watch();
		benchmark = "waiting for benchmark: vexml render";

		await runner.sweep();
		await settled();
		expect(started).toEqual([]);
		expect(gate.taken).toEqual([]);
		expect(held.placed()).toEqual([
			{ queued: 1, position: 1, reason: "waiting for benchmark: vexml render" },
		]);

		benchmark = null;
		await runner.sweep();
		await settled();
		expect(started.map(({ queued }) => queued.id)).toEqual([1]);
	});

	it("withdraws what leaves the line, and starts at once as legacy when the gate stops governing", async () => {
		await taskAdd(deps, "One", null, { assignee: { agent: "claude" } });
		await taskAdd(deps, "Two", null, { assignee: { agent: "claude" } });
		await queueAdd(deps, [1, 2]);
		runner.dispose();
		gate = new FakeAdmission();
		runner = watch();
		await runner.sweep();
		await settled();
		expect(started).toEqual([]);

		await queueRemove(deps, [1]);
		await runner.sweep();
		expect(gate.withdrawn).toEqual([1]);

		gate.governing = () => false;
		await runner.sweep();
		await settled();
		expect(started.map(({ queued }) => queued.id)).toEqual([2]);
	});

	it("tells what wanted to start against what was let start, for the governor's counts", async () => {
		await taskAdd(deps, "One", null, { assignee: { agent: "claude" } });
		await taskAdd(deps, "Two", null, { assignee: { agent: "claude" } });
		await queueAdd(deps, [1, 2]);
		overloaded = true;

		await runner.sweep();
		await settled();
		expect(runner.demand()).toEqual({
			ready: 2,
			reserved: 0,
			starting: 0,
			busy: true,
			paused: false,
		});

		overloaded = false;
		starting = () => new Promise<void>(() => {});
		await runner.sweep();
		expect(runner.demand()).toEqual({
			ready: 1,
			reserved: 0,
			starting: 1,
			busy: false,
			paused: false,
		});
	});

	it("starts queued tasks nothing blocks one at a time, a gap apart, with at most two starting at once", async () => {
		await taskAdd(deps, "One", null);
		await taskAdd(deps, "Two", null);
		await taskAdd(deps, "Three", null);
		await queueAdd(deps, [1, 2, 3]);
		/** Ends each start once the test says, by queued task. */
		const finish = new Map<number, () => void>();
		starting = (each) =>
			new Promise<void>((resolve) => {
				finish.set(each.queued.id, resolve);
			}).then(async () => {
				await (await deps.tasks.find(each.queued.id)).take(each.task);
			});
		const ids = () => started.map(({ queued }) => queued.id);

		await runner.sweep();
		await runner.sweep();
		expect(ids()).toEqual([1]);

		timer.fireTimeouts();
		await runner.sweep();
		expect(ids()).toEqual([1, 2]);

		// Two are starting, so the third waits past the gap for one to end.
		timer.fireTimeouts();
		await runner.sweep();
		expect(ids()).toEqual([1, 2]);

		finish.get(1)?.();
		await pending[0];
		await Bun.sleep(0);
		await runner.sweep();
		expect(ids()).toEqual([1, 2, 3]);

		finish.get(2)?.();
		finish.get(3)?.();
		await settled();
	});

	it("tries a refused queued task again after a wait that doubles with each refusal", async () => {
		await taskAdd(deps, "Totals first", null);
		await queueAdd(deps, [1]);
		starting = async () => {
			throw new Error("index.lock exists");
		};
		/** Lets a sweep of the clock go by, waiting out what it starts. */
		const sweep = async (): Promise<void> => {
			timer.fireTimeouts();
			timer.fireIntervals();
			await runner.sweep();
			await settled();
		};

		await runner.sweep();
		await settled();
		expect(started).toHaveLength(1);

		await sweep();
		expect(started).toHaveLength(2);

		await sweep();
		expect(started).toHaveLength(2);
		await sweep();
		expect(started).toHaveLength(3);

		starting = async (each) => {
			await (await deps.tasks.find(each.queued.id)).take(each.task);
		};
		await sweep();
		await sweep();
		await sweep();
		expect(started).toHaveLength(3);
		await sweep();
		expect(started).toHaveLength(4);
	});

	it("tries a refused queued task again at once when it changes", async () => {
		await taskAdd(deps, "Totals first", null);
		await queueAdd(deps, [1]);
		starting = async () => {
			throw new Error("hook_failed");
		};

		await runner.sweep();
		await settled();
		await runner.sweep();
		await settled();
		expect(started).toHaveLength(1);

		await taskUpdate(deps, 1, { text: "with the hook fixed" });
		timer.fireTimeouts();
		await runner.sweep();
		expect(started).toHaveLength(2);
	});

	it("says on its held conversation why a start was refused, and tries it again once asked", async () => {
		await taskAdd(deps, "Totals first", null);
		await queueAdd(deps, [1]);
		starting = async () => {
			throw new Error("hook_failed: install exited 1\nat line 3");
		};

		await runner.sweep();
		await settled();
		await runner.sweep();
		expect(held.placed()).toEqual([
			{
				queued: 1,
				position: 1,
				reason: "could not start: hook_failed: install exited 1",
			},
		]);

		starting = async () => {};
		timer.fireTimeouts();
		await runner.retry(1);
		expect(started).toHaveLength(2);
	});

	it("holds a conversation only for a queued task that can start, none for one waiting on another", async () => {
		await taskAdd(deps, "Breakdowns", null);
		await taskAdd(deps, "Totals first", null);
		await taskAdd(deps, "Someday", null);
		await taskUpdate(deps, 1, { blockedBy: [2] });
		await queueAdd(deps, [1, 2]);
		starting = () => new Promise(() => {});

		await runner.sweep();

		expect(started.map(({ queued }) => queued.id)).toEqual([2]);
		expect(held.placed()).toEqual([
			{ queued: 2, position: 1, reason: "starting" },
		]);

		await runner.sweep();
		expect(held.held).toHaveLength(1);
		expect((await deps.tasks.find(1)).state.stage).toBe("queued");
	});

	it("keeps queued a task waiting on one neither queued nor running, starting that once it is queued", async () => {
		await taskAdd(deps, "Breakdowns", null);
		await taskAdd(deps, "Totals first", null);
		await taskUpdate(deps, 1, { blockedBy: [2] });
		await queueAdd(deps, [1]);

		await runner.sweep();

		expect(started).toEqual([]);
		expect(held.held).toEqual([]);
		const waiting = (await deps.tasks.find(1)).state;
		expect(waiting.stage).toBe("queued");
		expect(waiting.unqueuedFor).toBeUndefined();

		starting = () => new Promise(() => {});
		await queueAdd(deps, [2]);
		await runner.sweep();

		expect(started.map(({ queued }) => queued.id)).toEqual([2]);
		expect((await deps.tasks.find(1)).state.stage).toBe("queued");
	});

	it("starts a task whose blocker was removed without merging, telling its agent", async () => {
		await taskAdd(deps, "Totals first", null);
		await taskAdd(deps, "Breakdowns", null);
		await queueAdd(deps, [2]);
		await (await deps.tasks.find(1)).remove();
		// As a record from before removing a blocker dropped its link.
		await deps.tasks.revise(2, (state) => ({
			...state,
			blockersLost: [{ id: 1, subject: "Totals first" }],
		}));

		await runner.sweep();

		expect(started.length).toBe(1);
		const waiting = (await deps.tasks.find(2)).state;
		expect(waiting.blockersLost?.map((gone) => gone.id)).toEqual([1]);
	});

	it("keeps a chain queued whole when the task at its root is not queued", async () => {
		await taskAdd(deps, "Charts", null);
		await taskAdd(deps, "Breakdowns", null);
		await taskAdd(deps, "Totals first", null);
		await taskUpdate(deps, 1, { blockedBy: [2] });
		await taskUpdate(deps, 2, { blockedBy: [3] });
		await queueAdd(deps, [1, 2]);

		await runner.sweep();

		expect(started).toEqual([]);
		const [one, two] = await Promise.all([
			deps.tasks.find(1),
			deps.tasks.find(2),
		]);
		expect([one.state.stage, two.state.stage]).toEqual(["queued", "queued"]);
	});

	it("hands a queued task's held conversation to its start, keeping it until it takes the task", async () => {
		await taskAdd(deps, "Totals first", null);
		await queueAdd(deps, [1]);
		await runner.sweep();
		const [conversation] = held.held;

		await settled();
		await runner.sweep();

		expect(started.map((each) => each.held)).toEqual([conversation?.id]);
		expect(held.dropped).toEqual([]);

		held.release(conversation?.id ?? "");
		await runner.sweep();
		expect(held.held).toEqual([]);
	});

	it("drops a held conversation once its task is unqueued, taken another way, or blocked again", async () => {
		await taskAdd(deps, "Unqueued", null, { assignee: { agent: "claude" } });
		await taskAdd(deps, "Taken", null, { assignee: { agent: "claude" } });
		await taskAdd(deps, "Blocked", null, { assignee: { agent: "claude" } });
		await taskAdd(deps, "Blocker", null, { assignee: { agent: "claude" } });
		await queueAdd(deps, [1, 2, 3]);
		starting = async () => {
			throw new Error("hook_failed");
		};
		await runner.sweep();
		await settled();
		expect(held.held).toHaveLength(3);

		await queueRemove(deps, [1]);
		await (await deps.tasks.find(2)).take("by-hand");
		await (await deps.tasks.find(4)).take("blocker");
		await taskUpdate(deps, 3, { blockedBy: [4] });
		await runner.sweep();

		expect(held.dropped).toEqual(["h1", "h2", "h3"]);
		expect(held.held).toEqual([]);
	});

	it("holds no conversation for a task that names no agent while it waits for room, so none sits at an agent Autopick only guessed", async () => {
		await taskAdd(deps, "One", null);
		await taskAdd(deps, "Two", null);
		await queueAdd(deps, [1, 2]);
		paused = true;

		await runner.sweep();
		await settled();

		expect(held.held).toEqual([]);

		paused = false;
		await runner.sweep();
		await settled();

		expect(started.map(({ queued }) => queued.id)).toEqual([1]);
		expect(held.held.map((each) => each.queued)).toEqual([1]);
	});

	it("holds another on the agent its task names once that changes", async () => {
		await taskAdd(deps, "Totals first", null);
		await queueAdd(deps, [1]);
		starting = async () => {
			throw new Error("hook_failed");
		};
		await runner.sweep();
		await settled();
		expect(held.held.map((each) => each.agent)).toEqual(["claude"]);

		await taskUpdate(deps, 1, { assignee: { agent: "codex" } });
		await runner.sweep();
		await settled();

		expect(held.dropped).toEqual(["h1"]);
		expect(held.held.map((each) => each.agent)).toEqual(["codex"]);
	});

	it("starts a task that names no agent on what Autopick decides as it starts, held and told there", async () => {
		await taskAdd(deps, "Totals first", null);
		await queueAdd(deps, [1]);
		picker.decides = { agent: "codex", model: "o3", effort: "high" };

		await runner.sweep();
		await settled();

		expect(picker.decided).toEqual([1]);
		expect(started.map(({ pick, held }) => ({ pick, held }))).toEqual([
			{ pick: { agent: "codex", model: "o3", effort: "high" }, held: "h1" },
		]);
		expect(held.dropped).toEqual([]);
		expect(picker.told).toEqual([{ queued: 1, conversation: "h1" }]);
	});

	it("has Autopick judge an ungroomed Backlog task that names no agent as it is added, not one in a lane", async () => {
		await taskAdd(deps, "Totals first", null);
		await taskAdd(deps, "Named", null, {
			assignee: { agent: "codex", model: "o3" },
		});
		await taskAdd(deps, "Groomed", null, { lane: "new" });

		await runner.sweep();
		await settled();

		expect(new Set(picker.aheadOf)).toEqual(new Set([1]));
		expect(picker.guessed).toEqual([]);
		expect(picker.decided).toEqual([]);
		expect(started).toEqual([]);
	});

	it("keeps the agent a task names, asking Autopick nothing", async () => {
		await taskAdd(deps, "Totals first", null, {
			assignee: { agent: "codex", model: "o3" },
		});
		await queueAdd(deps, [1]);

		await runner.sweep();
		await settled();

		expect(picker.aheadOf).toEqual([]);
		expect(picker.guessed).toEqual([]);
		expect(picker.decided).toEqual([]);
		expect(started.map(({ pick }) => pick)).toEqual([
			{ agent: "codex", model: "o3" },
		]);
	});

	it("leaves to a person's conversation the queued task it took, as a `[SPLATES TASK #N]` start does", async () => {
		await taskAdd(deps, "Totals first", null);
		await taskAdd(deps, "Blocker", null, { assignee: { agent: "claude" } });
		await taskUpdate(deps, 1, { blockedBy: [2] });
		await queueAdd(deps, [1, 2]);
		starting = () => new Promise(() => {});
		await runner.sweep();

		// The person's own agent claims it with `splates add --task 1`.
		await (await deps.tasks.find(1)).take("totals-by-hand");
		await taskUpdate(deps, 1, { removeBlockedBy: [2] });
		await runner.sweep();

		expect(started.map(({ queued }) => queued.id)).toEqual([2]);
		expect(picker.decided).toEqual([]);
		expect(held.held.map(({ queued }) => queued)).toEqual([2]);
	});

	it("tries a refused start again only once its task changes, not for what Autopick kept on it", async () => {
		await taskAdd(deps, "Totals first", null);
		await queueAdd(deps, [1]);
		picker.keeps = async (queued) => {
			await deps.tasks.store.locked(async () => {
				const record = await deps.tasks.store.read(queued.id);
				await deps.tasks.store.write({
					...(record ?? queued),
					autoPick: {
						pick: { agent: "claude" },
						rule: 0,
						kind: null,
						depth: null,
						reasons: [],
						at: new Date().toISOString(),
					},
				});
			});
		};
		starting = async () => {
			throw new Error("hook_failed");
		};

		await runner.sweep();
		await settled();
		await runner.sweep();
		await settled();

		expect(started).toHaveLength(1);
	});

	it("keeps a live talk conversation through blocking and hands the task to it on start", async () => {
		await taskAdd(deps, "Blocker first", null);
		await taskAdd(deps, "Follow-up", null, { blockedBy: [1] });
		await queueAdd(deps, [2]);
		held.held.push({
			id: "live-1",
			queued: 2,
			agent: "codex",
			createdAt: "2026-10-19T12:00:00.000Z",
			handed: false,
			live: true,
		});

		await runner.sweep();
		expect(held.dropped).toEqual([]);
		expect(held.spots.has("live-1")).toBe(false);
		expect(started).toEqual([]);

		// Unblock task 2; the queue should start it in live-1 on codex without holding a second conversation.
		await taskUpdate(deps, 2, { removeBlockedBy: [1] });
		await runner.sweep();

		expect(held.dropped).toEqual([]);
		expect(held.held.map(({ id }) => id)).toEqual(["live-1"]);
		expect(started).toHaveLength(1);
		expect(started[0]).toMatchObject({
			queued: { id: 2 },
			held: "live-1",
			pick: { agent: "codex" },
		});
	});

	it("tracks the latest sweep error, notifies on changes, and clears it once a sweep succeeds", async () => {
		const seen: (string | null)[] = [];
		let failWith: Error | null = new Error("auto-pick.json is invalid\ndetail");
		const failing = QueueRunner.watch({
			queued: async () => {
				if (failWith !== null) {
					throw failWith;
				}
				return [];
			},
			tasks: async () => [],
			picker: {
				ahead: async () => {},
				judging: () => false,
				guess: async () => new Map(),
				decide: async () => ({
					pick: { agent: "claude" },
					tell: async () => {},
				}),
			},
			start: async () => {},
			onError: (error) => seen.push(error),
			log: new MemoryLogger(),
			timer,
		});
		try {
			await failing.sweep();
			expect(failing.error()).toBe("auto-pick.json is invalid");
			// Repeating the same error does not fire onError again.
			await failing.sweep();
			expect(seen).toEqual(["auto-pick.json is invalid"]);

			failWith = null;
			await failing.sweep();
			expect(failing.error()).toBeNull();
			expect(seen).toEqual(["auto-pick.json is invalid", null]);
		} finally {
			failing.dispose();
		}
	});
});

/**
 * Conversations held for queued tasks, as a list: each held one, where it
 * was last placed, and those dropped.
 */
class FakeHeld implements HeldConversations {
	held: HeldConversation[] = [];
	spots = new Map<string, QueueSpot>();
	dropped: string[] = [];
	#next = 0;

	list = async () => [...this.held];

	hold = async (queued: { id: number }, pick: { agent: string }) => {
		this.#next += 1;
		this.held.push({
			id: `h${this.#next}`,
			queued: queued.id,
			agent: pick.agent,
			createdAt: "2026-10-19T12:00:00.000Z",
			handed: false,
		});
	};

	place = (id: string, spot: QueueSpot) => {
		this.spots.set(id, spot);
	};

	drop = async (id: string) => {
		this.dropped.push(id);
		this.release(id);
	};

	/** Marks `id` as named by the task the queue started, as its record does. */
	hand(id: string): void {
		this.held = this.held.map((each) =>
			each.id === id ? { ...each, handed: true } : each,
		);
	}

	/** Lets `id` go, as taking its task does. */
	release(id: string): void {
		this.held = this.held.filter((each) => each.id !== id);
	}

	/** Each held one's queued task and where it stands, in queue order. */
	placed(): { queued: number; position: number; reason: string }[] {
		return this.held
			.flatMap((each) => {
				const spot = this.spots.get(each.id);
				return spot === undefined
					? []
					: [
							{
								queued: each.queued,
								position: spot.position,
								reason: spot.reason,
							},
						];
			})
			.sort((one, other) => one.position - other.position);
	}
}
