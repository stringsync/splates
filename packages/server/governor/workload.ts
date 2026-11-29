/**
 * How a workload is treated, named by whoever starts it and never guessed
 * from its command line.
 */
export type WorkloadClass = "protected" | "normal" | "background" | "exclusive";

/** The classes in rising precedence: a shared service takes its highest live user's. */
export const RANK: Record<WorkloadClass, number> = {
	background: 0,
	normal: 1,
	exclusive: 2,
	protected: 3,
};

/** What a workload is: who started it. */
export type WorkloadKind =
	| "server"
	| "conversation"
	| "merge"
	| "rig"
	| "benchmark"
	| "service"
	| "leftover"
	| "other";

/** One thing using the machine, with the process tree under its root. */
export interface Workload {
	/** Unique and stable: `server`, `conversation:<id>`, `merge:<task>`, `rig:<id>`, `benchmark:<lease>`. */
	id: string;
	kind: WorkloadKind;
	/** Null for other apps, which nothing governs. */
	class: WorkloadClass | null;
	label: string;
	/** The task it works for, or null. */
	task: string | null;
}

/**
 * A workload's root process, as its spawner declares it. A shared service
 * names the other workloads using it in `users`, so it takes the highest
 * class among the live ones, and becomes a Background leftover with none.
 */
export interface Root {
	pid: number;
	workload: Workload;
	users?: string[];
}

/**
 * The environment variable a spawner sets to declare a workload for the
 * processes it starts where it cannot see their pids, as the merge gate's
 * checks: `<kind>:<id>`, inherited by everything under them.
 */
export const WORKLOAD_ENV = "SPLATES_WORKLOAD";

/** What `WORKLOAD_ENV` holds for a merge check of `task`. */
export function mergeMarker(task: string): string {
	return `merge:${task}`;
}

/** The workload a `WORKLOAD_ENV` value declares, or null for one not understood. */
export function markedWorkload(value: string): Workload | null {
	const at = value.indexOf(":");
	const kind = value.slice(0, at);
	const id = value.slice(at + 1);
	if (at <= 0 || id === "") {
		return null;
	}
	switch (kind) {
		case "merge":
			return {
				id: value,
				kind: "merge",
				class: "protected",
				label: `Merge check of ${id}`,
				task: id,
			};
		default:
			return null;
	}
}

/** Everything unattributed: the user's own apps. */
export const OTHER: Workload = {
	id: "other",
	kind: "other",
	class: null,
	label: "Other apps",
	task: null,
};
