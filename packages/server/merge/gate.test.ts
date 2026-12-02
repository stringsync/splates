import { beforeEach, describe, expect, it } from "bun:test";
import { MemoryLock } from "core/system";
import { FakeFs } from "core/system/testing";
import { SystemClock } from "core/time";
import { FakeWallClock } from "core/time/testing";
import type { Config } from "../config";
import type { Git } from "../git";
import type { Facts } from "../records";
import { GATE_DEADLINE } from "../server/shared";
import type { Shell } from "../terminal";
import { GateTrail } from "./gate-trail";
import { MergeGate } from "./merge-gate";
import { MergeTiming } from "./merge-timing";
import { QUEUED_AFTER_MS, RenewedLock } from "./testing";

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

async function createSizedGate(
	load = 2,
	{
		config = {},
		timeoutMs = 120_000,
		premerge = new MemoryLock(),
	}: {
		config?: Partial<Config>;
		/** Null leaves the base to the config. */
		timeoutMs?: number | null;
		premerge?: MemoryLock;
	} = {},
) {
	const fs = new FakeFs();
	const wall = new FakeWallClock();
	const shell = recordingShell();
	const facts: Partial<Facts["merge"]> = {};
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
		{ preMerge: "bun test", postRewrite: null, ...config } as Config,
		new MergeTiming(facts, new SystemClock()),
		premerge,
		trail,
		{
			timeoutMs: timeoutMs ?? undefined,
		},
	);
	return { gate, shell, facts };
}

describe("MergeGate deadline", () => {
	it("takes its base from the config's preMergeTimeoutMs, renewing the premerge lock past it", async () => {
		const premerge = new RenewedLock();
		const { gate, shell } = await createSizedGate(2, {
			config: { preMergeTimeoutMs: 6 * 60 * 1000 },
			timeoutMs: null,
			premerge,
		});

		await gate.run("/repo", "task-a");

		// 14 workers fit 16 cores at load 2, so the base is not stretched.
		expect(shell.calls[0]?.env[GATE_DEADLINE]).toBe("360000");
		// Held for the deadline and a little past it, not the 3-minute default hold.
		expect(premerge.renewals).toContain(390_000);
	});
});

describe("MergeGate premerge hold", () => {
	it("renews its own holding of the lock, never a later holder's", async () => {
		let release = 0;
		const renewed: (number | undefined)[] = [];
		const holds = [
			{
				renew: (holdMs?: number) => void renewed.push(holdMs),
				release: async () => void release++,
			},
		];
		const premerge = Object.assign(new RenewedLock(), {
			hold: async () => holds[0] as NonNullable<(typeof holds)[0]>,
		});
		const { gate } = await createSizedGate(2, { premerge });

		await using _held = await gate.reserve();
		gate.renew();
		await gate.run("/repo", "task-a");

		expect(renewed).toEqual([210_000, undefined]);
		expect(premerge.renewals).toEqual([]);
	});

	it("gives the baseline's setup a hold of its own before it runs", async () => {
		const premerge = new RenewedLock();
		const { gate } = await createSizedGate(2, {
			config: { postRewrite: "bun install" },
			premerge,
		});

		await gate.run("/repo", "task-a", { files: ["a.test.ts"], at: "abc" });

		expect(premerge.renewals.slice(0, 2)).toEqual([undefined, 210_000]);
	});
});

describe("MergeGate sizing", () => {
	it("sizes workers from the load average", async () => {
		const { gate, shell } = await createSizedGate();

		await gate.run("/repo", "task-a");

		// GateTrail: 16 cores - load 2 = 14 workers.
		expect(shell.calls[0]?.env.SPLATES_CORES).toBe("14");
		expect(shell.calls[0]?.env[GATE_DEADLINE]).toBe("120000");
	});
});
