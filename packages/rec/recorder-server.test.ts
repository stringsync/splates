import { expect, test } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeFs, FakePs } from "core/system/testing";
import { FakeWallClock } from "core/time/testing";
import { type ToControl, UNKNOWN_STATS } from "./protocol";
import { RecorderServer } from "./recorder-server";
import { followingLabels } from "./session-sources";

const GRACE_MS = 150;

test("a control panel closing while staged ends rec after the grace, unless it reconnects", async () => {
	const server = new RecorderServer(createServerDeps(), "/tmp/rec-test", {
		panelGraceMs: GRACE_MS,
	});
	try {
		const url = `${server.origin.replace("http", "ws")}/ws`;
		let ended = false;
		void server.closed.then(() => {
			ended = true;
		});
		const first = await connect(url);
		first.close();
		await new Promise((resolve) => setTimeout(resolve, 20));
		const second = await connect(url);
		await new Promise((resolve) => setTimeout(resolve, GRACE_MS * 3));
		expect(ended).toBe(false);
		second.close();
		await new Promise((resolve) => setTimeout(resolve, GRACE_MS * 3));
		expect(ended).toBe(true);
		expect(server.recordingNow).toBe(false);
	} finally {
		server.dispose();
	}
}, 15_000);

test("status has no lastOutcome before a recording has ended", async () => {
	const server = new RecorderServer(createServerDeps(), "/tmp/rec-test");
	try {
		const body = await (await fetch(`${server.origin}/__rec/status`)).json();
		expect(body).not.toHaveProperty("lastOutcome");
	} finally {
		server.dispose();
	}
});

test("salvage with no recording in progress does nothing", async () => {
	const server = new RecorderServer(createServerDeps(), "/tmp/rec-test");
	try {
		await server.salvage();
		expect(server.recordingNow).toBe(false);
	} finally {
		server.dispose();
	}
});

test("reports browser sources plus docker, tail, and command logs in followingLabels", () => {
	expect(followingLabels()).toEqual(["Console", "network"]);
	expect(followingLabels({ docker: "true" })).toEqual([
		"Console",
		"network",
		"docker",
	]);
	expect(
		followingLabels({
			docker: "api, worker",
			tails: ["/var/log/app.log@-5m", "/tmp/jobs.log"],
			logs: [{ name: "cloud", command: "bin/logs", zone: "utc" }],
		}),
	).toEqual([
		"Console",
		"network",
		"docker:api",
		"docker:worker",
		"app.log",
		"jobs.log",
		"cloud",
	]);
});

test("sends configured Following context when the control panel connects", async () => {
	const server = new RecorderServer(createServerDeps(), "/tmp/rec-context", {
		baseName: "brave-copper-otter",
		sources: {
			docker: "api",
			tails: ["/var/log/server.log@-5m"],
			logs: [{ name: "staging", command: "echo ok", zone: "local" }],
		},
	});
	try {
		const socket = await connect(`${server.origin.replace("http", "ws")}/ws`);
		const log = new ControlMessageLog(socket);
		const context = await log.waitFor("context");
		expect(context.message.following).toEqual([
			"Console",
			"network",
			"docker:api",
			"server.log",
			"staging",
		]);
		socket.close();
	} finally {
		server.dispose();
	}
});

test("re-randomizes generated names after Stop and avoids used names", async () => {
	let seq = 0;
	const pool = ["warm-cedar-lynx", "quiet-amber-finch", "steady-cobalt-wren"];
	const server = new RecorderServer(
		createServerDeps(),
		{ next: async () => `/tmp/rec-rand-${++seq}` },
		{
			baseName: "brave-copper-otter",
			randomNames: true,
			usedNames: new Set(["warm-cedar-lynx"]),
			pickName: (used) => {
				const free = pool.find((name) => !used.has(name));
				if (!free) {
					throw new Error("exhausted");
				}
				return free;
			},
		},
	);
	try {
		const socket = await connect(`${server.origin.replace("http", "ws")}/ws`);
		const log = new ControlMessageLog(socket);
		expect((await log.waitFor("name")).message.name).toBe("brave-copper-otter");

		const first = await recordClip(socket, log, 1_000, 43_000);
		expect(first.saved).toEqual({
			type: "saved",
			name: "brave-copper-otter",
			dir: "/tmp/rec-rand-1",
			startedAt: 1_000,
			stoppedAt: 43_000,
		});
		expect(first.nextName.name).toBe("quiet-amber-finch");

		const second = await recordClip(socket, log, 50_000, 65_000);
		expect(second.saved.name).toBe("quiet-amber-finch");
		expect(second.nextName.name).toBe("steady-cobalt-wren");
		socket.close();
	} finally {
		server.dispose();
	}
});

test("increments custom --name after Stop while skipping occupied names", async () => {
	let seq = 0;
	const server = new RecorderServer(
		createServerDeps(),
		{ next: async () => `/tmp/rec-inc-${++seq}` },
		{
			baseName: "checkout-bug",
			randomNames: false,
			usedNames: new Set(["checkout-bug-2"]),
		},
	);
	try {
		const socket = await connect(`${server.origin.replace("http", "ws")}/ws`);
		const log = new ControlMessageLog(socket);
		expect((await log.waitFor("name")).message.name).toBe("checkout-bug");

		const first = await recordClip(socket, log, 1_000, 12_000);
		expect(first.saved.name).toBe("checkout-bug");
		expect(first.nextName.name).toBe("checkout-bug-3");

		const second = await recordClip(socket, log, 20_000, 31_000);
		expect(second.saved.name).toBe("checkout-bug-3");
		expect(second.nextName.name).toBe("checkout-bug-4");
		socket.close();
	} finally {
		server.dispose();
	}
});

test("rerolls to a fresh unused name and switches custom names to random mode", async () => {
	let seq = 0;
	const pool = ["warm-cedar-lynx", "quiet-amber-finch"];
	const server = new RecorderServer(
		createServerDeps(),
		{ next: async () => `/tmp/rec-reroll-${++seq}` },
		{
			baseName: "checkout-bug",
			randomNames: false,
			pickName: (used) => {
				const free = pool.find((name) => !used.has(name));
				if (!free) {
					throw new Error("exhausted");
				}
				return free;
			},
		},
	);
	try {
		const socket = await connect(`${server.origin.replace("http", "ws")}/ws`);
		const log = new ControlMessageLog(socket);
		const initial = await log.waitFor("name");
		expect(initial.message.name).toBe("checkout-bug");

		socket.send(JSON.stringify({ type: "reroll-name" }));
		const rerolled = await log.waitFor("name", initial.index + 1);
		expect(rerolled.message.name).toBe("warm-cedar-lynx");

		const clip = await recordClip(socket, log, 1_000, 10_000);
		expect(clip.saved.name).toBe("warm-cedar-lynx");
		expect(clip.nextName.name).toBe("quiet-amber-finch");

		// Rerolling while recording is ignored.
		const beforeStart = log.received.length;
		socket.send(
			JSON.stringify({
				type: "started",
				at: 20_000,
				mimeType: "video/webm",
				width: 1280,
				height: 720,
			}),
		);
		await log.waitFor("name", beforeStart);
		socket.send(JSON.stringify({ type: "reroll-name" }));
		socket.send(
			JSON.stringify({ type: "stopped", at: 25_000, stats: UNKNOWN_STATS }),
		);
		const second = await log.waitFor("saved", beforeStart);
		expect(second.message.name).toBe("quiet-amber-finch");
		socket.close();
	} finally {
		server.dispose();
	}
});

test("pushes live processed and process-failed updates over the control socket", async () => {
	const server = new RecorderServer(
		createServerDeps(),
		"/tmp/rec-live-status",
		{
			baseName: "brave-copper-otter",
		},
	);
	try {
		const socket = await connect(`${server.origin.replace("http", "ws")}/ws`);
		const log = new ControlMessageLog(socket);
		await log.waitFor("name");

		server.reportProcessed("brave-copper-otter", "/tmp/s1");
		const done = await log.waitFor("processed");
		expect(done.message).toEqual({
			type: "processed",
			name: "brave-copper-otter",
			dir: "/tmp/s1",
		});

		server.reportProcessFailed(
			"quiet-amber-finch",
			"/tmp/s2",
			"whisper failed",
		);
		const failed = await log.waitFor("process-failed");
		expect(failed.message).toEqual({
			type: "process-failed",
			name: "quiet-amber-finch",
			dir: "/tmp/s2",
			reason: "whisper failed",
		});
		socket.close();
	} finally {
		server.dispose();
	}
});

function connect(url: string): Promise<WebSocket> {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		socket.onopen = () => resolve(socket);
		socket.onerror = () => reject(new Error("connect failed"));
	});
}

function createServerDeps() {
	return {
		fs: new FakeFs(),
		ps: new FakePs(),
		log: new MemoryLogger(),
		wall: new FakeWallClock(1_700_000_000_000),
	};
}

class ControlMessageLog {
	readonly received: ToControl[] = [];
	private waiters: Array<() => void> = [];

	constructor(socket: WebSocket) {
		socket.onmessage = (event) => {
			if (typeof event.data !== "string") {
				return;
			}
			this.received.push(JSON.parse(event.data) as ToControl);
			const waiting = this.waiters;
			this.waiters = [];
			for (const wake of waiting) {
				wake();
			}
		};
	}

	async waitFor<T extends ToControl["type"]>(
		type: T,
		afterIndex = 0,
	): Promise<{ message: Extract<ToControl, { type: T }>; index: number }> {
		while (true) {
			for (let i = afterIndex; i < this.received.length; i++) {
				const item = this.received[i];
				if (item?.type === type) {
					return {
						message: item as Extract<ToControl, { type: T }>,
						index: i,
					};
				}
			}
			await new Promise<void>((resolve) => this.waiters.push(resolve));
		}
	}
}

async function recordClip(
	socket: WebSocket,
	log: ControlMessageLog,
	startedAt: number,
	stoppedAt: number,
) {
	const before = log.received.length;
	socket.send(
		JSON.stringify({
			type: "started",
			at: startedAt,
			mimeType: "video/webm",
			width: 1280,
			height: 720,
			mic: "Built-in Mic",
		}),
	);
	await log.waitFor("name", before);
	socket.send(
		JSON.stringify({
			type: "stopped",
			at: stoppedAt,
			stats: UNKNOWN_STATS,
		}),
	);
	const saved = await log.waitFor("saved", before);
	const nextName = await log.waitFor("name", saved.index + 1);
	return { saved: saved.message, nextName: nextName.message };
}
