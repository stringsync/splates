import { describe, expect, it } from "bun:test";
import { type HostSample, treePressure } from "./index";

describe("treePressure", () => {
	it("knows nothing without a sample or a tree of the task's", () => {
		expect(treePressure(null, "alpha")).toBeNull();
		expect(
			treePressure(sample({ trees: [tree("beta", 1, 3)] }), "alpha"),
		).toBeNull();
	});

	it("counts a tree runnable over half a core more than it ran as starved", () => {
		expect(
			treePressure(sample({ trees: [tree("alpha", 1, 1.6)] }), "alpha")
				?.cpuStarved,
		).toBe(true);
		expect(
			treePressure(sample({ trees: [tree("alpha", 1, 1.4)] }), "alpha")
				?.cpuStarved,
		).toBe(false);
		// Two trees of one task add up.
		expect(
			treePressure(
				sample({ trees: [tree("alpha", 1, 1.3), tree("alpha", 1, 1.3)] }),
				"alpha",
			)?.cpuStarved,
		).toBe(true);
		expect(
			treePressure(sample({ trees: [tree("alpha", 1, null)] }), "alpha")
				?.cpuStarved,
		).toBe(false);
	});

	it("counts paging under memory pressure only while the tree runs", () => {
		const paging = { pressure: "warn" as const, pageouts: 4 };
		expect(
			treePressure(
				sample({ ...paging, trees: [tree("alpha", 0.5, 0.5)] }),
				"alpha",
			)?.memoryPaging,
		).toBe(true);
		expect(
			treePressure(sample({ ...paging, trees: [tree("alpha", 0, 0)] }), "alpha")
				?.memoryPaging,
		).toBe(false);
		expect(
			treePressure(
				sample({
					pressure: "normal",
					pageouts: 4,
					trees: [tree("alpha", 0.5, 0.5)],
				}),
				"alpha",
			)?.memoryPaging,
		).toBe(false);
		expect(
			treePressure(
				sample({
					pressure: "critical",
					pageouts: 0,
					trees: [tree("alpha", 0.5, 0.5)],
				}),
				"alpha",
			)?.memoryPaging,
		).toBe(false);
	});
});

function tree(
	task: string,
	cpu: number,
	runnable: number | null,
): NonNullable<HostSample["workloads"]>[number] {
	return {
		id: `conversation:${task}`,
		kind: "conversation",
		class: "normal",
		label: task,
		task,
		cpu,
		memory: 1,
		background: null,
		runnable,
		performance: null,
		processes: 1,
	};
}

function sample({
	trees,
	pressure = "normal",
	pageouts = 0,
}: {
	trees: NonNullable<HostSample["workloads"]>;
	pressure?: "normal" | "warn" | "critical";
	pageouts?: number;
}): HostSample {
	return {
		at: 0,
		cpu: 0.5,
		cores: [],
		smoothed: 0.5,
		memory: {
			total: 1,
			available: 1,
			held: 0,
			compressed: null,
			purgeable: null,
			swap: null,
			counters: null,
			pressure,
		},
		rates: { swapins: 0, swapouts: 0, pageouts, compressions: 0 },
		workloads: trees,
		cost: 0,
	};
}
