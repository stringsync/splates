import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { MemoryLogger } from "core/log";
import { FakeFs } from "core/system/testing";
import { FakeClock, FakeTimer, FakeWallClock } from "core/time/testing";
import { Watch } from "../agents";
import { FakeAgent, FakeAgentPs, say } from "../agents/testing";
import { ConnectedWorker, WorkerSession, workerGit } from "../workers";
import { WorkerProcessHost, WorkerSocketPair } from "../workers/testing";
import { Conversations } from "./index";
import { until } from "./testing";

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

describe("A conversation on a worker", () => {
	let agent: FakeAgent;
	let timer: FakeTimer;
	let log: MemoryLogger;
	let worker: WorkerSession;
	let coordinator: WorkerSession;
	let conversations: Conversations;

	beforeEach(async () => {
		const fs = new FakeFs();
		await fs.mkdir("/repo-splates/login");
		timer = new FakeTimer();
		log = new MemoryLogger();
		const clock = new FakeClock();
		agent = new FakeAgent();
		agent.turn = async (client, sessionId) => {
			await client.sessionUpdate({ sessionId, update: say("Hi.") });
			return "end_turn";
		};
		const ps = new FakeAgentPs(agent);
		const pair = new WorkerSocketPair();
		worker = new WorkerSession("worker", { timer, clock });
		coordinator = new WorkerSession("coordinator", { timer, clock });
		worker.events.on(
			"channel",
			// Only a process, as the daemon does: a call such as `processes` is no agent.
			(channel) => {
				if (channel.kind === "process") {
					new WorkerProcessHost(channel, worker, ps);
				}
			},
		);
		const connecting = worker.connect(pair.worker, { id: "local" });
		coordinator.accept(
			pair.coordinator,
			await WorkerSession.hello(pair.coordinator),
		);
		await connecting;
		const remote = new ConnectedWorker("local", {}, coordinator);
		conversations = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer,
				clock: new FakeWallClock(Date.parse("2026-10-16T10:00:00Z")),
				ids: new CounterIdProvider(),
				launch: remote.launch,
				machine: remote,
				watch: new Watch(workerGit("/repo", remote)),
				log,
			},
		);
	});

	afterEach(async () => {
		await conversations.disposeAsync();
		worker.dispose();
		coordinator.dispose();
	});

	it("starts its agent on the worker, in its tree", async () => {
		const conversation = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(conversation, "idle");

		expect(agent.launched).toMatchObject([
			{ argv: AGENT.argv, cwd: "/repo-splates/login" },
		]);
	});

	it("carries a prompt to the agent and its answer back", async () => {
		const conversation = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await conversation.prompt("hello");
		await until(conversation, "idle");

		expect(conversation.state.messages).toMatchObject([
			{ role: "user", parts: [{ type: "text", text: "hello" }] },
			{ role: "agent", parts: [{ type: "text", text: "Hi." }] },
		]);
	});

	it("kills the agent on the worker when stopped", async () => {
		const conversation = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(conversation, "idle");

		await conversation.stop();

		expect(agent.killed).toBe(1);
	});

	it("keeps serving when a watched git call to the worker never answers", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			agent.turn = async (client, sessionId) => {
				await client.sessionUpdate({
					sessionId,
					update: {
						sessionUpdate: "tool_call",
						toolCallId: "cmd-1",
						title: "run tests",
						kind: "execute",
						status: "in_progress",
						rawInput: { command: "bun test" },
					},
				});
				// Let the server receive the tool_call and start its git watch calls,
				// then expire the 5-minute git bound while the command is still running.
				await new Promise((resolve) => setTimeout(resolve, 10));
				timer.fireTimeouts();
				await new Promise((resolve) => setTimeout(resolve, 10));
				await client.sessionUpdate({
					sessionId,
					update: {
						sessionUpdate: "tool_call_update",
						toolCallId: "cmd-1",
						status: "completed",
					},
				});
				await client.sessionUpdate({ sessionId, update: say("Done.") });
				return "end_turn";
			};

			const conversation = await conversations.start("fake", {
				task: "login",
				cwd: "/repo-splates/login",
			});
			await conversation.prompt("run it");
			await until(conversation, "idle");
			await new Promise((resolve) => setTimeout(resolve, 10));

			expect(unhandled).toEqual([]);
			const watchErrors = log.entries.filter((entry) =>
				String(entry.message).includes("could not watch command cmd-1"),
			);
			expect(watchErrors).toHaveLength(1);
			expect(String(watchErrors[0]?.message)).toContain(
				"did not answer the git call",
			);
			expect(conversation.state.messages).toMatchObject([
				{ role: "user", parts: [{ type: "text", text: "run it" }] },
				{
					role: "agent",
					parts: [
						{ type: "tool", id: "cmd-1", status: "completed" },
						{ type: "text", text: "Done." },
					],
				},
			]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});

	it("fails only the conversation when a worker scratch call never answers", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			const conversation = await conversations.start("fake", {
				task: "login",
				cwd: "/repo-splates/login",
				scratch: true,
			});
			timer.fireTimeouts();
			await until(conversation, "failed");
			await new Promise((resolve) => setTimeout(resolve, 10));

			expect(unhandled).toEqual([]);
			expect(conversation.state.status).toBe("failed");
			expect(conversation.state.error).toContain(
				"did not answer the scratch call",
			);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});
});
