import type { Band } from "./cpu";
import type { MemoryState } from "./memory";
import type { Flag, Mode } from "./settings";

/**
 * Something the governor decided, or would have, with its reason in plain
 * words. `simulate` records each with `outcome: "simulated"`; `active`
 * records `"acted"` for one an actuator carried out, `"failed"` for one it
 * could not, `"not-connected"` where the capability is on but no actuator
 * is wired to it yet, and `"simulated"` where the capability is off.
 */
export interface Decision {
	at: number;
	mode: Extract<Mode, "simulate" | "active">;
	kind: DecisionKind;
	/** The capability that would carry it out; null for a band change. */
	flag: Flag | null;
	/** The workload it is about, by id; null for one about the host. */
	workload: string | null;
	label: string | null;
	reason: string;
	outcome: "simulated" | "not-connected" | "acted" | "failed";
	/** The host at the time, for reading the decision back. */
	cpu: number;
	band: Band;
	memory: MemoryState;
}

export type DecisionKind =
	/** A start let through. */
	| "admit"
	/** A start held back. */
	| "hold"
	/** A tree moved to background QoS. */
	| "lower"
	/** A tree put back. */
	| "restore"
	/** Admission cut off, drained or lifted for memory. */
	| "memory"
	/** The CPU band changed. */
	| "band";

/** Why the breaker tripped, and what it put back. */
export interface BreakerEvent {
	at: number;
	trigger: BreakerTrigger;
	/** The trigger in plain words, with its numbers. */
	reason: string;
	/** The mode it tripped out of. */
	mode: Mode;
	flags: Flag[];
	/** Processes `restoreAll()` put back, and those it could not. */
	restored: number;
	verifyFailures: number;
	/** Starts it was holding, let go. */
	released: number;
	/** The newest decisions before the trip, oldest first. */
	decisionsTail: Decision[];
	/** What starved, for a starvation trip. */
	starved?: {
		workload: string;
		class: string | null;
		heldMs: number | null;
		backgroundMs: number | null;
		cpuSmoothed: number;
		memoryState: string;
	};
}

export type BreakerTrigger =
	| "exception"
	| "missed-ticks"
	| "loop-lag"
	| "cost"
	| "starvation"
	| "restore-unverified"
	| "watchdog";
