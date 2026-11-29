import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeTimer } from "core/time/testing";
import { MemoryStorage } from "../storage/testing";
import { DarwinHostProbe } from "./darwin-host";
import { Governor } from "./engine";
import { GovernorHeadroom, smoothedHeadroom } from "./headroom";
import { ProcessLedger } from "./ledger";
import type { CoreTimes, HostProbe, MemoryReading } from "./probe";
import {
	GOVERNOR_SETTINGS,
	GovernorSettings,
	type Mode,
	type SettingsPatch,
} from "./settings";
import {
	ewma,
	type HostSample,
	HostTelemetry,
	type SampledWorkload,
	SMOOTHING,
} from "./telemetry";
import type { WorkloadClass } from "./workload";

const GB = 2 ** 30;

describe("smoothedHeadroom", () => {
	it("subtracts only Protected and Normal performance-core use, falling back to cpu when performance is unknown", () => {
		const samples = [
			sampleAt(1000, [
				workload("server", "protected", { cpu: 1.5, performance: 1.0 }),
				workload("agent-a", "normal", { cpu: 4.0, performance: 3.0 }),
				workload("agent-b", "normal", { cpu: 2.0, performance: null }),
				workload("rig", "background", { cpu: 4.0, performance: 0.5 }),
				workload("other", null, { cpu: 3.0, performance: null }),
			]),
		];

		// 12 - (1.0 + 3.0 + 2.0) = 6.0; background and other are ignored.
		expect(smoothedHeadroom(samples, 12)).toBeCloseTo(6);
	});

	it("smooths headroom across samples with the 10s EWMA time constant and clamps at zero", () => {
		const samples = [
			sampleAt(1000, [workload("agent", "normal", { cpu: 2, performance: 2 })]),
			sampleAt(11_000, [
				workload("agent", "normal", { cpu: 14, performance: 14 }),
			]),
		];

		const expected = ewma(10, 0, 10_000, SMOOTHING.ms);
		expect(smoothedHeadroom(samples, 12)).toBeCloseTo(expected);
	});

	it("returns null when no sample carries workload readings or cores is not positive", () => {
		expect(smoothedHeadroom([sampleAt(1000, null)], 12)).toBeNull();
		expect(smoothedHeadroom([], 12)).toBeNull();
		expect(smoothedHeadroom([sampleAt(1000, [])], 0)).toBeNull();
	});
});

describe("GovernorHeadroom", () => {
	it.each([
		{ mode: "off" as Mode, flags: { admission: true } },
		{ mode: "observe" as Mode, flags: { admission: true } },
		{ mode: "simulate" as Mode, flags: { admission: true } },
		{ mode: "active" as Mode, flags: { admission: false } },
	])("returns null when mode is $mode with flags $flags", async (patch) => {
		const { headroom } = await createGovernor(
			[sampleAt(1000, [workload("agent", "normal", { cpu: 2 })])],
			patch,
		);

		expect(headroom.headroom()).toBeNull();
	});

	it("returns performance cores and smoothed headroom while active with admission on", async () => {
		const { headroom } = await createGovernor(
			[
				sampleAt(1000, [
					workload("server", "protected", { cpu: 1, performance: 1 }),
					workload("agent", "normal", { cpu: 3, performance: 3 }),
				]),
			],
			{ mode: "active", flags: { admission: true } },
			12,
		);

		expect(headroom.headroom()).toEqual({ cores: 12, headroom: 8 });
	});

	it("falls back to null immediately when the breaker trips or a holdout runs", async () => {
		const { governor, headroom } = await createGovernor(
			[sampleAt(1000, [workload("agent", "normal", { cpu: 2 })])],
			{ mode: "active", flags: { admission: true } },
			12,
		);
		expect(headroom.headroom()).toEqual({ cores: 12, headroom: 10 });

		governor.holdout("legacy-window");
		expect(headroom.headroom()).toBeNull();
		governor.holdout(null);
		expect(headroom.headroom()).toEqual({ cores: 12, headroom: 10 });

		await governor.trip("exception", "boom");
		expect(headroom.headroom()).toBeNull();
	});

	it("falls back to null immediately when admission is locked", async () => {
		const { governor, headroom } = await createGovernor(
			[sampleAt(1000, [workload("agent", "normal", { cpu: 2 })])],
			{ mode: "active", flags: { admission: true } },
			12,
		);
		expect(headroom.headroom()).toEqual({ cores: 12, headroom: 10 });

		await governor.lock(["admission"], {
			reason: "regressed",
			detail: "lost trials",
			ids: ["w1"],
		});
		expect(headroom.headroom()).toBeNull();
	});
});

describe("HostTelemetry.performanceCores", () => {
	const core: CoreTimes = { user: 10, nice: 0, sys: 5, idle: 85, irq: 0 };
	const memory: MemoryReading = {
		total: 64 * GB,
		available: 40 * GB,
		held: 24 * GB,
		compressed: 0,
		purgeable: 0,
		swap: null,
		counters: null,
		pressure: "normal",
	};

	it("prefers the host probe's performance core count and falls back to all sampled cores", async () => {
		const withPerf: HostProbe = {
			cpus: () => Array.from({ length: 16 }, () => core),
			memory: () => memory,
			performanceCores: () => 12,
		};
		const telemetry = new HostTelemetry({
			host: withPerf,
			processes: null,
			ledger: new ProcessLedger(),
			roots: async () => [],
			timer: new FakeTimer(),
			now: () => 1000,
			storage: null,
			log: new MemoryLogger(),
		});
		expect(telemetry.performanceCores()).toBe(12);

		const withoutPerf: HostProbe = {
			cpus: () => Array.from({ length: 8 }, () => core),
			memory: () => memory,
		};
		const fallback = new HostTelemetry({
			host: withoutPerf,
			processes: null,
			ledger: new ProcessLedger(),
			roots: async () => [],
			timer: new FakeTimer(),
			now: () => 1000,
			storage: null,
			log: new MemoryLogger(),
		});
		expect(fallback.performanceCores()).toBeNull();
		await fallback.tick();
		expect(fallback.performanceCores()).toBe(8);
	});

	it.if(process.platform === "darwin")(
		"reads DarwinHostProbe.performanceCores matching sysctl on macOS",
		() => {
			const raw = Bun.spawnSync(["sysctl", "-n", "hw.perflevel0.logicalcpu"])
				.stdout.toString()
				.trim();
			const parsed = Number(raw);
			const expected = Number.isInteger(parsed) && parsed > 0 ? parsed : null;

			expect(new DarwinHostProbe().performanceCores()).toBe(expected);
		},
	);
});

function sampleAt(
	at: number,
	workloads: SampledWorkload[] | null,
	coreCount = 16,
): HostSample {
	return {
		at,
		cpu: 0,
		cores: Array.from({ length: coreCount }, () => 0),
		smoothed: 0,
		memory: {
			total: 64 * GB,
			available: 40 * GB,
			held: 24 * GB,
			compressed: 0,
			purgeable: 0,
			swap: { used: 0, total: 0 },
			counters: null,
			pressure: "normal",
		},
		rates: null,
		workloads,
		cost: 0,
	};
}

function workload(
	id: string,
	cls: WorkloadClass | null,
	{ cpu, performance = null }: { cpu: number; performance?: number | null },
): SampledWorkload {
	return {
		id,
		kind: cls === null ? "other" : "conversation",
		class: cls,
		label: id,
		task: null,
		cpu,
		memory: 0,
		background: null,
		runnable: null,
		performance,
		processes: 1,
	};
}

function fakeTelemetry(
	samples: HostSample[],
	performanceCores: number | null = 12,
) {
	return {
		latest: () => samples.at(-1) ?? null,
		samples: () => samples,
		workloads: () => [],
		trends: () => null,
		performanceCores: () => performanceCores,
	};
}

async function createGovernor(
	samples: HostSample[],
	patch: SettingsPatch,
	performanceCores: number | null = 12,
) {
	const storage = new MemoryStorage();
	const telemetry = fakeTelemetry(samples, performanceCores);
	const governor = new Governor({
		telemetry,
		priority: null,
		settings: storage.document(GOVERNOR_SETTINGS, { schema: GovernorSettings }),
		decisions: null,
		events: null,
		timer: new FakeTimer(),
		now: () => 1_700_000_000_000,
		log: new MemoryLogger(),
	});
	await governor.start();
	await governor.update(patch);
	const headroom = new GovernorHeadroom(governor, telemetry);
	return { governor, headroom };
}
