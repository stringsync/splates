import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { FakeClock, FakeTimer, FakeWallClock } from "core/time/testing";
import { FakeAgent, FakeAgentPs, say } from "../agents/testing";
import { ConnectedWorker, WorkerProcessHost, WorkerSession } from "../workers";
import { WorkerSocketPair } from "../workers/testing";
import type { Conversation } from "./conversation";
import { evalsDir } from "./evals";
import { Conversations } from "./index";
import type { Entry } from "./log";
import { eventually, until } from "./testing";

const DIR = "/repo/.git/splates/conversations";

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

describe("A conversation on a worker across a coordinator restart", () => {
	let fs: FakeFs;
	let timer: FakeTimer;
	let clock: FakeClock;
	let agent: FakeAgent;
	let worker: WorkerSession;
	let coordinator: WorkerSession;
	let pair: WorkerSocketPair;
	let conversations: Conversations;
	/** Lets the agent's turn go on to its second word. */
	let goOn: () => void;

	beforeEach(async () => {
		fs = new FakeFs();
		await fs.mkdir("/repo-splates/login");
		timer = new FakeTimer();
		clock = new FakeClock();
		agent = new FakeAgent();
		const held = new Promise<void>((resolve) => {
			goOn = resolve;
		});
		agent.turn = async (client, sessionId) => {
			await client.sessionUpdate({ sessionId, update: say("Hi.") });
			await held;
			await client.sessionUpdate({ sessionId, update: say(" Bye.") });
			return "end_turn";
		};
		const ps = new FakeAgentPs(agent);
		worker = new WorkerSession("worker", { timer, clock });
		worker.events.on(
			"channel",
			// Only a process, as the daemon does: a call such as `processes` is no agent.
			(channel) => {
				if (channel.kind === "process") {
					new WorkerProcessHost(channel, worker, ps);
				}
			},
		);
		coordinator = session();
		conversations = talk(coordinator);
		await link();
	});

	afterEach(async () => {
		await conversations.disposeAsync();
		worker.dispose();
		coordinator.dispose();
	});

	/** A server session as `splates server` makes one: named, acking by hand. */
	const session = () =>
		new WorkerSession("coordinator", {
			id: "coordinator-1",
			acks: "manual",
			timer,
			clock,
		});

	/** The conversations of a server running `session`, over the one log directory. */
	const talk = (session: WorkerSession) => {
		const remote = new ConnectedWorker("local", {}, session);
		return new Conversations(DIR, [AGENT, { ...AGENT, id: "opencode" }], {
			fs,
			timer,
			clock: new FakeWallClock(Date.parse("2026-10-16T10:00:00Z")),
			ids: new CounterIdProvider(),
			launcher: remote,
			machine: remote,
		});
	};

	/** Links the worker to `coordinator` over a new connection. */
	const link = async () => {
		pair = new WorkerSocketPair();
		const connecting = worker.connect(pair.worker, { id: "local" });
		coordinator.accept(
			pair.coordinator,
			await WorkerSession.hello(pair.coordinator),
		);
		await connecting;
	};

	/** Lets the log save and the acks go out, as time would. */
	const settle = async () => {
		for (let i = 0; i < 3; i++) {
			timer.fireTimeouts();
			await Bun.sleep(0);
		}
	};

	/**
	 * The server restarts: lets its agents go, hangs up, and one with
	 * the same session id reads the logs and takes the worker back.
	 */
	const restart = async () => {
		await conversations.detachAsync();
		// The worker's acks go out on a timer.
		const acked = coordinator.acked();
		timer.fireTimeouts();
		await acked;
		coordinator.detach();
		pair.drop();
		coordinator = session();
		conversations = talk(coordinator);
		const read = await conversations.list();
		await link();
		return read;
	};

	/** Starts a conversation idle on the worker and rewrites its log as stamped by `format`. */
	const stampedFormat = async (format: number) => {
		const started = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(started, "idle");
		await started.saved();
		const path = `${DIR}/${started.state.id}.jsonl`;
		const text = await fs.read(path);
		await fs.write(path, text.replace('"format":1', `"format":${format}`));
	};

	/** Each line of conversation `id`'s log. */
	const logged = async (id: string): Promise<Entry[]> =>
		(await fs.read(`${DIR}/${id}.jsonl`))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as Entry);

	/** What the agent said in `conversation`, as the thread shows it. */
	const words = (conversation: Conversation) =>
		conversation.state.messages.map((each) =>
			each.parts
				.map((part) => (part.type === "text" ? part.text : ""))
				.join(""),
		);

	it("finds the turn running on the process it takes back, and ends it once, logged once", async () => {
		const before = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(before, "idle");
		await before.prompt("one");
		await eventually(() => words(before).includes("Hi."));
		await settle();

		const [after] = await restart();
		expect(after?.id).toBe(before.id);
		expect(after?.state.status).toBe("running");
		expect(agent.launched).toHaveLength(1);
		goOn();
		await until(after as Conversation, "idle");

		expect(words(after as Conversation)).toEqual(["one", "Hi. Bye."]);
		expect(agent.killed).toBe(0);
		expect(agent.prompts).toHaveLength(1);
		const kinds = (await logged(before.id)).map((each) => each.kind);
		expect(kinds.filter((kind) => kind === "update")).toHaveLength(2);
		expect(kinds.filter((kind) => kind === "launched")).toHaveLength(1);
	});

	// vet-ignore simple-test-setup: only this case needs two sequential processes with different frame counts.
	it("takes back a process started after another, from its own frames, not the first's", async () => {
		const turn = agent.turn;
		// The first process runs its frames' seqs up past the second's.
		agent.turn = async (client, sessionId) => {
			await Promise.all(
				Array.from({ length: 20 }, () =>
					client.sessionUpdate({ sessionId, update: say(".") }),
				),
			);
			return "end_turn";
		};
		const before = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(before, "idle");
		await before.prompt("one");
		await until(before, "idle");
		await before.stop();
		agent.turn = turn;
		await before.prompt("two");
		await eventually(() => words(before).includes("Hi."));
		await settle();

		const [after] = await restart();
		goOn();
		await until(after as Conversation, "idle");

		expect(agent.launched).toHaveLength(2);
		expect(words(after as Conversation).at(-1)).toBe("Hi. Bye.");
	});

	it("keeps a requested provider-qualified model and absent steering across worker reattachment", async () => {
		const model = "opencode-go/fixture";
		agent.options = [
			{
				id: "model",
				name: "Model",
				category: "model",
				type: "select",
				currentValue: model,
				options: [{ value: model, name: "Fixture" }],
			},
		];
		const before = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
			model,
		});
		await until(before, "idle");
		await before.prompt("one");
		await eventually(() => words(before).includes("Hi."));
		await settle();
		const [after] = await restart();
		await after?.prompt("queued");
		expect(agent.prompts).toHaveLength(1);
		expect(agent.steered).toEqual([]);
		expect(after?.state.settings[0]?.current).toBe(model);
		goOn();
		await eventually(() => agent.prompts.length === 2);
		await until(after as Conversation, "idle");
		expect(agent.launched).toHaveLength(1);
		expect(agent.prompts).toHaveLength(2);
	});

	it("reads the same conversation back idle from its log, and carries on with the next prompt", async () => {
		const before = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(before, "idle");
		await before.saved();

		const [after] = await restart();
		expect(after?.state.status).toBe("idle");
		goOn();
		await after?.prompt("two");
		await until(after as Conversation, "idle");

		expect(words(after as Conversation)).toEqual(["two", "Hi. Bye."]);
		expect(agent.launched).toHaveLength(1);
	});

	it("stops a conversation whose log is of another format, rather than resuming it", async () => {
		await stampedFormat(0);

		const [after] = await restart();
		await eventually(() => after?.state.status === "failed");

		expect(after?.state.error).toContain("format 0");
		expect(agent.launched).toHaveLength(1);
		expect(agent.prompts).toHaveLength(0);
	});

	it("stops a conversation whose process the worker no longer holds, as one idled out", async () => {
		const before = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(before, "idle");
		await before.saved();
		await conversations.detachAsync();
		coordinator.detach();
		pair.drop();
		// The worker started again too, with nothing from before.
		worker.dispose();
		worker = new WorkerSession("worker", { timer, clock });
		coordinator = session();
		conversations = talk(coordinator);

		const [after] = await conversations.list();
		await link();
		await eventually(() => after?.state.status === "stopped");

		expect(after?.state.error).toBeNull();
	});

	it("keeps following in-flight and new evals after reattaching a live worker process", async () => {
		const before = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(before, "idle");
		await before.prompt("one");
		await eventually(() => words(before).includes("Hi."));

		const dir = evalsDir(DIR, before.id);
		const first = `${dir}/01-first.jsonl`;
		const start = {
			type: "start",
			at: "2026-10-16T10:00:00.000Z",
			eval: "checks reattach",
			group: "live",
			agent: "fake",
			seeded: 0,
			turns: 1,
			checks: [],
			judge: null,
		};
		await fs.mkdir(dir, { recursive: true });
		await fs.write(first, `${JSON.stringify(start)}\n`);
		await settle();

		const [after] = await restart();
		await eventually(() => (after?.state.evals?.length ?? 0) === 1);
		expect(after?.state.evals?.[0]?.stopped).toBeUndefined();
		expect(after?.state.evals?.[0]?.report).toBeNull();

		// The in-flight run finishes after restart.
		await fs.write(
			first,
			`${JSON.stringify(start)}\n${JSON.stringify({ type: "done", report: { status: "pass" } })}\n`,
		);
		await settle();
		await eventually(() => after?.state.evals?.[0]?.report !== null);
		expect(after?.state.evals?.[0]?.stopped).toBeUndefined();
		expect(after?.state.evals?.[0]?.report).toEqual({ status: "pass" });

		// A new eval started by the reattached agent is also watched.
		await fs.write(
			`${dir}/02-second.jsonl`,
			`${JSON.stringify({ ...start, eval: "second run" })}\n`,
		);
		await settle();
		await eventually(() => (after?.state.evals?.length ?? 0) === 2);
		expect(after?.state.evals?.[1]?.eval).toBe("second run");
		expect(after?.state.evals?.[1]?.stopped).toBeUndefined();

		goOn();
		await until(after as Conversation, "idle");
	});
});
