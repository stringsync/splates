import { beforeEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { FakeAgent, say } from "../agents/testing";
import { ConversationSignals } from "./conversation-signals";
import { Conversations } from "./conversations";
import type { Entry } from "./entry";
import type { ConversationDeps, ConversationHost } from "./host";
import { type ConversationState, SERVER_TOLD } from "./state";
import { until, wakeOf } from "./testing";

const HOUR = 3_600_000;

describe("ConversationSignals", () => {
	let timer: FakeTimer;
	let now: number;
	let state: Pick<ConversationState, "signals">;
	let written: Entry[];
	let said: string[];
	let signals: ConversationSignals;

	const make = () =>
		new ConversationSignals(
			{
				state,
				log: { write: (entry: Entry) => written.push(entry) },
				now: () => new Date(now).toISOString(),
				changed: () => {},
			} as unknown as ConversationHost,
			{ timer, clock: { now: () => now } } as unknown as ConversationDeps,
			async (text) => {
				said.push(text);
			},
		);

	beforeEach(() => {
		timer = new FakeTimer();
		now = Date.parse("2026-11-18T12:00:00Z");
		state = { signals: [] };
		written = [];
		said = [];
		signals = make();
	});

	const ask = {
		name: "mdom.released",
		description: "mdom on npm",
		timeoutMs: 5 * HOUR,
		since: null,
	};

	it("waits, then wakes the agent once with the raise's payload", () => {
		signals.begin(ask, "w1");
		expect(state.signals[0]).toMatchObject({ id: "w1", state: "waiting" });
		expect(state.signals[0]?.deadline).toBe("2026-11-18T17:00:00.000Z");

		const raise = { at: "t", by: "bump-mdom", payload: { version: "2.4.0" } };
		expect(signals.deliver("mdom.released", raise)).toBe(1);
		expect(signals.deliver("mdom.released", raise)).toBe(0);

		expect(state.signals[0]).toMatchObject({ state: "raised", raise });
		expect(said).toHaveLength(1);
		expect(said[0]).toContain("[SPLATES SIGNAL mdom.released]");
		expect(said[0]).toContain('{"version":"2.4.0"}');
	});

	it("delivers to every wait on the name, and to none on another", () => {
		signals.begin(ask, "w1");
		signals.begin(ask, "w2");
		signals.begin({ ...ask, name: "mdom/other" }, "w3");

		expect(
			signals.deliver("mdom.released", { at: "t", by: "x", payload: null }),
		).toBe(2);
		expect(state.signals.map((each) => each.state)).toEqual([
			"raised",
			"raised",
			"waiting",
		]);
	});

	it("removes every matching wait once, preserving the reason and cancelling deadlines", () => {
		signals.begin(ask, "w1");
		signals.begin(ask, "w2");
		signals.begin({ ...ask, name: "other.signal" }, "w3");
		expect(signals.remove(ask.name, "probe stopped")).toBe(2);
		expect(signals.remove(ask.name, "probe replaced")).toBe(0);
		expect(said).toEqual(
			Array(2).fill("[SPLATES SIGNAL mdom.released] removed: probe stopped"),
		);
		expect(state.signals[0]).toMatchObject({
			state: "removed",
			reason: "probe stopped",
		});
		now += 6 * HOUR;
		timer.fireTimeouts();
		expect(said).toHaveLength(3);
		expect(state.signals[0]?.state).toBe("removed");
	});

	it("times out with a wake saying so", () => {
		signals.begin(ask, "w1");
		now += 5 * HOUR;
		timer.fireTimeouts();

		expect(state.signals[0]?.state).toBe("timed out");
		expect(said).toEqual(["[SPLATES SIGNAL mdom.released] timeout"]);
	});

	it("ends at once on a raise the since already reaches", () => {
		const already = { at: "t", by: "x", payload: 1 };
		signals.begin({ ...ask, since: "s", already }, "w1");

		expect(state.signals[0]?.state).toBe("raised");
		expect(said).toHaveLength(1);
	});

	it("stops at the person's word, once", () => {
		signals.begin(ask, "w1");
		signals.stop("w1");
		signals.stop("w1");

		expect(state.signals[0]?.state).toBe("stopped");
		expect(said).toEqual(["[SPLATES SIGNAL mdom.released] stopped"]);
	});

	it("arms the deadline of a wait a log left waiting", () => {
		signals.begin(ask, "w1");
		signals.dispose();
		const again = make();
		again.arm();
		now += 6 * HOUR;
		timer.fireTimeouts();

		expect(state.signals[0]?.state).toBe("timed out");
	});

	it("refuses a timeout under a second or over a week", () => {
		expect(() => signals.begin({ ...ask, timeoutMs: 10 }, "a")).toThrow();
		expect(() =>
			signals.begin({ ...ask, timeoutMs: 8 * 24 * HOUR }, "a"),
		).toThrow();
	});

	it("allows year-long clock waits without overflowing the timer", () => {
		const wait = signals.begin(
			{
				...ask,
				name: 'clock.in({ after: "31536000s", tz: "UTC" })',
				timeoutMs: 365 * 24 * HOUR,
			},
			"long",
		);
		timer.fireTimeouts();
		expect(state.signals[0]?.state).toBe("waiting");
		now = Date.parse(wait.deadline);
		timer.fireTimeouts();
		expect(state.signals[0]?.state).toBe("timed out");
		expect(() =>
			signals.begin(
				{ ...ask, name: "clock.in", timeoutMs: 366 * 24 * HOUR },
				"too-long",
			),
		).toThrow();
	});
	it("cancels all waiting waits silently, clears timers, and returns unique signal names", () => {
		signals.begin(ask, "w1");
		signals.begin(ask, "w2");
		signals.begin({ ...ask, name: "other.signal" }, "w3");
		signals.begin(
			{
				...ask,
				name: "already.done",
				already: { at: "t", by: "x", payload: null },
			},
			"w4",
		);
		said.length = 0;

		const cancelled = signals.cancelWaiting();
		expect(cancelled).toEqual(["mdom.released", "other.signal"]);
		expect(state.signals.map((each) => each.state)).toEqual([
			"stopped",
			"stopped",
			"stopped",
			"raised",
		]);
		expect(said).toEqual([]);

		// Deadlines were disposed, so advancing past them wakes nothing.
		now += 6 * HOUR;
		timer.fireTimeouts();
		expect(said).toEqual([]);
	});

	it("words a wake", () => {
		expect(
			wakeOf({
				id: "",
				name: "a/b",
				description: "",
				state: "stopped",
				startedAt: "",
				deadline: "",
				since: null,
			}),
		).toBe("[SPLATES SIGNAL a/b] stopped");
	});
});

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

describe("Conversation signal wait lifecycle", () => {
	const open = async (
		reply: (text: string) => string = () => "ok",
	): Promise<{
		conversations: Conversations;
		unsubscribed: string[];
		received: string[];
	}> => {
		const fs = new FakeFs();
		await fs.mkdir("/repo");
		await fs.mkdir("/repo-splates/alpha");
		const received: string[] = [];
		const agent = new FakeAgent();
		agent.turn = async (client, session, text) => {
			received.push(text);
			await client.sessionUpdate({
				sessionId: session,
				update: say(reply(text)),
			});
			return "end_turn";
		};
		const conversations = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer: new FakeTimer(),
				clock: new FakeWallClock(Date.parse("2026-12-08T10:00:00Z")),
				ids: new CounterIdProvider(),
				launch: agent.launch,
			},
		);
		const unsubscribed: string[] = [];
		conversations.events.on("signal-unsubscribed", (name) => {
			unsubscribed.push(name);
		});
		return { conversations, unsubscribed, received };
	};

	const waitAsk = {
		name: "trial.passed",
		description: "wait for trial",
		timeoutMs: 5 * HOUR,
		since: null,
	};

	it("auto-cancels waiting waits silently when a turn ends with Done, Merged, or Removed", async () => {
		const cards = [
			"## ✅ Done: all set\n\nFinished cleanly.",
			"## ✅ Merged alpha onto main\n\nShipped.",
			"## 🧹 Removed alpha: moot\n\nDropped.",
		];
		const outcomes = [];
		for (const card of cards) {
			const { conversations, unsubscribed, received } = await open(() => card);
			try {
				const conv = await conversations.start("fake", {
					task: "alpha",
					cwd: "/repo-splates/alpha",
				});
				await until(conv, "idle");
				// Start a turn with a server directive so the wait stays open until the turn finishes.
				conv.waitOnSignal(waitAsk);
				await conv.prompt(
					"[SPLATES SIGNAL other.event] raised",
					[],
					undefined,
					{
						told: SERVER_TOLD,
					},
				);
				await until(conv, "idle");
				outcomes.push({
					state: conv.state.signals[0]?.state,
					unsubscribed,
					prompts: received.length,
				});
			} finally {
				await conversations.disposeAsync();
			}
		}
		expect(outcomes).toEqual([
			{ state: "stopped", unsubscribed: ["trial.passed"], prompts: 1 },
			{ state: "stopped", unsubscribed: ["trial.passed"], prompts: 1 },
			{ state: "stopped", unsubscribed: ["trial.passed"], prompts: 1 },
		]);
	});

	it("keeps waiting waits open when a turn ends without a terminal outcome card", async () => {
		const { conversations, unsubscribed } = await open(
			() => "Still watching the deployment.",
		);
		try {
			const conv = await conversations.start("fake", {
				task: "alpha",
				cwd: "/repo-splates/alpha",
			});
			await until(conv, "idle");
			conv.waitOnSignal(waitAsk);
			await conv.prompt("[SPLATES RESUME]");
			await until(conv, "idle");
			expect(conv.state.signals[0]?.state).toBe("waiting");
			expect(unsubscribed).toEqual([]);
		} finally {
			await conversations.disposeAsync();
		}
	});

	it("auto-cancels waiting waits on a new user message, but not on server directives or splates tell", async () => {
		const { conversations, unsubscribed, received } = await open();
		try {
			const conv = await conversations.start("fake", {
				task: "alpha",
				cwd: "/repo-splates/alpha",
			});
			await until(conv, "idle");
			conv.waitOnSignal(waitAsk);

			// Server-sent directive (told: SERVER_TOLD) does not cancel.
			await conv.prompt("[SPLATES SIGNAL other.done] raised", [], undefined, {
				told: SERVER_TOLD,
			});
			await until(conv, "idle");
			expect(conv.state.signals[0]?.state).toBe("waiting");
			expect(unsubscribed).toEqual([]);

			// Another agent's `splates tell` does not cancel.
			await conv.prompt("status check", [], undefined, { told: "peer" });
			await until(conv, "idle");
			expect(conv.state.signals[0]?.state).toBe("waiting");
			expect(unsubscribed).toEqual([]);

			// A new user message cancels open waits silently and emits signal-unsubscribed.
			await conv.prompt("never mind, do something else", [], undefined, {
				person: true,
			});
			await until(conv, "idle");
			expect(conv.state.signals[0]?.state).toBe("stopped");
			expect(unsubscribed).toEqual(["trial.passed"]);
			expect(received).toHaveLength(3);
		} finally {
			await conversations.disposeAsync();
		}
	});

	it("emits signal-unsubscribed when a conversation archives or changes task", async () => {
		const { conversations, unsubscribed } = await open();
		try {
			const conv = await conversations.start("fake", {
				task: "alpha",
				cwd: "/repo-splates/alpha",
			});
			await until(conv, "idle");
			conv.waitOnSignal(waitAsk);

			conv.move(null, "/repo");
			expect(unsubscribed).toEqual(["trial.passed"]);

			unsubscribed.length = 0;
			await conv.archive();
			expect(unsubscribed).toEqual(["trial.passed"]);
		} finally {
			await conversations.disposeAsync();
		}
	});
});
