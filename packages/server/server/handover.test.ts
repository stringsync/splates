import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { MemoryLogger } from "core/log";
import { OpenPortProvider } from "core/system";
import { Duration } from "core/time";
import { FakeAgent, FakeAgentPs } from "../agents/testing";
import type { Conversation } from "../conversations";
import { Conversations } from "../conversations";
import { eventually } from "../conversations/testing";
import type { Storage } from "../storage";
import { FsStorage } from "../storage";
import { Testing } from "../testing";
import { CoordinatorState, DevWorkers, LOCAL_WORKER } from "../workers";
import { UnixWorkerSocket, WorkerDaemon } from "../workers/testing";
import { type DevServer, dev } from "./server";
import { RESTART } from "./supervise";
import { atWork, json } from "./testing";

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

describe("dev restart with agents on the worker", () => {
	let deps: Testing;
	let agent: FakeAgent;
	let daemon: WorkerDaemon;
	let workers: DevWorkers;
	let opened: Map<string, Conversations>;
	let exits: number[];
	let server: DevServer;
	let socket: string;
	/** The conversation started before each, idle on the worker. */
	let id: string;
	let before: Conversation;

	beforeEach(async () => {
		deps = await Testing.open();
		agent = new FakeAgent();
		opened = new Map();
		exits = [];
		socket = join(deps.splatesHome, "worker.sock");
		daemon = new WorkerDaemon(
			{ where: socket, dial: () => UnixWorkerSocket.connect(socket) },
			{
				id: LOCAL_WORKER,
				ps: new FakeAgentPs(agent),
				fs: deps.fs,
				log: new MemoryLogger(),
				backoff: { min: Duration.ms(20), max: Duration.ms(100) },
			},
		);
		void daemon.run();
		server = await run();
		const started = await json(
			server.port,
			"/api/conversations?project=repo",
			"POST",
			{ agent: "fake" },
		);
		id = (await started.json()).id;
		before = await converse(deps).find(id);
		await eventually(() => before.state.status === "idle", 5);
	});

	afterEach(async () => {
		await server.disposeAsync();
		await daemon.disposeAsync();
		await deps.disposeAsync();
	});

	/** Starts `splates server` as the next run of the one server, over the logs as they are. */
	async function run(): Promise<DevServer> {
		opened.clear();
		const coordinator = await CoordinatorState.open(
			new FsStorage(deps.splatesHome, deps.fs).document("coordinator.json"),
		);
		workers = new DevWorkers(deps.log, { session: coordinator.session });
		return dev(deps, {
			ports: OpenPortProvider.any(),
			conversations: converse,
			coordinator,
			workers,
			workerSocket: socket,
			exit: (code) => exits.push(code),
		});
	}

	/** The conversations of the project kept in `dir`, run on the worker. */
	function converse({
		dir,
		storage,
	}: {
		dir: string;
		storage: Storage;
	}): Conversations {
		const found =
			opened.get(dir) ??
			new Conversations(`${dir}/conversations`, [AGENT], {
				storage: storage.within("conversations"),
				launcher: workers.local,
				machine: workers.local,
			});
		opened.set(dir, found);
		return found;
	}

	/** What `coordinator.json` says the next run takes back. */
	async function kept(): Promise<{ roots: string[] }> {
		return JSON.parse(
			await deps.fs.read(join(deps.splatesHome, "coordinator.json")),
		) as { roots: string[] };
	}

	it("restarts at once around an agent at work, which the next run finds still on its turn", async () => {
		await atWork(agent, before);
		// Over the socket, the prompt reaches the agent a moment after the page
		// sees the turn running.
		await eventually(() => agent.prompts.length === 1, 5);
		const { cancelled } = agent;

		const response = await json(server.port, "/api/power", "POST", {
			shutdown: false,
		});

		expect(response.status).toBe(200);
		await eventually(() => exits.length !== 0, 5);
		expect(exits).toEqual([RESTART]);
		expect((await kept()).roots).toEqual([deps.root]);
		expect(agent.killed).toBe(0);
		await server.disposeAsync();

		server = await run();
		const after = await converse(deps).find(id);
		expect(after.state.status).toBe("running");
		await after.cancel();
		// The cancel crosses the worker socket to the agent, which can take longer
		// than the other waits when the machine is busy; this one ends when it lands.
		await eventually(() => after.state.status === "idle", 50);

		expect(after.state.status).toBe("idle");
		expect(agent.cancelled).toBe(cancelled + 1);
		expect(agent.launched).toHaveLength(1);
		expect(agent.killed).toBe(0);
		await after.prompt("more");
		await eventually(() => after.state.status === "idle", 5);
		expect(agent.prompts).toHaveLength(2);
	});

	it("lists an agent at work on the worker as one a restart keeps, and restarts at once around it", async () => {
		await atWork(agent, before);
		await eventually(() => agent.prompts.length === 1, 5);

		const listed = (await (
			await fetch(`http://127.0.0.1:${server.port}/api/projects`)
		).json()) as { projects: { conversations: unknown[] }[] };
		const restarted = await json(server.port, "/api/restart", "POST");

		expect(listed.projects.flatMap((each) => each.conversations)).toEqual([
			{ id, name: "fake", status: "running", checkpoint: null, survives: true },
		]);
		expect(restarted.status).toBe(200);
		await eventually(() => exits.length !== 0, 5);
		expect(exits).toEqual([RESTART]);
		expect(agent.killed).toBe(0);
	});

	it("takes nothing back after a shutdown, which stops each agent as before", async () => {
		await json(server.port, "/api/power", "POST", { shutdown: true });

		await eventually(() => exits.length !== 0, 5);
		expect(exits).toEqual([0]);
		await server.disposeAsync();
		expect((await kept()).roots).toEqual([]);
		await eventually(() => agent.killed === 1, 5);
	});
});
