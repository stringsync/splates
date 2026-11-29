import { describe, expect, it } from "bun:test";
import {
	compare,
	judge,
	type LeaseSample,
	leaseSampleOf,
	type RunRecord,
	type RunVerdict,
} from "./contamination";
import { onBattery, thermalWarning } from "./environment";
import type { HostSample } from "./telemetry";

describe("judge", () => {
	it("calls a run on a quiet machine clean", () => {
		const verdict = judge(seconds(60));
		expect(verdict.verdict).toBe("clean");
		expect(verdict.reasons).toEqual([]);
		expect(verdict.summary.performance).toBe(0.98);
	});

	it("marks a run with injected host load inconclusive, naming the rule and time", () => {
		// Six seconds of 15% other load out of 60: 10% of samples, over the 5% allowed.
		const verdict = judge(
			seconds(60, (at) => (at >= 30_000 && at < 36_000 ? { other: 0.15 } : {})),
		);
		expect(verdict.verdict).toBe("inconclusive");
		expect(verdict.reasons).toMatchObject([{ rule: "other-cpu", at: 30_000 }]);
	});

	it("allows a brief blip under the share but not one sample over 25%", () => {
		expect(
			judge(seconds(60, (at) => (at === 10_000 ? { other: 0.2 } : {}))).verdict,
		).toBe("clean");
		const peak = judge(
			seconds(60, (at) => (at === 10_000 ? { other: 0.3 } : {})),
		);
		expect(peak.reasons.map((each) => each.rule)).toEqual(["other-cpu-peak"]);
	});

	it.each([
		["performance-cores", { performance: 0.5 }],
		["memory-pressure", { pressure: "warn" as const }],
		["swap", { swapouts: 12 }],
		["thermal", { thermal: true }],
		["battery", { battery: true }],
	])("breaks %s", (rule, overrides) => {
		const verdict = judge(seconds(30, () => overrides));
		expect(verdict.verdict).toBe("inconclusive");
		expect(verdict.reasons.map((each): string => each.rule)).toEqual([rule]);
	});

	it("does not judge performance cores for a benchmark that barely used CPU", () => {
		expect(
			judge(seconds(30, () => ({ cpu: 0.01, performance: 0 }))).verdict,
		).toBe("clean");
	});

	it("is inconclusive with no telemetry, and carries the lease's own reasons", () => {
		expect(judge([]).reasons.map((each) => each.rule)).toEqual([
			"no-telemetry",
		]);
		const tripped = judge(seconds(30), [
			{ rule: "breaker", at: 5000, detail: "tripped", sample: null },
		]);
		expect(tripped.verdict).toBe("inconclusive");
		expect(tripped.reasons.map((each) => each.rule)).toEqual(["breaker"]);
	});
});

describe("leaseSampleOf", () => {
	it("takes the benchmark's own CPU out of the host's", () => {
		const sample: HostSample = {
			at: 1,
			cpu: 0.3,
			cores: Array(10).fill(0.3),
			smoothed: 0.3,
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
			rates: { swapins: 0, swapouts: 2, pageouts: 0, compressions: 0 },
			workloads: [
				{
					id: "benchmark:a",
					kind: "benchmark",
					class: "exclusive",
					label: "bench",
					task: null,
					cpu: 2,
					memory: 0,
					background: 0,
					runnable: null,
					performance: 1.9,
					processes: 1,
				},
			],
			cost: 0,
		};
		expect(
			leaseSampleOf(sample, "benchmark:a", { thermal: false, battery: null }),
		).toEqual({
			at: 1,
			other: expect.closeTo(0.1, 5) as unknown as number,
			cpu: 2,
			performance: 1.9,
			pressure: "normal",
			swapouts: 2,
			thermal: false,
			battery: null,
		});
	});
});

describe("compare", () => {
	const verdict = (clean: boolean): RunVerdict => ({
		verdict: clean ? "clean" : "inconclusive",
		reasons: [],
		samples: 1,
		summary: { other: null, performance: null },
	});
	const run = (
		arm: "baseline" | "candidate",
		ms: number,
		clean = true,
	): RunRecord => ({
		arm,
		start: 0,
		end: ms,
		ms,
		exitCode: 0,
		verdict: verdict(clean),
	});

	it("compares only clean pairs, reporting the median difference and spread", () => {
		const comparison = compare([
			run("baseline", 100),
			run("candidate", 110),
			run("baseline", 100),
			run("candidate", 300, false),
			run("baseline", 100),
			run("candidate", 120),
			run("baseline", 100),
			run("candidate", 105),
		]);
		expect(comparison).toEqual({
			verdict: "clean",
			reason: null,
			pairs: 4,
			cleanPairs: 3,
			each: [
				{ clean: true, baselineMs: 100, candidateMs: 110, diffMs: 10 },
				{ clean: false, baselineMs: 100, candidateMs: 300, diffMs: 200 },
				{ clean: true, baselineMs: 100, candidateMs: 120, diffMs: 20 },
				{ clean: true, baselineMs: 100, candidateMs: 105, diffMs: 5 },
			],
			medianDiffMs: 10,
			medianRatio: 0.1,
			spread: { min: 5, max: 20 },
		});
	});

	it("is inconclusive under 3 clean pairs", () => {
		const comparison = compare([
			run("baseline", 100),
			run("candidate", 110),
			run("baseline", 100, false),
			run("candidate", 110),
		]);
		expect(comparison.verdict).toBe("inconclusive");
		expect(comparison.reason).toBe("1 of 2 pairs were clean; 3 are needed");
	});
});

describe("pmset", () => {
	it("reads thermal warnings and the power source", () => {
		expect(
			thermalWarning(
				"Note: No thermal warning level has been recorded\nNote: No performance warning level has been recorded\n",
			),
		).toBe(false);
		expect(thermalWarning("Thermal warning level = 2\n")).toBe(true);
		expect(thermalWarning("CPU_Speed_Limit \t= 100\n")).toBe(false);
		expect(thermalWarning("CPU_Speed_Limit \t= 70\n")).toBe(true);
		expect(onBattery("Now drawing from 'AC Power'\n")).toBe(false);
		expect(onBattery("Now drawing from 'Battery Power'\n")).toBe(true);
		expect(onBattery("")).toBeNull();
	});
});

function quiet(at: number, overrides: Partial<LeaseSample> = {}): LeaseSample {
	return {
		at,
		other: 0.03,
		cpu: 1,
		performance: 0.98,
		pressure: "normal",
		swapouts: 0,
		thermal: false,
		battery: false,
		...overrides,
	};
}

function seconds(
	count: number,
	each: (at: number) => Partial<LeaseSample> = () => ({}),
): LeaseSample[] {
	return Array.from({ length: count }, (_, i) =>
		quiet(i * 1000, each(i * 1000)),
	);
}
