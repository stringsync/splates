import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeTimer } from "core/time/testing";
import { MemoryStorage } from "../storage/testing";
import {
	ATTRIBUTIONS,
	type BottleneckWindow,
	DEFAULT_SETTINGS,
	type Flag,
	GOVERNOR_TRIALS,
	type GovernorSettings,
	HealthWatch,
	type Lockout,
	numbersOf,
	type Pair,
	signedRankLess,
	TRIAL_CHECK,
	TRIAL_WINDOW,
	type TrialGovernor,
	TrialState,
	type VerdictRecord,
	verdictOf,
	type WindowNumbers,
} from "./index";

describe("the trial verdict", () => {
	it("computes the exact one-sided signed-rank p", () => {
		// Every difference negative: only one of 2^6 sign assignments is as low.
		expect(signedRankLess([-1, -2, -3, -4, -5, -6])).toBeCloseTo(1 / 64, 6);
		// All positive: as high as it gets.
		expect(signedRankLess([1, 2, 3, 4, 5, 6])).toBe(1);
		// Zeros dropped; ties share ranks.
		expect(signedRankLess([0, -2, -2, -2])).toBeCloseTo(1 / 8, 6);
		expect(signedRankLess([])).toBe(1);
		// The normal approximation past 20 stays sensible.
		const many = Array.from({ length: 30 }, (_, at) => -(at + 1));
		expect(signedRankLess(many)).toBeLessThan(0.001);
	});

	it("is too early to call under 6 pairs or 20 merges an arm, however bad", () => {
		expect(verdictOf(pairs(5, 2, 6)).call).toBe("too-early");
		expect(verdictOf(pairs(8, 1, 2)).call).toBe("too-early");
		expect(verdictOf(pairs(5, 2, 6)).reason).toContain("too early to call");
	});

	it("calls a regression on merges an hour 10% or more down at p < 0.05", () => {
		const verdict = verdictOf(pairs(8, 4, 6));
		expect(verdict).toMatchObject({
			call: "regressed",
			rule: "merges",
			pairs: 8,
			merges: { governor: 32, legacy: 48 },
		});
		expect(verdict.medianDiff).toBeCloseTo(-1 / 3, 3);
		expect(verdict.p).toBeLessThan(0.05);
	});

	it("does not call a small or noisy loss a regression", () => {
		// 5% down: under the margin.
		const small = pairs(8, 3.8, 4);
		expect(verdictOf(small).call).toBe("not-worse");
		// Mixed signs: the median is down but p is high.
		const noisy = [...pairs(4, 2, 6), ...pairs(4, 7, 4)];
		expect(verdictOf(noisy).call).toBe("not-worse");
	});

	it("calls a regression on loop lag 1.5x legacy's in 4 of the last 6 pairs", () => {
		const lagging = pairs(6, 4, 4).map((pair, at) =>
			at < 4 ? withLag(pair, 300, 100) : pair,
		);
		expect(verdictOf(lagging)).toMatchObject({
			call: "regressed",
			rule: "lag",
			lagWorse: 4,
		});
		const three = pairs(6, 4, 4).map((pair, at) =>
			at < 3 ? withLag(pair, 300, 100) : pair,
		);
		expect(verdictOf(three).call).toBe("not-worse");
	});

	it("gives no false regression on A/A pairs (both arms legacy, same noise)", () => {
		let seed = 7;
		const random = () => {
			seed = (seed * 16807) % 2147483647;
			return seed / 2147483647;
		};
		const calls = Array.from({ length: 50 }, () => {
			const aa: Pair[] = Array.from({ length: 8 }, (_, at) => {
				const base = 3 + random() * 2;
				return pair(
					Math.round(base * 2 + (random() - 0.5) * 2),
					Math.round(base * 2 + (random() - 0.5) * 2),
					at,
				);
			});
			return verdictOf(aa).call;
		});
		expect(calls).not.toContain("regressed");
	});
});

describe("the health watch", () => {
	it("alternates 30 min windows in ABBA blocks, holding the governor to observe through each legacy one", async () => {
		const { watch, governor, advance } = await watched();
		expect(watch.state().current?.arm).toBe("governor");
		const arms: string[] = [];
		for (let window = 0; window < 8; window++) {
			arms.push(watch.state().current?.arm ?? "none");
			await advance(TRIAL_WINDOW.ms);
		}
		expect(arms).toEqual([
			"governor",
			"legacy",
			"legacy",
			"governor",
			"governor",
			"legacy",
			"legacy",
			"governor",
		]);
		// Each legacy window held the governor, and let it go after.
		expect(
			governor.holdouts.filter((id) => id?.endsWith("legacy")).length,
		).toBe(4 * (TRIAL_WINDOW.ms / TRIAL_CHECK.ms));
		const pairsMade = watch.state().pairs.matched;
		expect(pairsMade).toBe(4);
		expect(watch.state().verdict?.call).toBe("too-early");
	});

	it("leaves a pair unmatched when either window was not busy or demand swung", async () => {
		const { watch, advance, script } = await watched();
		script.numbers = (_, arm) =>
			arm === "governor" ? busy(4) : { ...busy(4), demand: 10 };
		await advance(TRIAL_WINDOW.ms * 2);
		const [, second] = watch.state().windows;
		expect(second?.unmatched).toContain("demand differed");
		script.numbers = () => ({ ...busy(4), busySeconds: 100 });
		await advance(TRIAL_WINDOW.ms * 2);
		expect(watch.state().windows.at(-1)?.unmatched).toContain(
			"under half its length",
		);
		expect(watch.state().pairs.matched).toBe(0);
	});

	it("locks the flags under trial on a sustained regression, after raising it", async () => {
		const { watch, governor, advance, script, regressions } = await watched({
			flags: ["admission", "cpuPriority"],
		});
		script.numbers = (_, arm) => busy(arm === "governor" ? 4 : 6);
		await advance(TRIAL_WINDOW.ms * 12);
		expect(regressions.length).toBe(1);
		expect(regressions[0]).toMatchObject({
			call: "regressed",
			rule: "merges",
			flags: ["admission", "cpuPriority"],
			pairs: 6,
		});
		expect(governor.locks).toEqual([
			{
				flags: ["admission", "cpuPriority"],
				reason: "regressed",
				ids: regressions[0]?.windowIds ?? [],
			},
		]);
		// Locked flags are off and the governor in observe: no windows run.
		expect(watch.state()).toMatchObject({
			running: false,
			current: null,
		});
		expect(governor.holdouts.at(-1)).toBeNull();
	});

	it("tells of a verdict once, when the call first lands and when it changes", async () => {
		const { advance, script, judged } = await watched();
		await advance(TRIAL_WINDOW.ms * 10);
		expect(judged).toEqual([]);
		await advance(TRIAL_WINDOW.ms * 2);
		expect(judged.map((each) => each.call)).toEqual(["not-worse"]);
		await advance(TRIAL_WINDOW.ms * 8);
		expect(judged.map((each) => each.call)).toEqual(["not-worse"]);
		script.numbers = (_, arm) => busy(arm === "governor" ? 1 : 8);
		await advance(TRIAL_WINDOW.ms * 40);
		expect(judged.map((each) => each.call)).toEqual(["not-worse", "regressed"]);
	});

	it("thins to one legacy window in four once not worse", async () => {
		const { watch, advance } = await watched();
		await advance(TRIAL_WINDOW.ms * 12);
		expect(watch.state().verdict?.call).toBe("not-worse");
		expect(watch.state().pattern).toBe("thinned");
		const arms: string[] = [];
		for (let window = 0; window < 4; window++) {
			arms.push(watch.state().current?.arm ?? "none");
			await advance(TRIAL_WINDOW.ms);
		}
		expect(arms).toEqual(["governor", "governor", "governor", "legacy"]);
	});

	it("runs no windows while paused, outside active or with nothing on, dropping the one under way", async () => {
		const { watch, governor, advance } = await watched();
		await advance(TRIAL_WINDOW.ms);
		expect(watch.state().current?.arm).toBe("legacy");
		await watch.pause(true);
		expect(watch.state()).toMatchObject({
			running: false,
			idle: "trials are paused",
			current: null,
			dropped: 1,
		});
		expect(governor.holdouts.at(-1)).toBeNull();
		await watch.pause(false);
		expect(watch.state().current).not.toBeNull();
		governor.settings = { ...governor.settings, mode: "observe" };
		await watch.check();
		expect(watch.state().idle).toBe("the governor is in observe");
		governor.settings = {
			...governor.settings,
			mode: "active",
			flags: { ...DEFAULT_SETTINGS.flags },
		};
		await watch.check();
		expect(watch.state().idle).toBe("no capability is on");
	});

	it("starts over when the capabilities under trial change", async () => {
		const { watch, governor, advance } = await watched();
		await advance(TRIAL_WINDOW.ms * 4);
		expect(watch.state().windows.length).toBe(4);
		governor.settings = {
			...governor.settings,
			flags: { ...governor.settings.flags, cpuPriority: true },
		};
		await watch.check();
		expect(watch.state()).toMatchObject({
			flags: ["admission", "cpuPriority"],
			windows: [],
		});
		expect(watch.state().current?.arm).toBe("governor");
	});

	it("picks the window under way up again after a restart", async () => {
		const storage = new MemoryStorage();
		const first = await watched({ storage });
		await first.advance(TRIAL_WINDOW.ms + 60_000);
		const current = first.watch.state().current;
		expect(current?.arm).toBe("legacy");
		first.watch.dispose();
		const second = await watched({ storage, now: first.now });
		expect(second.watch.state().current?.id).toBe(current?.id);
		expect(second.governor.holdouts.at(-1)).toBe(current?.id ?? "");
		expect(second.watch.state().windows.length).toBe(1);
	});

	it("drops a window the server was down at the end of", async () => {
		const storage = new MemoryStorage();
		const first = await watched({ storage });
		first.watch.dispose();
		const second = await watched({
			storage,
			now: first.now + TRIAL_WINDOW.ms + 10 * 60_000,
		});
		expect(second.watch.state()).toMatchObject({ dropped: 1, windows: [] });
		expect(second.watch.state().current?.arm).toBe("governor");
	});
});

describe("numbersOf", () => {
	it("scores a span from the bottleneck windows in it and the merges that landed in it", () => {
		const start = Date.parse("2026-11-28T00:00:00Z");
		const hour = 3_600_000;
		const windows = [
			fakeWindow({
				start,
				seconds: 3600,
				busySeconds: 3000,
				p99: 100,
				wanted: 4,
			}),
			fakeWindow({
				start: start + hour,
				seconds: 3600,
				busySeconds: 1000,
				p99: 300,
				wanted: 2,
			}),
			fakeWindow({
				start: start + 2 * hour,
				seconds: 3600,
				busySeconds: 3600,
				p99: 900,
				wanted: 9,
			}),
		];
		const merges = [
			{
				at: start + 10,
				project: "p",
				task: "a",
				landed: true,
				checkMs: 1000,
				claimToMergeMs: null,
			},
			{
				at: start + hour,
				project: "p",
				task: "b",
				landed: true,
				checkMs: 3000,
				claimToMergeMs: null,
			},
			{
				at: start + hour + 5,
				project: "p",
				task: "c",
				landed: false,
				checkMs: 9000,
				claimToMergeMs: null,
			},
			{
				at: start + 2 * hour,
				project: "p",
				task: "d",
				landed: true,
				checkMs: 1,
				claimToMergeMs: null,
			},
		];
		expect(numbersOf(windows, merges, start, start + 2 * hour)).toEqual({
			merges: 2,
			hours: 2,
			lagP99Ms: 200,
			checkMedianMs: 2000,
			cpuWaitPerMerge: 0,
			seconds: 7200,
			busySeconds: 4000,
			demand: 3,
		});
	});
});

/** An hour's bottleneck window with just what `numbersOf` reads. */
function fakeWindow({
	start,
	seconds,
	busySeconds,
	p99,
	wanted,
}: {
	start: number;
	seconds: number;
	busySeconds: number;
	p99: number;
	wanted: number;
}): BottleneckWindow {
	const window = {
		start: new Date(start).toISOString(),
		end: new Date(start + seconds * 1000).toISOString(),
		seconds,
		busySeconds,
		attributed: Object.fromEntries(ATTRIBUTIONS.map((id) => [id, 0])),
		lag: { p99Ms: p99, maxMs: p99 },
		queue: { wanted: { mean: wanted, peak: wanted } },
	};
	return window as unknown as BottleneckWindow;
}

/** `count` pairs, the governor landing `governor` merges a window and legacy `legacy`. */
function pairs(count: number, governor: number, legacy: number): Pair[] {
	return Array.from({ length: count }, (_, at) => pair(governor, legacy, at));
}

function pair(governor: number, legacy: number, at: number): Pair {
	const arm = (merges: number) => ({
		merges,
		hours: 2,
		lagP99Ms: 100,
		checkMedianMs: null,
		cpuWaitPerMerge: null,
	});
	return {
		governor: arm(governor),
		legacy: arm(legacy),
		windowIds: [`g${at}`, `l${at}`],
	};
}

function withLag(pair: Pair, governor: number, legacy: number): Pair {
	return {
		...pair,
		governor: { ...pair.governor, lagP99Ms: governor },
		legacy: { ...pair.legacy, lagP99Ms: legacy },
	};
}

/** A busy window's numbers, landing `merges`. */
function busy(merges: number): WindowNumbers {
	return {
		merges,
		hours: 2,
		lagP99Ms: 50,
		checkMedianMs: null,
		cpuWaitPerMerge: null,
		seconds: 7200,
		busySeconds: 7200,
		demand: 4,
	};
}

/** A governor the trials drive, recording what they ask of it. */
class FakeGovernor implements TrialGovernor {
	settings: GovernorSettings;
	readonly holdouts: (string | null)[] = [];
	readonly locks: { flags: Flag[]; reason: string; ids: string[] }[] = [];

	constructor(flags: Flag[]) {
		this.settings = {
			...DEFAULT_SETTINGS,
			mode: "active",
			flags: {
				...DEFAULT_SETTINGS.flags,
				...Object.fromEntries(flags.map((flag) => [flag, true])),
			},
		};
	}

	get flagsOn(): Flag[] {
		return (Object.keys(this.settings.flags) as Flag[]).filter(
			(flag) => this.settings.flags[flag],
		);
	}

	async holdout(window: string | null): Promise<void> {
		this.holdouts.push(window);
	}

	async lock(flags: readonly Flag[], lock: Omit<Lockout, "at">): Promise<void> {
		this.locks.push({ flags: [...flags], reason: lock.reason, ids: lock.ids });
		const off = { ...this.settings.flags };
		for (const flag of flags) {
			off[flag] = false;
		}
		this.settings = { ...this.settings, mode: "observe", flags: off };
	}
}

async function watched({
	flags = ["admission"] as Flag[],
	storage = new MemoryStorage(),
	now = 1_800_000_000_000,
} = {}) {
	const governor = new FakeGovernor(flags);
	const regressions: VerdictRecord[] = [];
	const judged: VerdictRecord[] = [];
	const arms = new Map<number, "governor" | "legacy">();
	const script = {
		numbers: (_start: number, _arm: "governor" | "legacy"): WindowNumbers =>
			busy(4),
	};
	let clock = now;
	const timer = new FakeTimer();
	const watch = new HealthWatch({
		governor,
		numbers: async (start) =>
			script.numbers(start, arms.get(start) ?? "governor"),
		trials: storage.document(GOVERNOR_TRIALS, { schema: TrialState }),
		regressed: (verdict) => void regressions.push(verdict),
		judged: (verdict) => void judged.push(verdict),
		timer,
		now: () => clock,
		log: new MemoryLogger(),
	});
	await watch.start();
	const remember = () => {
		const current = watch.state().current;
		if (current !== null) {
			arms.set(current.start, current.arm);
		}
	};
	remember();
	return {
		watch,
		governor,
		script,
		regressions,
		judged,
		get now() {
			return clock;
		},
		/** Moves the clock on a minute at a time, checking each minute. */
		async advance(ms: number) {
			for (let step = 0; step < ms / 60_000; step++) {
				clock += 60_000;
				await watch.check();
				remember();
			}
		},
	};
}
