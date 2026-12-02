import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { NodeFs, NodePs, OpenPortProvider } from "core/system";
import { Duration } from "core/time";
import { eventually } from "../conversations/testing";
import { type DevServer, dev, json, RESTART } from "../server/testing";
import { FsStorage } from "../storage";
import { Testing } from "../testing";
import { CoordinatorState, DevWorkers } from "../workers";
import { WorkerDaemon, WorkerSocketPair } from "../workers/testing";
import { terminal } from "./testing";

describe("dev terminal kept by its key", () => {
	let deps: Testing;
	let exits: number[];
	/** The run up now, which the worker dials; none between runs. */
	let workers: DevWorkers | null;
	let daemon: WorkerDaemon;
	let server: DevServer;
	/** The page's first socket to the shell, and the shell's pid as it printed it. */
	let first: Awaited<ReturnType<typeof terminal>>;
	let pid: string | undefined;

	beforeEach(async () => {
		deps = await Testing.open();
		exits = [];
		workers = null;
		daemon = new WorkerDaemon(
			{ where: "memory", dial },
			{
				id: "local",
				ps: new NodePs(),
				fs: new NodeFs(),
				log: new MemoryLogger(),
				backoff: { min: Duration.ms(20), max: Duration.ms(100) },
			},
		);
		void daemon.run();
		server = await run();
		first = await terminal(server.port, "?terminal=c1");
		// The quotes keep the command the terminal echoes from reading as its output.
		first.socket.send(new TextEncoder().encode('echo pid"":$$\n'));
		await first.shows("pid:");
		pid = /pid:(\d+)/.exec(first.said.screen)?.[1];
	});

	afterEach(async () => {
		await server.disposeAsync();
		await daemon.disposeAsync();
		await deps.disposeAsync();
	});

	/** A link to the run up now; between runs, the worker tries again. */
	const dial = async () => {
		if (workers === null) {
			throw new Error("splates server is down");
		}
		const pair = new WorkerSocketPair();
		void workers.registry.accept(pair.coordinator, "local");
		return pair.worker;
	};

	/** Starts `splates server` as the next run of the one coordinator. */
	const run = async () => {
		const coordinator = await CoordinatorState.open(
			new FsStorage(deps.splatesHome, deps.fs).document("coordinator.json"),
		);
		const next = new DevWorkers(deps.log, { session: coordinator.session });
		const started = await dev(deps, {
			ports: OpenPortProvider.any(),
			shell: ["/bin/sh"],
			workers: next,
			coordinator,
			exit: (code) => exits.push(code),
		});
		// The worker dials in only once the run listens, as `splates server`
		// listens only after taking back the shells the last run let go of:
		// joining sooner, its hello would close them.
		workers = next;
		return started;
	};

	it("keeps the shell once its socket goes, and redraws it for the page that comes back", async () => {
		first.socket.close();

		const back = await terminal(server.port, "?terminal=c1");

		// The screen so far, then the shell as it goes on.
		await back.shows(`pid:${pid}`);
		back.socket.send(new TextEncoder().encode("echo again:$$\n"));
		await back.shows(`again:${pid}`);
	});

	it("shows the shell to a second page at once, and takes typing from either", async () => {
		const other = await terminal(server.port, "?terminal=c1");

		// Both clear and draw the screen so far, then follow the shell.
		await other.shows(`pid:${pid}`);
		other.socket.send(new TextEncoder().encode("echo shared:$$\n"));
		await other.shows(`shared:${pid}`);
		await first.shows(`shared:${pid}`);
		expect(first.said.controls).toContainEqual({ type: "redraw" });
	});

	it("lists the terminals up and the names given them", async () => {
		const read = async () =>
			(
				(await (
					await fetch(`http://127.0.0.1:${server.port}/api/terminals`)
				).json()) as { terminals: { key: string; name: string | null }[] }
			).terminals;
		expect(await read()).toEqual([{ key: "c1", name: null }]);

		await json(server.port, "/api/terminals/name", "PUT", {
			key: "c1",
			name: "build",
		});

		expect(await read()).toEqual([{ key: "c1", name: "build" }]);
	});

	it("tells every page a terminal ended when one closes it", async () => {
		const other = await terminal(server.port, "?terminal=c1");
		await other.shows(`pid:${pid}`);

		first.socket.send(JSON.stringify({ type: "close" }));

		await other.closes();
		expect(other.said.controls).toContainEqual({ type: "exit", code: 0 });
	});

	it("ends the shell at once when the page says it is closing it, and starts another under its key", async () => {
		first.socket.send(JSON.stringify({ type: "close" }));
		await first.closes();

		const next = await terminal(server.port, "?terminal=c1");
		next.socket.send(new TextEncoder().encode('echo pid"":$$\n'));

		await next.shows("pid:");
		expect(next.said.screen).not.toContain(`pid:${pid}`);
	});

	it("hands the shell to the next run of splates server, which takes it back for its page", async () => {
		await json(server.port, "/api/power", "POST", { shutdown: false });
		await eventually(() => exits.length !== 0, 5);
		workers = null;
		await server.disposeAsync();

		server = await run();
		const back = await terminal(server.port, "?terminal=c1");

		expect(exits).toEqual([RESTART]);
		await back.shows(`pid:${pid}`);
		back.socket.send(new TextEncoder().encode("echo again:$$\n"));
		await back.shows(`again:${pid}`);
	});
});
