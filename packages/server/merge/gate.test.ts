import { beforeEach, describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { MemoryLock } from "core/system";
import { FakeFs } from "core/system/testing";
import { SystemClock } from "core/time";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import type { Config } from "../config";
import type { Git, GitResult } from "../git";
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
import { BusyRmFs } from "./busy-rm-fs-testing";
import { GateTrail } from "./cores";
import { MergeGate, QUEUED_AFTER_MS } from "./gate";
import { RenewedLock } from "./lock-testing";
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

async function createSizedGate(
	samples: HostSample[],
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
		{ preMerge: "bun test", postRewrite: null, ...config } as Config,
		new MergeTiming(facts, new SystemClock()),
		premerge,
		trail,
		{
			timeoutMs: timeoutMs ?? undefined,
			headroom: new GovernorHeadroom(governor, telemetry),
		},
	);
	return { gate, governor, shell, facts };
}

describe("MergeGate deadline", () => {
	it("takes its base from the config's preMergeTimeoutMs, renewing the premerge lock past it", async () => {
		const premerge = new RenewedLock();
		const { gate, governor, shell } = await createSizedGate(
			[headroomSample(1, 8)],
			2,
			{
				config: { preMergeTimeoutMs: 6 * 60 * 1000 },
				timeoutMs: null,
				premerge,
			},
		);
		await governor.update({ mode: "active", flags: { admission: false } });

		await gate.run("/repo", "task-a");

		// 14 workers fit 16 cores at load 2, so the base is not stretched.
		expect(shell.calls[0]?.env[GATE_DEADLINE]).toBe("360000");
		// Held for the deadline and a little past it, not the 3-minute default hold.
		expect(premerge.renewals).toContain(390_000);
	});
});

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

describe("MergeGate.checkout", () => {
	const ok: GitResult = { code: 0, stdout: "", stderr: "" };

	function createCheckoutGate(
		git: Pick<Git, "run" | "removeWorktree" | "pruneWorktrees">,
		fs: FakeFs,
	) {
		return new MergeGate(
			git as unknown as Git,
			undefined as never,
			fs,
			{ worktreeRoot: "/worktrees" } as Config,
			new MergeTiming({}, new SystemClock()),
			new MemoryLock(),
			undefined as never,
			{ checkoutRemoveDelayMs: 0 },
		);
	}

	it("retries checkout disposal on Permission denied until git worktree remove succeeds", async () => {
		const fs = new FakeFs();
		const expectedPath = "/worktrees/.gates/task-a-splates-batch";
		let disposeCalls = 0;
		let pruneCalls = 0;
		const git = {
			async run(_cwd: string, ...args: string[]): Promise<GitResult> {
				if (args[0] === "worktree" && args[1] === "add") {
					await fs.mkdir(expectedPath);
				}
				return ok;
			},
			async removeWorktree(path: string): Promise<GitResult> {
				if (!(await fs.exists(path))) {
					return {
						code: 128,
						stdout: "",
						stderr: `fatal: '${path}' is not a working tree`,
					};
				}
				disposeCalls++;
				if (disposeCalls < 3) {
					return {
						code: 128,
						stdout: "",
						stderr: `error: failed to delete '${path}': Permission denied`,
					};
				}
				await fs.rm(path, { recursive: true, force: true });
				return ok;
			},
			async pruneWorktrees(): Promise<GitResult> {
				pruneCalls++;
				return ok;
			},
		};

		const gate = createCheckoutGate(git, fs);
		const checkout = await gate.checkout(
			"/worktrees/task-a",
			"abc123",
			"splates-batch",
		);
		await checkout[Symbol.asyncDispose]();

		expect(disposeCalls).toBe(3);
		expect(pruneCalls).toBe(0);
		expect(await fs.exists(expectedPath)).toBe(false);
	});

	it("falls back to fs.rm and git worktree prune when Permission denied leaves an unregistered directory", async () => {
		const fs = new BusyRmFs(2);
		const expectedPath = "/worktrees/.gates/task-a-splates-batch";
		let removeCalls = 0;
		let pruneCalls = 0;
		let registered = false;
		const git = {
			async run(_cwd: string, ...args: string[]): Promise<GitResult> {
				if (args[0] === "worktree" && args[1] === "add") {
					registered = true;
					await fs.mkdir(expectedPath);
					await fs.write(`${expectedPath}/leftover.txt`, "mount");
				}
				return ok;
			},
			async removeWorktree(path: string): Promise<GitResult> {
				if (!registered) {
					return {
						code: 128,
						stdout: "",
						stderr: `fatal: '${path}' is not a working tree`,
					};
				}
				removeCalls++;
				// First call hits Permission denied and drops git's worktree registration,
				// leaving the directory behind on disk.
				registered = false;
				return {
					code: 128,
					stdout: "",
					stderr: `error: failed to delete '${path}': Permission denied`,
				};
			},
			async pruneWorktrees(): Promise<GitResult> {
				pruneCalls++;
				return ok;
			},
		};

		const gate = createCheckoutGate(git, fs);
		const checkout = await gate.checkout(
			"/worktrees/task-a",
			"abc123",
			"splates-batch",
		);
		await checkout[Symbol.asyncDispose]();

		expect(removeCalls).toBe(1);
		expect(fs.rmCalls).toBe(3);
		expect(pruneCalls).toBe(1);
		expect(await fs.exists(expectedPath)).toBe(false);
	});

	it("clears a stale unregistered directory before git worktree add", async () => {
		const fs = new FakeFs();
		const expectedPath = "/worktrees/.gates/task-a-splates-batch";
		await fs.mkdir(expectedPath);
		await fs.write(`${expectedPath}/stale.txt`, "from timed-out batch");
		let pruneCalls = 0;
		let addSawExistingDir = false;
		const git = {
			async run(_cwd: string, ...args: string[]): Promise<GitResult> {
				if (args[0] === "worktree" && args[1] === "add") {
					addSawExistingDir = await fs.exists(expectedPath);
					if (addSawExistingDir) {
						return {
							code: 128,
							stdout: "",
							stderr: `fatal: '${expectedPath}' already exists`,
						};
					}
					await fs.mkdir(expectedPath);
				}
				return ok;
			},
			async removeWorktree(path: string): Promise<GitResult> {
				return {
					code: 128,
					stdout: "",
					stderr: `fatal: '${path}' is not a working tree`,
				};
			},
			async pruneWorktrees(): Promise<GitResult> {
				pruneCalls++;
				return ok;
			},
		};

		const gate = createCheckoutGate(git, fs);
		const checkout = await gate.checkout(
			"/worktrees/task-a",
			"abc123",
			"splates-batch",
		);

		expect(addSawExistingDir).toBe(false);
		expect(pruneCalls).toBe(1);
		expect(checkout.path).toBe(expectedPath);
		expect(await fs.exists(`${expectedPath}/stale.txt`)).toBe(false);
	});

	it("still throws immediately on non-transient git worktree remove errors", async () => {
		const fs = new FakeFs();
		const expectedPath = "/worktrees/.gates/task-a-splates-batch";
		let disposeCalls = 0;
		const git = {
			async run(_cwd: string, ...args: string[]): Promise<GitResult> {
				if (args[0] === "worktree" && args[1] === "add") {
					await fs.mkdir(expectedPath);
				}
				return ok;
			},
			async removeWorktree(path: string): Promise<GitResult> {
				if (!(await fs.exists(path))) {
					return {
						code: 128,
						stdout: "",
						stderr: `fatal: '${path}' is not a working tree`,
					};
				}
				disposeCalls++;
				return {
					code: 128,
					stdout: "",
					stderr: "fatal: repository is corrupt",
				};
			},
			async pruneWorktrees(): Promise<GitResult> {
				return ok;
			},
		};

		const gate = createCheckoutGate(git, fs);
		const checkout = await gate.checkout(
			"/worktrees/task-a",
			"abc123",
			"splates-batch",
		);

		const disposing = Promise.resolve(checkout[Symbol.asyncDispose]());
		expect(disposing).rejects.toThrow("fatal: repository is corrupt");
		await disposing.catch(() => {});
		expect(disposeCalls).toBe(1);
	});
});
