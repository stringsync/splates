import { beforeEach, describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { MemoryLock } from "core/system";
import { FakeFs } from "core/system/testing";
import { SystemClock } from "core/time";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import type { Config } from "../config";
import type { Git } from "../git";
import {
	GOVERNOR_SETTINGS,
	Governor,
	GovernorHeadroom,
	GovernorSettings,
	type HostSample,
} from "../governor";
import type { Facts } from "../records";
import { GATE_DEADLINE } from "../server/shared";
import { MemoryStorage } from "../storage/testing";
import type { Shell } from "../terminal";
import { GateTrail } from "./cores";
import { MergeGate, QUEUED_AFTER_MS } from "./gate";
import { MergeTiming } from "./timing";

/** A lock whose waiter is told the places the test feeds it, once the lock is free. */
class LineLock extends MemoryLock {
	tell: ((place: number) => void | Promise<void>) | undefined;

	override async acquire(
		onPlace?: (place: number) => void | Promise<void>,
	): Promise<void> {
		this.tell = onPlace;
		await onPlace?.(3);
		await super.acquire();
	}
}

describe("MergeGate.reserve", () => {
	let lock: LineLock;
	let gate: MergeGate;

	beforeEach(async () => {
		lock = new LineLock();
		await lock.acquire();
		// Reserving reads only the config's commands, the timing and the lock.
		gate = new MergeGate(
			undefined as never,
			undefined as never,
			undefined as never,
			{ preMerge: "true", postRewrite: null } as Config,
			new MergeTiming({}, new SystemClock()),
			lock,
			undefined as never,
		);
	});

	it("tells the merge its place once queued, then each change of it, in order", async () => {
		const told: number[] = [];

		const reserving = gate.reserve(async (place) => {
			told.push(place);
		});
		await Bun.sleep(QUEUED_AFTER_MS + 200);
		await lock.tell?.(2);
		await lock.tell?.(1);
		await lock.release();
		await using _held = await reserving;

		expect(told).toEqual([3, 2, 1]);
	});
});

function recordingShell() {
	const calls: { env: Record<string, string | undefined> }[] = [];
	return {
		calls,
		async run(
			_command: string,
			_cwd: string,
			opts?: Parameters<Shell["run"]>[2],
		): Promise<{ exitCode: number; stdout: string; stderr: string }> {
			calls.push({ env: opts?.env ?? {} });
			return { exitCode: 0, stdout: "", stderr: "" };
		},
	};
}

const GB = 2 ** 30;

function headroomSample(
	protectedCores: number,
	normalCores: number,
): HostSample {
	return {
		at: 1000,
		cpu: (protectedCores + normalCores) / 16,
		cores: Array.from({ length: 16 }, () => 0),
		smoothed: (protectedCores + normalCores) / 16,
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
		workloads: [
			{
				id: "server",
				kind: "server",
				class: "protected",
				label: "server",
				task: null,
				cpu: protectedCores,
				memory: 0,
				background: null,
				runnable: null,
				performance: protectedCores,
				processes: 1,
			},
			{
				id: "agent",
				kind: "conversation",
				class: "normal",
				label: "agent",
				task: "t",
				cpu: normalCores,
				memory: 0,
				background: null,
				runnable: null,
				performance: normalCores,
				processes: 1,
			},
		],
		cost: 0,
	};
}

async function createSizedGate(samples: HostSample[], load = 2) {
	const fs = new FakeFs();
	const wall = new FakeWallClock();
	const shell = recordingShell();
	const facts: Partial<Facts["merge"]> = {};
	const storage = new MemoryStorage();
	const telemetry = {
		latest: () => samples.at(-1) ?? null,
		samples: () => samples,
		workloads: () => [],
		trends: () => null,
		performanceCores: () => 12,
	};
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
	const trail = new GateTrail(
		fs,
		"/home/gate.last",
		{ cores: () => 16, loadavg: () => [load] },
		wall,
	);
	const git = { out: async () => "/repo/.git\n" } as unknown as Git;
	const gate = new MergeGate(
		git,
		shell as unknown as Shell,
		fs,
		{ preMerge: "bun test", postRewrite: null } as Config,
		new MergeTiming(facts, new SystemClock()),
		new MemoryLock(),
		trail,
		{ timeoutMs: 120_000, headroom: new GovernorHeadroom(governor, telemetry) },
	);
	return { gate, governor, shell, facts };
}

describe("MergeGate governor headroom sizing", () => {
	it("keeps loadavg sizing while admission is off", async () => {
		const { gate, governor, shell } = await createSizedGate([
			headroomSample(1, 8),
		]);
		await governor.update({ mode: "active", flags: { admission: false } });

		await gate.run("/repo", "task-a");

		// Legacy GateTrail: 16 cores - load 2 = 14 workers.
		expect(shell.calls[0]?.env.SPLATES_CORES).toBe("14");
		expect(shell.calls[0]?.env[GATE_DEADLINE]).toBe("120000");
	});

	it("sizes workers and deadline from governor performance-core headroom while admission is on", async () => {
		// 12 P-cores - (1 protected + 8 normal) = 3 free -> 6 workers, stretch (9 + 6) / 12 = 1.25.
		const { gate, governor, shell } = await createSizedGate([
			headroomSample(1, 8),
		]);
		await governor.update({ mode: "active", flags: { admission: true } });

		await gate.run("/repo", "task-a");

		expect(shell.calls[0]?.env.SPLATES_CORES).toBe("6");
		expect(shell.calls[0]?.env[GATE_DEADLINE]).toBe("150000");
	});

	it("falls back to loadavg sizing immediately when the governor breaker trips", async () => {
		const { gate, governor, shell } = await createSizedGate(
			[headroomSample(1, 4)],
			2,
		);
		await governor.update({ mode: "active", flags: { admission: true } });

		// 12 P-cores - (1 + 4) = 7 free -> 7 workers.
		await gate.run("/repo", "task-a");
		expect(shell.calls[0]?.env.SPLATES_CORES).toBe("7");

		await governor.trip("exception", "probe failed");

		// Immediately falls back to GateTrail: 16 cores - load 2 = 14 workers.
		await gate.run("/repo", "task-b");
		expect(shell.calls[1]?.env.SPLATES_CORES).toBe("14");
	});
});
