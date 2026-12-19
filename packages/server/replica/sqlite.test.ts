import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryLogger } from "core/log";
import { NodeFs } from "core/system";
import { FakePs } from "core/system/testing";
import { Duration, SystemTimer, SystemWallClock } from "core/time";
import { SqliteStorage } from "../storage";
import { Replicator } from "./index";
import { DirReplica, FakeS3, S3Replica } from "./testing";

// The server's records are a SQLite database every process on the machine
// writes, so the replicator must hear a CLI's writes through the database.
describe("Replicator over a SQLite database", () => {
	let dir: string;
	let server: SqliteStorage;
	let cli: SqliteStorage;
	let replicator: Replicator;
	beforeEach(async () => {
		dir = await realpath(await mkdtemp(join(tmpdir(), "splates-replica-")));
		const open = () =>
			SqliteStorage.open(`${dir}/state.db`, {
				fs: new NodeFs(),
				ps: new FakePs(),
				pollMs: 10,
			});
		server = open();
		cli = open();
		replicator = new Replicator({
			storage: server,
			replica: new DirReplica(`${dir}/replica`, new NodeFs()),
			timer: new SystemTimer(),
			clock: new SystemWallClock(),
			log: new MemoryLogger(),
			host: "mac",
			batch: Duration.ms(20),
		});
	});
	afterEach(async () => {
		replicator.dispose();
		server.dispose();
		cli.dispose();
		await rm(dir, { recursive: true, force: true });
	});

	it("ships what another process writes, a batch later", async () => {
		await replicator.start();

		await cli.collection("tasks").write("1.md", "from the cli");
		await cli.log("log.jsonl").append({ op: "add" });

		const replica = new DirReplica(`${dir}/replica`, new NodeFs());
		const shipped = async () =>
			(await replica.list("")).map((object) => `${object.key} ${object.size}`);
		for (let i = 0; i < 200 && (await shipped()).length < 3; i++) {
			await Bun.sleep(10);
		}

		expect(await shipped()).toEqual([
			expect.stringMatching(
				/^logs\/log\.jsonl\/0000000001-[0-9a-f]{12}\.jsonl 13$/,
			),
			expect.stringMatching(/^manifest\.json /),
			"values/tasks/1.md 12",
		]);
	});
});

describe("Replicator responsiveness over a large SQLite database", () => {
	const creds = { accessKeyId: "AK", secretAccessKey: "SECRET" };
	let dir: string;
	let storage: SqliteStorage;

	beforeEach(async () => {
		dir = await realpath(await mkdtemp(join(tmpdir(), "splates-replica-lag-")));
		storage = SqliteStorage.open(`${dir}/state.db`, {
			fs: new NodeFs(),
			ps: new FakePs(),
			synchronous: "OFF",
		});
		const finished = storage.collection("finished");
		const payload = new Uint8Array(64 * 1024).fill(65);
		for (let i = 0; i < 150; i++) {
			await finished.writeBytes(`task-${i}.bin`, payload);
		}
	});

	afterEach(async () => {
		storage.dispose();
		await rm(dir, { recursive: true, force: true });
	});

	it("catches up on restart without reading unchanged records or stalling the event loop", async () => {
		const s3 = new FakeS3("records", creds);
		const makeReplica = (fetchFn = s3.fetch) =>
			new S3Replica({
				endpoint: "https://store.example",
				bucket: "records",
				credentials: async () => creds,
				fetch: fetchFn,
			});

		const first = new Replicator({
			storage,
			replica: makeReplica(),
			timer: new SystemTimer(),
			clock: new SystemWallClock(),
			log: new MemoryLogger(),
			host: "mac",
		});
		await first.start();
		first.dispose();

		const writes: string[] = [];
		const trackingFetch = (async (input: string | URL, init?: RequestInit) => {
			if (init?.method === "PUT" || init?.method === "DELETE") {
				writes.push(`${init.method} ${String(input)}`);
			}
			return s3.fetch(input, init);
		}) as unknown as typeof globalThis.fetch;

		let copies = 0;
		const trackedStorage = new Proxy(storage, {
			get(target, prop, receiver) {
				if (prop === "copy") {
					return (key: string, from?: number) => {
						copies++;
						return target.copy(key, from);
					};
				}
				const value = Reflect.get(target, prop, receiver);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});

		const second = new Replicator({
			storage: trackedStorage,
			replica: makeReplica(trackingFetch),
			timer: new SystemTimer(),
			clock: new SystemWallClock(),
			log: new MemoryLogger(),
			host: "mac",
		});
		const maxDelayMs = await measureMaxEventLoopDelay(() => second.start());
		second.dispose();

		expect(copies).toBe(0);
		expect(writes).toEqual([]);
		expect(maxDelayMs).toBeLessThan(1_000);
	});

	it("stays responsive when the replica answers 503 to everything", async () => {
		let calls = 0;
		const always503 = (async () => {
			calls++;
			return new Response(
				'<?xml version="1.0" encoding="UTF-8"?><Error><Code>ServiceUnavailable</Code></Error>',
				{ status: 503 },
			);
		}) as unknown as typeof globalThis.fetch;

		const log = new MemoryLogger();
		const replicator = new Replicator({
			storage,
			replica: new S3Replica({
				endpoint: "https://store.example",
				bucket: "records",
				credentials: async () => creds,
				fetch: always503,
				retryBackoff: Duration.ms(1),
			}),
			timer: new SystemTimer(),
			clock: new SystemWallClock(),
			log,
			host: "mac",
			batch: Duration.secs(10),
		});

		const maxDelayMs = await measureMaxEventLoopDelay(() => replicator.start());
		replicator.dispose();

		expect(calls).toBe(3);
		expect(replicator.status().error).toContain("503: ServiceUnavailable");
		expect(maxDelayMs).toBeLessThan(1_000);
	});

	it("stays responsive and times out when the replica never answers", async () => {
		let calls = 0;
		const neverAnswers = ((_input: string | URL, init?: RequestInit) => {
			calls++;
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(new DOMException("aborted", "AbortError")),
				);
			});
		}) as unknown as typeof globalThis.fetch;

		const replicator = new Replicator({
			storage,
			replica: new S3Replica({
				endpoint: "https://store.example",
				bucket: "records",
				credentials: async () => creds,
				fetch: neverAnswers,
				timeout: Duration.ms(50),
			}),
			timer: new SystemTimer(),
			clock: new SystemWallClock(),
			log: new MemoryLogger(),
			host: "mac",
			batch: Duration.secs(10),
		});

		const maxDelayMs = await measureMaxEventLoopDelay(() => replicator.start());
		replicator.dispose();

		expect(calls).toBe(1);
		expect(replicator.status().error).toContain("timed out after 50ms");
		expect(maxDelayMs).toBeLessThan(1_000);
	});
});

/** Measures the worst timer tick drift in ms while `work` runs. */
async function measureMaxEventLoopDelay(
	work: () => Promise<void>,
): Promise<number> {
	const intervalMs = 10;
	let last = performance.now();
	let maxDelay = 0;
	const timer = setInterval(() => {
		const now = performance.now();
		maxDelay = Math.max(maxDelay, now - last - intervalMs);
		last = now;
	}, intervalMs);
	try {
		await work();
		await new Promise((resolve) => setTimeout(resolve, intervalMs * 2));
	} finally {
		clearInterval(timer);
	}
	return maxDelay;
}
