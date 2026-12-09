import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryLogger } from "core/log";
import { NodeFs, NodePs } from "core/system";
import { Duration } from "core/time";
import type { Connection } from "../server/shared";
import { CONNECTIONS } from "../server/testing";
import { ACCESS_HEADER } from "../tunnel";
import { FakeAccess } from "../tunnel/testing";
import type { ConnectedWorker } from "../workers";
import { UnixWorkerListener } from "../workers";
import {
	UnixWorkerSocket,
	WorkerDaemon,
	WorkerRegistry,
} from "../workers/testing";
import { DevTaskPorts } from "./dev-task-ports";

describe("DevTaskPorts", () => {
	let dir: string;
	let worktree: string;
	let registry: WorkerRegistry;
	let listener: UnixWorkerListener;
	let daemon: WorkerDaemon;
	let app: Bun.Subprocess<"ignore", "pipe", "inherit">;
	let appPort: number;
	let fake: FakeAccess;
	let rigTargets: {
		routes: { label: string; port: number; run: string }[];
		excluded: Set<number>;
	};
	let ports: DevTaskPorts;
	let front: Bun.Server<Connection>;

	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), "splates-task-ports-"));
		worktree = join(dir, "alpha");
		await mkdir(worktree);
		const path = join(dir, "worker.sock");
		registry = new WorkerRegistry(new MemoryLogger());
		listener = await UnixWorkerListener.listen(path, new NodeFs());
		listener.events.on("socket", (socket) => void registry.accept(socket));
		const joined = new Promise<ConnectedWorker>((resolve) =>
			registry.events.on("joined", resolve, { once: true }),
		);
		daemon = new WorkerDaemon(
			{ where: path, dial: () => UnixWorkerSocket.connect(path) },
			{
				id: "local",
				ps: new NodePs(),
				fs: new NodeFs(),
				log: new MemoryLogger(),
				backoff: { min: Duration.ms(20), max: Duration.ms(100) },
			},
		);
		void daemon.run();
		const local = await joined;
		local.kind = "local";
		app = Bun.spawn(["bun", "-e", APP], { cwd: worktree, stdout: "pipe" });
		const reader = app.stdout.getReader();
		const decoder = new TextDecoder();
		let said = "";
		while (!/\n/.test(said)) {
			const chunk = await reader.read();
			if (chunk.done) {
				break;
			}
			said += decoder.decode(chunk.value, { stream: true });
		}
		reader.releaseLock();
		appPort = Number(/(\d+)\s*$/.exec(Bun.stripANSI(said).trim())?.[1]);
		fake = await FakeAccess.make();
		ports = new DevTaskPorts({
			worker: () => local,
			owners: async () => ({
				worktrees: [{ task: "alpha", path: worktree, worker: "local" }],
				agents: [],
			}),
			rigs: async () => rigTargets,
			base: "ports.test",
			access: fake.access,
			log: new MemoryLogger(),
		});
		front = Bun.serve<Connection>({
			port: 0,
			hostname: "127.0.0.1",
			fetch: (request, server) =>
				ports.claim(request, server) ?? new Response("the page"),
			websocket: CONNECTIONS,
		});
	});

	beforeEach(() => {
		rigTargets = { routes: [], excluded: new Set() };
	});

	afterAll(async () => {
		await front.stop(true);
		app.kill();
		await app.exited;
		await daemon.disposeAsync();
		registry.dispose();
		await listener.disposeAsync();
		await rm(dir, { recursive: true, force: true });
	});

	const at = (
		path: string,
		headers: Record<string, string>,
		label = `alpha-${appPort}`,
	) =>
		fetch(`http://127.0.0.1:${front.port}${path}`, {
			headers: { host: `${label}.ports.test`, ...headers },
			redirect: "manual",
		});

	/** A WebSocket the page opens to the task's server, once it is open. */
	const socketAt = async (path: string, protocols: string[]) => {
		const options: Bun.WebSocketOptions = {
			headers: {
				host: `alpha-${appPort}.ports.test`,
				[ACCESS_HEADER]: await fake.token(),
			},
			protocols,
		};
		const socket = new WebSocket(
			`ws://127.0.0.1:${front.port}${path}`,
			options as string[],
		);
		await new Promise((resolve) => socket.addEventListener("open", resolve));
		return socket;
	};

	it("lists the port the task's server listens on, with both its links", async () => {
		expect(await ports.links()).toEqual([
			{
				task: "alpha",
				port: appPort,
				local: `http://127.0.0.1:${appPort}`,
				remote: `https://alpha-${appPort}.ports.test`,
			},
		]);
	});

	it("proxies a request Access let through to the task's server, as its own localhost", async () => {
		const token = await fake.token();

		const response = await at("/app", {
			[ACCESS_HEADER]: token,
			cookie: `theme=dark; CF_Authorization=${token}`,
		});

		expect(await response.json()).toEqual({
			path: "/app",
			host: `localhost:${appPort}`,
			cookie: "theme=dark",
			"x-forwarded-host": `alpha-${appPort}.ports.test`,
			[ACCESS_HEADER]: null,
		});
	});

	it("refuses a request without an Access token", async () => {
		const response = await at("/app", {});

		expect(response.status).toBe(403);
	});

	it("sends a redirect to the task's own localhost back to its port host", async () => {
		const response = await at("/login", {
			[ACCESS_HEADER]: await fake.token(),
		});

		expect(response.headers.get("location")).toBe(
			`https://alpha-${appPort}.ports.test/home`,
		);
	});

	it("says no task serves a port nothing in a task listens on", async () => {
		const response = await at(
			"/",
			{ [ACCESS_HEADER]: await fake.token() },
			`alpha-${front.port}`,
		);

		expect(response.status).toBe(404);
	});

	it("leaves any other host to the page", async () => {
		const response = await fetch(`http://127.0.0.1:${front.port}/`);

		expect(await response.text()).toBe("the page");
	});

	it("carries a WebSocket to the task's server, with the subprotocol it chose", async () => {
		const socket = await socketAt("/hmr", ["vite-hmr"]);

		socket.send("hi");
		const heard = await new Promise<string>((resolve) =>
			socket.addEventListener("message", (event) =>
				resolve(String(event.data)),
			),
		);

		expect(heard).toBe("echo hi");
		expect(socket.protocol).toBe("vite-hmr");
		socket.close();
	});

	it("proxies a tunnel-exposed rig's animal subdomain behind Access and rebases redirects", async () => {
		rigTargets.routes = [
			{ label: "cat", port: appPort, run: "vexml/dev@main" },
		];
		const token = await fake.token();

		const refused = await at("/app", {}, "cat");
		expect(refused.status).toBe(403);

		const response = await at("/app", { [ACCESS_HEADER]: token }, "cat");
		expect(await response.json()).toEqual({
			path: "/app",
			host: `localhost:${appPort}`,
			cookie: null,
			"x-forwarded-host": "cat.ports.test",
			[ACCESS_HEADER]: null,
		});

		const redirect = await at("/login", { [ACCESS_HEADER]: token }, "cat");
		expect(redirect.headers.get("location")).toBe(
			"https://cat.ports.test/home",
		);
	});

	it("refuses and hides ports belonging to rigs excluded from splates's proxy", async () => {
		rigTargets.excluded = new Set([appPort]);

		expect(await ports.links()).toEqual([]);
		const response = await at("/app", { [ACCESS_HEADER]: await fake.token() });
		expect(response.status).toBe(404);
	});
});

/** A task's dev server: says what it was asked, redirects, and echoes a WebSocket. */
const APP = `
const server = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	fetch(request, server) {
		const url = new URL(request.url);
		if (url.pathname === "/hmr") {
			return server.upgrade(request, {
				headers: { "sec-websocket-protocol": "vite-hmr" },
			}) ? undefined : new Response("no", { status: 400 });
		}
		if (url.pathname === "/login") {
			return Response.redirect("http://localhost:" + server.port + "/home", 302);
		}
		const said = {};
		for (const name of ["host", "cookie", "x-forwarded-host", "${ACCESS_HEADER}"]) {
			said[name] = request.headers.get(name);
		}
		return Response.json({ path: url.pathname, ...said });
	},
	websocket: { message(socket, message) { socket.send("echo " + message); } },
});
process.stdout.write(String(server.port) + "\\n");
`;
