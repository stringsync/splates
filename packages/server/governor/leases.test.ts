import { describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { MemoryLogger } from "core/log";
import { FakeTimer } from "core/time/testing";
import type { LeaseMarker } from "./lease-marker";
import {
	type BenchmarkInconclusive,
	DRAIN_LIMIT,
	ExclusiveLeases,
	HEARTBEAT_LOST,
	QUIET_FOR,
	RUN_LIMIT,
} from "./leases";
import type { MemoryState } from "./memory";
import type { Flag, Mode } from "./settings";
import type { HostSample, SampledWorkload } from "./telemetry";
import type { Workload } from "./workload";

describe("ExclusiveLeases", () => {
	it("runs at once as Normal and holds nothing with exclusive benchmarks off", async () => {
		const { leases, state } = host();
		state.flagsOn = [];
		const lease = await leases.request("bench", 42);
		expect(lease).toMatchObject({ state: "running", exclusive: false });
		expect(leases.hold()).toBeNull();
		expect(leases.roots()).toMatchObject([
			{ pid: 42, workload: { id: "benchmark:0", class: "normal" } },
		]);
	});

	it("drains until the running merge check ends and other work stays quiet, holding starts and gates meanwhile", async () => {
		const { leases, state, markers, pass } = host();
		state.merging = true;
		const lease = await leases.request("bench", 42);
		expect(lease.state).toBe("draining");
		expect(leases.hold()).toBe("waiting for benchmark: bench");
		expect(markers.at(-1)).toMatchObject({ id: "0", label: "bench" });
		await pass(30_000, ["0"]);
		expect((await leases.beat("0"))?.why).toBe(
			"waiting for Merge check of b to finish",
		);
		state.merging = false;
		state.other = 0.2;
		await pass(30_000, ["0"]);
		expect((await leases.beat("0"))?.state).toBe("draining");
		state.other = 0.02;
		await pass(QUIET_FOR.ms - 1000, ["0"]);
		expect((await leases.beat("0"))?.state).toBe("draining");
		await pass(2000, ["0"]);
		expect((await leases.beat("0"))?.state).toBe("running");
		expect(leases.hold()).toBe("waiting for benchmark: bench");
		expect(leases.roots()).toMatchObject([
			{ pid: 42, workload: { id: "benchmark:0", class: "exclusive" } },
		]);
	});

	it("tells of each start and end of a hold, so held starts ask again", async () => {
		const { leases, holds } = host();
		await leases.request("bench", 42);
		expect(leases.holding()).toEqual({
			reason: "waiting for benchmark: bench",
			since: 1_000_000,
		});
		await leases.release("0");
		expect(leases.holding()).toBeNull();
		expect(holds.count).toBe(2);
	});

	it("moves other trees to background QoS, never the benchmark, and puts them back when it ends", async () => {
		const { leases, lowered, restored, markers, pass } = host();
		await leases.request("bench", 42);
		await pass(QUIET_FOR.ms + 2000, ["0"]);
		expect(lowered).toEqual([AGENT.id]);
		const released = await leases.release("0");
		expect(released).toMatchObject({
			state: "released",
			verdict: "inconclusive",
		});
		expect(restored.at(-1)).toEqual([AGENT.id]);
		expect(markers.at(-1)).toBeNull();
		expect(leases.hold()).toBeNull();
	});

	it("judges a clean run clean, and a run under injected load inconclusive, raising the signal", async () => {
		const { leases, clock, state, signals, pass } = host();
		await leases.request("bench", 42);
		await pass(QUIET_FOR.ms + 2000, ["0"]);
		state.benchmarkCpu = 2;
		let start = clock.now;
		await pass(30_000, ["0"]);
		const clean = await leases.run("0", {
			arm: "run",
			start,
			end: clock.now,
			exitCode: 0,
		});
		expect(clean?.verdict).toMatchObject({ verdict: "clean", reasons: [] });
		// Synthetic host load during the next run.
		start = clock.now;
		state.other = 0.3;
		await pass(10_000, ["0"]);
		const noisy = await leases.run("0", {
			arm: "run",
			start,
			end: clock.now,
			exitCode: 0,
		});
		expect(noisy?.verdict.verdict).toBe("inconclusive");
		expect(noisy?.verdict.reasons.map((each) => each.rule)).toEqual([
			"other-cpu",
			"other-cpu-peak",
		]);
		const released = await leases.release("0");
		expect(released).toMatchObject({
			state: "inconclusive",
			verdict: "inconclusive",
		});
		expect(signals).toMatchObject([
			{ lease: "0", rule: "other-cpu", at: start + 1000 },
		]);
	});

	it("releases clean with every run clean", async () => {
		const { leases, clock, state, signals, pass } = host();
		await leases.request("bench", 42);
		await pass(QUIET_FOR.ms + 2000, ["0"]);
		state.benchmarkCpu = 2;
		const start = clock.now;
		await pass(10_000, ["0"]);
		await leases.run("0", { arm: "run", start, end: clock.now, exitCode: 0 });
		expect(await leases.release("0")).toMatchObject({
			state: "released",
			verdict: "clean",
			comparison: null,
		});
		expect(signals).toEqual([]);
	});

	it("queues a second lease behind the first, one at a time", async () => {
		const { leases, pass } = host();
		await leases.request("one", 1);
		const second = await leases.request("two", 2);
		expect(second).toMatchObject({
			state: "queued",
			place: 1,
			why: "waiting behind one",
		});
		await pass(QUIET_FOR.ms + 2000, ["0", "1"]);
		expect((await leases.beat("1"))?.state).toBe("queued");
		await leases.release("0");
		await pass(2000, ["1"]);
		expect((await leases.beat("1"))?.state).toBe("draining");
		expect(leases.hold()).toBe("waiting for benchmark: two");
	});

	it("gives up a drain after 10 minutes as inconclusive, releasing the holds", async () => {
		const { leases, state, signals, pass } = host();
		state.other = 0.5;
		await leases.request("bench", 42);
		await pass(DRAIN_LIMIT.ms + 2000, ["0"]);
		expect((await leases.beat("0"))?.state).toBe("inconclusive");
		expect(leases.hold()).toBeNull();
		expect(signals).toMatchObject([{ lease: "0", rule: "drain-timeout" }]);
	});

	it("releases a lease whose caller died, so a crash never holds the machine", async () => {
		const { leases, markers, pass } = host();
		await leases.request("bench", 42);
		expect(leases.hold()).not.toBeNull();
		await pass(HEARTBEAT_LOST.ms + 2000);
		expect((await leases.beat("0"))?.state).toBe("cancelled");
		expect(leases.hold()).toBeNull();
		expect(markers.at(-1)).toBeNull();
		expect(leases.roots()).toEqual([]);
	});

	it("ends a run over 20 minutes as inconclusive", async () => {
		const { leases, pass } = host();
		await leases.request("bench", 42);
		await pass(QUIET_FOR.ms + 2000, ["0"]);
		await pass(RUN_LIMIT.ms + 2000, ["0"]);
		expect(await leases.beat("0")).toMatchObject({
			state: "inconclusive",
			reasons: [{ rule: "lease-timeout" }],
		});
		expect(leases.hold()).toBeNull();
	});

	it("taints the run on a breaker trip, and fails open when the governor stops acting", async () => {
		const { leases, state, pass } = host();
		await leases.request("bench", 42);
		await pass(QUIET_FOR.ms + 2000, ["0"]);
		state.trips = 1;
		state.mode = "observe";
		await pass(2000, ["0"]);
		expect(leases.hold()).toBeNull();
		expect(await leases.beat("0")).toMatchObject({
			state: "running",
			exclusive: false,
		});
		expect((await leases.beat("0"))?.reasons.map((each) => each.rule)).toEqual([
			"breaker",
			"governor-stopped",
		]);
	});

	it("compares baseline and candidate runs in one lease", async () => {
		const { leases, clock, state, pass } = host();
		await leases.request("bench", 42);
		await pass(QUIET_FOR.ms + 2000, ["0"]);
		state.benchmarkCpu = 2;
		for (let pair = 0; pair < 3; pair++) {
			for (const [arm, ms] of [
				["baseline", 5000],
				["candidate", 6000],
			] as const) {
				const start = clock.now;
				await pass(ms, ["0"]);
				await leases.run("0", { arm, start, end: clock.now, exitCode: 0 });
			}
		}
		expect(await leases.release("0")).toMatchObject({
			state: "released",
			verdict: "clean",
			comparison: {
				verdict: "clean",
				pairs: 3,
				cleanPairs: 3,
				medianDiffMs: 1000,
				spread: { min: 1000, max: 1000 },
			},
		});
	});
});

const AGENT: Workload = {
	id: "conversation:a",
	kind: "conversation",
	class: "normal",
	label: "Agent a",
	task: "a",
};

function host() {
	const clock = { now: 1_000_000 };
	const state = {
		mode: "active" as Mode,
		flagsOn: ["exclusiveBenchmarks"] as Flag[],
		trips: 0,
		memory: "normal" as MemoryState,
		/** Other work's CPU share in the next sample. */
		other: 0.02,
		benchmarkCpu: 0,
		merging: false,
	};
	const markers: (LeaseMarker | null)[] = [];
	const lowered: string[] = [];
	const restored: string[][] = [];
	const signals: BenchmarkInconclusive[] = [];
	const holds = { count: 0 };
	let latest: HostSample | null = null;
	const sample = (): HostSample => {
		const workloads: SampledWorkload[] = [
			{
				...AGENT,
				cpu: 0,
				memory: 0,
				background: 0,
				runnable: null,
				performance: null,
				processes: 3,
			},
		];
		if (state.merging) {
			workloads.push({
				id: "merge:b",
				kind: "merge",
				class: "protected",
				label: "Merge check of b",
				task: "b",
				cpu: 4,
				memory: 0,
				background: 0,
				runnable: null,
				performance: null,
				processes: 9,
			});
		}
		for (const lease of leases.roots()) {
			workloads.push({
				...lease.workload,
				cpu: state.benchmarkCpu,
				memory: 0,
				background: 0,
				runnable: null,
				performance: state.benchmarkCpu * 0.97,
				processes: 1,
			});
		}
		return {
			at: clock.now,
			cpu: state.other + state.benchmarkCpu / 10,
			cores: Array(10).fill(0),
			smoothed: state.other,
			memory: {
				total: 1,
				available: 1,
				held: 0,
				compressed: null,
				purgeable: null,
				swap: null,
				counters: null,
				pressure: "normal",
			},
			rates: { swapins: 0, swapouts: 0, pageouts: 0, compressions: 0 },
			workloads,
			cost: 0,
		};
	};
	const leases = new ExclusiveLeases({
		telemetry: {
			latest: () => latest,
			workloads: () =>
				(latest?.workloads ?? []).map((each) => ({
					workload: {
						id: each.id,
						kind: each.kind,
						class: each.class,
						label: each.label,
						task: each.task,
					},
					cpu: each.cpu,
					background: null,
					runnable: null,
					performance: null,
					memory: 0,
					processes: each.processes,
				})),
			processes: () => [
				{ pid: 10, start: 1, ppid: 1, workload: AGENT.id, cpu: 0, memory: 0 },
				{
					pid: 11,
					start: 1,
					ppid: 10,
					workload: "benchmark:0",
					cpu: 0,
					memory: 0,
				},
			],
		},
		governor: {
			get mode() {
				return state.mode;
			},
			get flagsOn() {
				return state.flagsOn;
			},
			state: () => ({
				breaker: { tripped: false, last: null, trips: state.trips },
				memory: { state: state.memory, since: null, why: null },
			}),
		},
		priority: {
			lower: async (workload, rows) => {
				if (workload.class !== "normal" && workload.class !== "background") {
					return { lowered: 0, skipped: [] };
				}
				lowered.push(workload.id);
				return { lowered: rows.length, skipped: [] };
			},
			restore: async (which) => {
				const back = lowered.filter((workload) => which({ workload }));
				restored.push(back);
				return { restored: back.length, gone: 0, failed: [] };
			},
		},
		marker: { write: async (marker) => void markers.push(marker) },
		environment: { read: async () => ({ thermal: false, battery: false }) },
		listener: { benchmarkInconclusive: (each) => void signals.push(each) },
		onHold: () => void holds.count++,
		ids: new CounterIdProvider(),
		timer: new FakeTimer(),
		now: () => clock.now,
		log: new MemoryLogger(),
	});
	/** Advances `ms` a second at a time, sampling and beating `beat` each second. */
	const pass = async (ms: number, beat: string[] = []): Promise<void> => {
		for (let at = 0; at < ms; at += 1000) {
			clock.now += 1000;
			latest = sample();
			for (const id of beat) {
				await leases.beat(id);
			}
			await leases.tick();
		}
	};
	return {
		leases,
		clock,
		state,
		markers,
		lowered,
		restored,
		signals,
		holds,
		pass,
	};
}
