import type { TreePressure } from "./observe";
import type { HostSample } from "./telemetry";

/**
 * How far a tree's runnable time may exceed its CPU time, in cores, before
 * it counts as wanting CPU it is not getting: over half its wall time.
 */
export const STARVED_RUNNABLE_CORES = 0.5;

/**
 * What host telemetry's latest `sample` says of task `task`'s process trees:
 * CPU starvation straight from runnable against CPU time, and paging while
 * memory is under pressure and the tree is running. Null without a sample
 * or a tree of the task's.
 */
export function treePressure(
	sample: HostSample | null,
	task: string,
): TreePressure | null {
	const trees = (sample?.workloads ?? []).filter((each) => each.task === task);
	if (sample === null || trees.length === 0) {
		return null;
	}
	const wanting = trees.reduce(
		(sum, each) =>
			sum +
			(each.runnable === null ? 0 : Math.max(0, each.runnable - each.cpu)),
		0,
	);
	const pressured =
		sample.memory.pressure === "warn" || sample.memory.pressure === "critical";
	const paging =
		sample.rates !== null && sample.rates.pageouts + sample.rates.swapins > 0;
	const running = trees.some((each) => each.cpu > 0);
	return {
		cpuStarved: wanting > STARVED_RUNNABLE_CORES,
		memoryPaging: pressured && paging && running,
	};
}
