import { describe, expect, it } from "bun:test";
import {
	mergeMarker,
	ProcessLedger,
	type Root,
	WORKLOAD_ENV,
	type Workload,
} from "./index";
import type { ProcessSample } from "./probe";

describe("ProcessLedger", () => {
	it("gives each tree's CPU and memory to its nearest root, in cores", async () => {
		const ledger = new ProcessLedger();
		const roots: Root[] = [
			{ pid: 10, workload: SERVER },
			{ pid: 20, workload: workload("conversation:a") },
		];
		// The agent runs under the server, its tool under the agent.
		await ledger.observe(
			[proc(10, 1), proc(20, 10), proc(21, 20), proc(99, 1)],
			roots,
			10_000,
		);
		const reading = await ledger.observe(
			[
				proc(10, 1, { cpu: 100 }),
				proc(20, 10, { cpu: 500 }),
				proc(21, 20, { cpu: 1500, memory: 5000 }),
				proc(99, 1, { cpu: 250 }),
			],
			roots,
			12_000,
		);
		expect(usageOf(reading, "server")?.cpu).toBeCloseTo(0.05);
		expect(usageOf(reading, "conversation:a")?.cpu).toBeCloseTo(1);
		expect(usageOf(reading, "conversation:a")?.memory).toBe(6000);
		expect(usageOf(reading, "conversation:a")?.processes).toBe(2);
		// Other apps' use is the host's less the workloads', so only counted here.
		expect(usageOf(reading, "other")).toMatchObject({ cpu: 0, processes: 1 });
		expect(reading.processes.map((each) => each.pid)).toEqual([10, 20, 21]);
	});

	it("starts a reused pid afresh rather than taking its CPU as the old one's", async () => {
		const ledger = new ProcessLedger();
		const roots = [{ pid: 10, workload: SERVER }];
		await ledger.observe(
			[proc(10, 1), proc(30, 10, { cpu: 9000 })],
			roots,
			10_000,
		);
		// Pid 30 ended and an unrelated process took it, having used 200 ms
		// already when first listed and started before the last observation.
		const reading = await ledger.observe(
			[proc(10, 1), proc(30, 1, { start: 5, cpu: 200, pgid: 77 })],
			roots,
			11_000,
		);
		expect(ledger.counts.reused).toBe(1);
		expect(usageOf(reading, "other")?.processes).toBe(1);
		expect(usageOf(reading, "server")?.processes).toBe(1);
	});

	it("does not bind a root whose pid now belongs to another process", async () => {
		const ledger = new ProcessLedger();
		const agent = workload("conversation:a");
		await ledger.observe(
			[proc(10, 1), proc(20, 10, { start: 2 })],
			[
				{ pid: 10, workload: SERVER },
				{ pid: 20, workload: agent },
			],
			10_000,
		);
		// The agent died; its record still names pid 20, now someone else's.
		const reading = await ledger.observe(
			[proc(10, 1), proc(20, 1, { start: 9, pgid: 55 })],
			[
				{ pid: 10, workload: SERVER },
				{ pid: 20, workload: agent },
			],
			11_000,
		);
		expect(ledger.counts.staleRoots).toBe(1);
		expect(usageOf(reading, "conversation:a")).toBeUndefined();
		expect(reading.processes.some((each) => each.pid === 20)).toBe(false);
		expect(usageOf(reading, "other")?.processes).toBe(1);
	});

	it("keeps a reparented process with the workload it had when first seen", async () => {
		const ledger = new ProcessLedger();
		const roots: Root[] = [
			{ pid: 10, workload: SERVER },
			{ pid: 20, workload: workload("conversation:a") },
		];
		await ledger.observe(
			[proc(10, 1), proc(20, 10), proc(40, 20, { pgid: 40 })],
			roots,
			10_000,
		);
		// Chromium detaches to launchd, in a group of its own.
		const reading = await ledger.observe(
			[proc(10, 1), proc(20, 10), proc(40, 1, { pgid: 40, cpu: 1000 })],
			roots,
			11_000,
		);
		expect(reading.processes.find((each) => each.pid === 40)?.workload).toBe(
			"conversation:a",
		);
		expect(usageOf(reading, "conversation:a")?.cpu).toBeCloseTo(1);
	});

	it("gives a process never seen under a root to a root in its group", async () => {
		const ledger = new ProcessLedger();
		// A worker left running from a server before, orphaned in its group.
		const reading = await ledger.observe(
			[proc(10, 1, { pgid: 10 }), proc(50, 1, { pgid: 10 })],
			[{ pid: 10, workload: SERVER }],
			10_000,
		);
		expect(reading.processes.find((each) => each.pid === 50)?.workload).toBe(
			"server",
		);
	});

	it("gives a shared service its highest live user's class, and Background with none", async () => {
		const ledger = new ProcessLedger();
		const service = workload("service:lsp", { kind: "service", class: null });
		const normal = workload("conversation:a");
		const merge = workload("merge:t", { kind: "merge", class: "protected" });
		const table = [proc(10, 1), proc(20, 10), proc(30, 10), proc(60, 10)];
		const shared = (users: string[], alive: Root[]) =>
			ledger.observe(
				table,
				[
					{ pid: 10, workload: SERVER },
					...alive,
					{ pid: 60, workload: service, users },
				],
				10_000,
			);
		const agent = { pid: 20, workload: normal };
		const gate = { pid: 30, workload: merge };
		let reading = await shared(["conversation:a", "merge:t"], [agent, gate]);
		expect(usageOf(reading, "service:lsp")?.workload.class).toBe("protected");
		reading = await shared(["conversation:a", "merge:t"], [agent]);
		expect(usageOf(reading, "service:lsp")?.workload.class).toBe("normal");
		reading = await shared(["conversation:a"], []);
		expect(usageOf(reading, "service:lsp")).toBeUndefined();
		expect(usageOf(reading, "leftover:service:lsp")?.workload.class).toBe(
			"background",
		);
	});

	it("makes what an ended workload left running a Background leftover", async () => {
		const ledger = new ProcessLedger();
		const agent = workload("conversation:a", { task: "fix-it" });
		await ledger.observe(
			[proc(10, 1), proc(20, 10), proc(21, 20)],
			[
				{ pid: 10, workload: SERVER },
				{ pid: 20, workload: agent },
			],
			10_000,
		);
		// The agent ended; the dev server it started lives on under launchd.
		const reading = await ledger.observe(
			[proc(10, 1), proc(21, 1)],
			[{ pid: 10, workload: SERVER }],
			11_000,
		);
		const leftover = usageOf(reading, "leftover:conversation:a");
		expect(leftover?.workload).toMatchObject({
			kind: "leftover",
			class: "background",
			task: "fix-it",
		});
	});

	it("reads a declared workload from the environment of the server's new children, once each", async () => {
		const asked: number[] = [];
		const ledger = new ProcessLedger({
			probe: {
				usage: (row) => row as ProcessSample,
				env: async (pid, name) => {
					asked.push(pid);
					return pid === 70 && name === WORKLOAD_ENV
						? mergeMarker("fix-it")
						: null;
				},
			},
		});
		const roots = [{ pid: 10, workload: SERVER }];
		await ledger.observe([proc(10, 1)], roots, 10_000);
		// The merge gate's check, and the test runner it starts.
		const table = [proc(10, 1), proc(70, 10), proc(71, 70), proc(80, 10)];
		let reading = await ledger.observe(table, roots, 11_000);
		expect(reading.processes.find((each) => each.pid === 71)?.workload).toBe(
			"merge:fix-it",
		);
		expect(usageOf(reading, "merge:fix-it")?.workload).toMatchObject({
			kind: "merge",
			class: "protected",
			task: "fix-it",
		});
		reading = await ledger.observe(table, roots, 12_000);
		expect(usageOf(reading, "merge:fix-it")?.processes).toBe(2);
		// The server once on first sight, then 70 and 80; never 71, under the gate.
		expect(asked.sort()).toEqual([10, 70, 80]);
	});

	it("counts a process born since the observation before in full, and one first listed late not at all", async () => {
		const ledger = new ProcessLedger();
		const roots = [{ pid: 10, workload: SERVER }];
		await ledger.observe([proc(10, 1)], roots, 10_000);
		const reading = await ledger.observe(
			[
				proc(10, 1),
				proc(11, 10, { start: 10.5, cpu: 400 }),
				proc(12, 10, { start: 2, cpu: 9000 }),
			],
			roots,
			11_000,
		);
		expect(usageOf(reading, "server")?.cpu).toBeCloseTo(0.4);
	});

	it("measures background-QoS and runnable time beside CPU", async () => {
		const ledger = new ProcessLedger();
		const roots = [{ pid: 10, workload: SERVER }];
		await ledger.observe([proc(10, 1)], roots, 10_000);
		const reading = await ledger.observe(
			[proc(10, 1, { cpu: 500, background: 250, runnable: 900 })],
			roots,
			11_000,
		);
		const server = usageOf(reading, "server");
		expect(server?.background).toBeCloseTo(0.25);
		expect(server?.runnable).toBeCloseTo(0.9);
		expect(server?.performance).toBeCloseTo(0.5);
	});
});

/** A process started at `start` seconds, having spent `cpu` ms. */
function proc(
	pid: number,
	ppid: number,
	{
		start = 1,
		cpu = 0,
		pgid = pid,
		memory = 1000,
		background = 0,
		runnable = 0,
	}: Partial<{
		start: number;
		cpu: number;
		pgid: number;
		memory: number;
		background: number;
		runnable: number;
	}> = {},
): ProcessSample {
	return {
		pid,
		ppid,
		pgid,
		start: start * 1e6,
		cpu: cpu * 1e6,
		memory,
		background: background * 1e6,
		runnable: runnable * 1e6,
		performance: cpu * 1e6,
	};
}

function workload(id: string, extra: Partial<Workload> = {}): Workload {
	return {
		id,
		kind: "conversation",
		class: "normal",
		label: id,
		task: null,
		...extra,
	};
}

const SERVER = workload("server", { kind: "server", class: "protected" });

function usageOf(
	reading: Awaited<ReturnType<ProcessLedger["observe"]>>,
	id: string,
) {
	return reading.workloads.find((each) => each.workload.id === id);
}
