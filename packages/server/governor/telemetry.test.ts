import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeTimer } from "core/time/testing";
import { MemoryStorage } from "../storage/testing";
import { Machine } from "../workers";
import { SERVER } from "./host";
import {
	type CoreTimes,
	HostTelemetry,
	type MemoryReading,
	type MinuteRollup,
	ProcessLedger,
	type ProcessSample,
	TelemetrySensors,
} from "./index";
import { ewma, RING, SMOOTHING } from "./telemetry";

describe("HostTelemetry", () => {
	it("reads CPU per core and in all from tick deltas, smoothing it", async () => {
		const { host, telemetry, after } = setup();
		await after(1000);
		host.spend(1000, 1, 0.5);
		await after(1000);
		const sample = telemetry.latest();
		expect(sample?.cores).toEqual([1, 0.5]);
		expect(sample?.cpu).toBeCloseTo(0.75);
		// The first sample read nothing, so smoothing starts from 0.
		expect(sample?.smoothed).toBeCloseTo(ewma(0, 0.75, 1000, SMOOTHING.ms));
		for (let second = 0; second < 60; second++) {
			host.spend(1000, 1, 1);
			await after(1000);
		}
		expect(telemetry.latest()?.smoothed).toBeGreaterThan(0.99);
	});

	it("turns cumulative swap and compression counts into rates", async () => {
		const { host, telemetry, after } = setup();
		host.reading = memory({ swapouts: 100, compressions: 1000 });
		await after(1000);
		host.reading = memory({ swapouts: 300, compressions: 1500 });
		await after(2000);
		expect(telemetry.latest()?.rates).toMatchObject({
			swapouts: 100,
			compressions: 250,
		});
	});

	it("keeps the last 15 minutes of samples", async () => {
		const { telemetry, after, now } = setup();
		for (let second = 0; second < RING + 5; second++) {
			await after(1000);
		}
		expect(telemetry.samples()).toHaveLength(RING);
		expect(telemetry.samples()[0]?.at).toBe(now + 6000);
	});

	it("reads memory trends over the last 10 minutes", async () => {
		const { host, telemetry, after } = setup();
		// Available falls by 1 GB a minute from 32 GB.
		for (let second = 0; second <= 600; second++) {
			host.reading = memory({
				available: 32 * GB - (second / 60) * GB,
				compressed: GB + (second / 60) * 0.5 * GB,
			});
			await after(1000);
		}
		const trends = telemetry.trends();
		expect(trends?.available).toBeCloseTo(-GB, -3);
		expect(trends?.compressed).toBeCloseTo(0.5 * GB, -3);
		// 22 GB left, 6.4 GB is 10%: 15.6 minutes at 1 GB a minute.
		expect(trends?.tenPercentIn).toBeCloseTo(15.6, 1);
	});

	it("writes a rollup of each minute once it is over", async () => {
		const { host, telemetry, storage, after } = setup({
			processes: [
				{
					pid: 10,
					ppid: 1,
					pgid: 10,
					start: 0,
					cpu: 0,
					memory: 100 * 2 ** 20,
					background: 0,
					runnable: 0,
					performance: 0,
				},
			],
		});
		host.reading = memory({ pressure: "normal" });
		await after(0);
		host.reading = memory({ pressure: "warn", available: 10 * GB });
		await after(1000);
		// Into the next minute.
		await after(60_000);
		await telemetry.flushed();
		const rollups = await storage
			.log<MinuteRollup>("governor/telemetry.jsonl")
			.replay();
		expect(rollups).toHaveLength(1);
		expect(rollups[0]).toMatchObject({
			samples: 2,
			pressure: "warn",
			memory: { available: 10 * GB },
			workloads: [
				{ id: "server", class: "protected", memory: 100 * 2 ** 20 },
				// Other apps hold what the host holds less the server's.
				{ id: "other", class: null, memory: 24 * GB - 100 * 2 ** 20 },
			],
		});
	});

	it("rotates its rollups daily and drops those past a week", async () => {
		const { telemetry, storage, after } = setup();
		const log = storage.log<MinuteRollup>("governor/telemetry.jsonl", {
			segments: "governor/telemetry",
		});
		for (let day = 0; day < 9; day++) {
			await after(0);
			await after(24 * 60 * 60_000);
			await telemetry.flushed();
		}
		const segments = await log.segments();
		expect(segments).toHaveLength(7);
	});

	it("misses a tick that comes while one is under way", async () => {
		const { telemetry, after } = setup({ processes: [] });
		await Promise.all([after(1000), telemetry.tick()]);
		expect(telemetry.missed).toBe(1);
	});

	it("reads processes every so many ticks where reading them costs more", async () => {
		const { listed, after } = setup({ processes: [], every: 5 });
		for (let second = 0; second < 10; second++) {
			await after(1000);
		}
		expect(listed()).toBe(2);
	});
});

describe("TelemetrySensors", () => {
	it("gives a Machine the telemetry's memory, cores and splates's processes", async () => {
		const own = (pid: number, ppid: number, cpu: number) => ({
			pid,
			ppid,
			pgid: 10,
			start: 0,
			cpu,
			memory: 1000,
			background: 0,
			runnable: 0,
			performance: 0,
		});
		const { host, telemetry, after } = setup({
			processes: [
				own(10, 1, 0),
				own(11, 10, 0),
				{ ...own(99, 1, 0), pgid: 99 },
			],
		});
		host.reading = memory({ held: 16 * GB });
		await after(1000);
		host.spend(1000, 1, 0);
		await after(1000);
		const reading = await new Machine(
			new TelemetrySensors(telemetry, async () => null),
		).read();
		expect(reading.cpu).toBeCloseTo(telemetry.latest()?.smoothed ?? -1);
		expect(reading.memory).toBeCloseTo(0.25);
		expect(reading.cores).toBe(2);
		expect(reading.splates?.bytes).toBe(2000);
	});
});

const GB = 2 ** 30;

/** A host whose cores and memory the test moves by hand. */
class ScriptedHost {
	cores: CoreTimes[] = [times(0, 0), times(0, 0)];
	reading: MemoryReading = memory({});

	/** Each core spends `busy` of the next `ms` busy. */
	spend(ms: number, ...busy: number[]) {
		this.cores = this.cores.map((each, index) => {
			const share = busy[index] ?? 0;
			return times(each.user + ms * share, each.idle + ms * (1 - share));
		});
	}

	cpus() {
		return this.cores;
	}

	memory() {
		return this.reading;
	}
}

function times(user: number, idle: number): CoreTimes {
	return { user, nice: 0, sys: 0, idle, irq: 0 };
}

function memory({
	available = 32 * GB,
	held = 24 * GB,
	compressed = 1 * GB,
	swapouts = 0,
	compressions = 0,
	pressure = "normal" as MemoryReading["pressure"],
}): MemoryReading {
	return {
		total: 64 * GB,
		available,
		held,
		compressed,
		purgeable: 0,
		swap: { used: 0, total: 0 },
		counters: {
			swapins: 0,
			swapouts,
			compressions,
			decompressions: 0,
			pageouts: 0,
		},
		pressure,
	};
}

function setup({ processes = null as ProcessSample[] | null, every = 1 } = {}) {
	const host = new ScriptedHost();
	let now = 1_800_000_000_000;
	let listed = 0;
	const storage = new MemoryStorage();
	const telemetry = new HostTelemetry({
		host,
		processes:
			processes === null
				? null
				: {
						list: async () => {
							listed++;
							return processes;
						},
						row: async (pid: number) =>
							processes.find((each) => each.pid === pid) ?? null,
						usage: (row: ProcessSample) => row,
						env: async () => null,
					},
		ledger: new ProcessLedger(),
		roots: async () => [{ pid: 10, workload: SERVER }],
		timer: new FakeTimer(),
		now: () => now,
		cpu: () => 0,
		storage,
		log: new MemoryLogger(),
		every,
	});
	return {
		host,
		telemetry,
		storage,
		listed: () => listed,
		/** Moves time on by `ms` and samples. */
		async after(ms: number) {
			now += ms;
			await telemetry.tick();
		},
		get now() {
			return now;
		},
	};
}
