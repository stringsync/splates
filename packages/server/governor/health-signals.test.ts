import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { MemoryLogger } from "core/log";
import { STANDARD_SIGNAL_FUNCTIONS } from "../signals";
import { MemoryStorage } from "../storage/testing";
import {
	type BreakerEvent,
	GOVERNOR_SIGNALS,
	HealthSignals,
	SIGNAL_COOLDOWN,
	SignalsKept,
	TRIAGE_SUBSCRIPTION,
	type VerdictRecord,
} from "./index";

describe("HealthSignals", () => {
	it("raises a trip with its evidence, once per signal and capability set in 6 h, counting the rest", async () => {
		const { signals, raised, clock } = signalled();
		await signals.tripped(trip(["admission"]), 1);
		await signals.tripped(trip(["admission"]), 1);
		await signals.tripped(trip(["admission"]), 1);
		// Another capability set is its own key.
		await signals.tripped(trip(["cpuPriority"]), 1);
		const tripped = raised.filter(({ name }) => name === "governor.tripped");
		expect(tripped.map(({ name }) => name)).toEqual([
			"governor.tripped",
			"governor.tripped",
		]);
		expect(tripped[0]?.payload).toMatchObject({
			trigger: "watchdog",
			mode: "active",
			flags: ["admission"],
			restored: 2,
			verifyFailures: 0,
			suppressed: 0,
			tripsIn24h: 1,
		});
		clock.now += SIGNAL_COOLDOWN.ms;
		await signals.tripped(trip(["admission"]), 1);
		expect(
			raised.filter(({ name }) => name === "governor.tripped").at(-1)?.payload,
		).toMatchObject({ suppressed: 2 });
	});

	it("raises starvation beside the trip that it caused", async () => {
		const { signals, raised } = signalled();
		await signals.tripped(
			{
				...trip(["admission"]),
				trigger: "starvation",
				starved: {
					workload: "conversation:a",
					class: "normal",
					heldMs: 21 * 60_000,
					backgroundMs: null,
					cpuSmoothed: 0.4,
					memoryState: "normal",
				},
			},
			1,
		);
		expect(raised.map(({ name }) => name)).toEqual([
			"governor.tripped",
			"governor.starved",
			"governor.triage",
		]);
		expect(raised[1]?.payload).toMatchObject({
			workload: "conversation:a",
			heldMs: 21 * 60_000,
		});
	});

	it("raises each verdict with its call, with no cooldown and no triage", async () => {
		const { signals, raised } = signalled();
		await signals.judged({ ...verdict(["admission"]), call: "not-worse" });
		await signals.judged(verdict(["admission"]));
		expect(names(raised)).toEqual(["governor.verdict", "governor.verdict"]);
		expect(raised.map(({ payload }) => payload.call)).toEqual([
			"not-worse",
			"regressed",
		]);
	});

	it("wakes triage on the first active trip and inside the trip cooldown, at most twice a day", async () => {
		const { signals, raised, clock } = signalled();
		await signals.tripped({ ...trip(["admission"]), mode: "observe" }, 1);
		await signals.tripped({ ...trip(["admission"]), mode: "simulate" }, 2);
		await signals.tripped({ ...trip(["admission"]), mode: "off" }, 3);
		expect(names(raised)).not.toContain("governor.triage");
		// First active trip wakes triage even when governor.tripped is inside cooldown.
		await signals.tripped(trip(["admission"]), 1);
		expect(
			raised.filter(({ name }) => name === "governor.triage"),
		).toHaveLength(1);
		// Second active trip 24 minutes later (still inside the 6 h trip cooldown) wakes triage again.
		clock.now += 24 * 60_000;
		await signals.tripped(trip(["admission"]), 2);
		await signals.regressed(verdict(["cpuPriority"]));
		await signals.locked("cpuPriority", {
			at: clock.now,
			reason: "regressed",
			detail: "merges an hour -30%",
			ids: ["g1", "l1"],
		});
		const triage = raised.filter(({ name }) => name === "governor.triage");
		expect(triage.map(({ payload }) => payload.cause)).toEqual([
			"governor.tripped",
			"governor.tripped",
		]);
		expect(triage.map(({ payload }) => payload.tripsIn24h)).toEqual([1, 2]);
		expect(names(raised)).toContain("governor.regressed");
		expect(names(raised)).toContain("governor.locked");
		expect(
			raised.find(({ name }) => name === "governor.locked")?.payload,
		).toMatchObject({
			flag: "cpuPriority",
			reason: "regressed",
			until: null,
			windowIds: ["g1", "l1"],
		});
		clock.now += 24 * 3_600_000;
		await signals.locked("admission", {
			at: clock.now,
			reason: "trips",
			detail: "3 trips",
			ids: ["t1"],
		});
		expect(raised.at(-1)).toMatchObject({
			name: "governor.triage",
			payload: { cause: "governor.locked", tripIds: ["t1"] },
		});
	});

	it("raises an inconclusive benchmark with its rule, once in 6 h, never waking triage", async () => {
		const { signals, raised } = signalled();
		const inconclusive = {
			lease: "a",
			rule: "other-cpu",
			at: 5,
			sample: null,
		};
		await signals.benchmarkInconclusive(inconclusive);
		await signals.benchmarkInconclusive({ ...inconclusive, lease: "b" });
		expect(raised).toEqual([
			{
				name: "governor.benchmark-inconclusive",
				payload: { ...inconclusive, suppressed: 0 },
			},
		]);
		expect(
			STANDARD_SIGNAL_FUNCTIONS["governor.benchmark-inconclusive"],
		).toBeDefined();
	});

	it("remembers what it raised across a restart", async () => {
		const storage = new MemoryStorage();
		const first = signalled(storage);
		await first.signals.regressed(verdict(["admission"]));
		const second = signalled(storage);
		await second.signals.regressed(verdict(["admission"]));
		expect(second.raised).toEqual([]);
	});
});

describe("the triage subscription", () => {
	it("calls a skill the repository carries, on a standard signal", async () => {
		const splatesRoot = join(import.meta.dir, "../../..");
		const root = join(splatesRoot, "..");
		expect(STANDARD_SIGNAL_FUNCTIONS[TRIAGE_SUBSCRIPTION.signal]).toBeDefined();
		expect(TRIAGE_SUBSCRIPTION.prompt).toContain("governor-triage skill");
		// Only mono carries the governor-triage skill; the public mirror does not.
		if (
			!(await Bun.file(
				join(splatesRoot, "skills/governor-triage/SKILL.md"),
			).exists())
		) {
			return;
		}
		const texts = await Promise.all(
			TRIAGE_SUBSCRIPTION.skills.map((skill) =>
				Bun.file(join(root, skill)).text(),
			),
		);
		// Both links reach the same skill.
		expect(new Set(texts).size).toBe(1);
		const text = texts[0] ?? "";
		expect(text).toContain("name: governor-triage");
		// It acts without asking: queues its task, or unlocks an inconclusive
		// lock itself, but changes no code and never starts or merges.
		expect(text).toContain("splates queue add <n>");
		expect(text).toContain('-H "origin: $SPLATES_DEV"');
		expect(text).toContain('"unlock":["<flag>"]');
		expect(text).toContain("Never start or merge a task");
		expect(text).not.toContain("Why not auto-queued");
		expect(text).toContain("governor.regressed");
		expect(text).toContain("governor.locked");
		expect(text).toContain("governor.tripped");
	});
});

function names(raised: { name: string }[]): string[] {
	return raised.map(({ name }) => name);
}

function signalled(storage = new MemoryStorage()) {
	const raised: { name: string; payload: Record<string, unknown> }[] = [];
	const clock = { now: 1_800_000_000_000 };
	const signals = new HealthSignals({
		raise: async (name, payload) => {
			raised.push({ name, payload: payload as Record<string, unknown> });
		},
		kept: storage.document(GOVERNOR_SIGNALS, { schema: SignalsKept }),
		now: () => clock.now,
		log: new MemoryLogger(),
	});
	return { signals, raised, clock };
}

function trip(flags: BreakerEvent["flags"]): BreakerEvent {
	return {
		at: 1_800_000_000_000,
		trigger: "watchdog",
		reason: "loop-lag: p99 300 ms",
		mode: "active",
		flags,
		restored: 2,
		verifyFailures: 0,
		released: 0,
		decisionsTail: [],
	};
}

function verdict(flags: VerdictRecord["flags"]): VerdictRecord {
	return {
		at: 1_800_000_000_000,
		flags,
		call: "regressed",
		rule: "merges",
		pairs: 6,
		merges: { governor: 24, legacy: 36 },
		medianDiff: -0.33,
		p: 0.016,
		lagWorse: 0,
		lagP99: { governor: 50, legacy: 50 },
		reason: "merges an hour -33% under the governor over 6 pairs",
		windowIds: ["g1", "l1"],
	};
}
