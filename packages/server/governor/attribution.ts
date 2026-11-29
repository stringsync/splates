/**
 * The eight bottleneck categories a live task's second can go to, in the
 * order their rules are tried: the first that matches wins, so each second
 * lands in exactly one (`splates/designs/resource-governor.md`, Bottleneck
 * attribution).
 */
export const CATEGORIES = [
	"human",
	"dependency",
	"rate-limit",
	"memory",
	"cpu",
	"merge",
	"validation",
	"inference",
] as const;

export type Category = (typeof CATEGORIES)[number];

/** What a second matching no rule counts as, so the shares still add to 100%. */
export const UNATTRIBUTED = "unattributed";

export type Attribution = Category | typeof UNATTRIBUTED;

/** Every category, unattributed last. */
export const ATTRIBUTIONS: readonly Attribution[] = [
	...CATEGORIES,
	UNATTRIBUTED,
];

/** Each category as the page names it. */
export const CATEGORY_LABELS: Record<Attribution, string> = {
	human: "Waiting on you",
	dependency: "Blocked by tasks",
	"rate-limit": "Rate limits",
	memory: "Memory pressure",
	cpu: "CPU contention",
	merge: "Merge queue",
	validation: "Tests and checks",
	inference: "AI thinking",
	unattributed: "Unattributed",
};

/**
 * What can be seen of one live task at one moment: plain facts, each read
 * from state the server already keeps, so attribution is a pure rule list.
 */
export interface Observed {
	/** An open plan, question, run-command or merge-review card, or a native ask, awaits the person. */
	awaitingPerson: boolean;
	/** Waits on another task or a signal, or is held by an exclusive lease. */
	blocked: boolean;
	/** The harness reports a rate-limit or quota wait, or the agent waits on `quota.restored`. */
	rateLimited: boolean;
	/** Held by memory admission, or a running tool tree pages in under memory pressure. */
	memoryHeld: boolean;
	/** Held by CPU admission, or a running tool tree wants CPU it is not getting. */
	cpuHeld: boolean;
	/** Waits in line for the premerge lock. */
	mergeQueued: boolean;
	/** Its merge check, or a tool, runs. */
	checking: boolean;
	/** An agent turn is in flight. */
	turnRunning: boolean;
}

/** The category `observed` puts its second in: the first rule that matches. */
export function attribute(observed: Observed): Attribution {
	if (observed.awaitingPerson) {
		return "human";
	}
	if (observed.blocked) {
		return "dependency";
	}
	if (observed.rateLimited) {
		return "rate-limit";
	}
	if (observed.memoryHeld) {
		return "memory";
	}
	if (observed.cpuHeld) {
		return "cpu";
	}
	if (observed.mergeQueued) {
		return "merge";
	}
	if (observed.checking) {
		return "validation";
	}
	if (observed.turnRunning) {
		return "inference";
	}
	return UNATTRIBUTED;
}

/** Nothing seen: a second that matches no rule. */
export function nothingObserved(): Observed {
	return {
		awaitingPerson: false,
		blocked: false,
		rateLimited: false,
		memoryHeld: false,
		cpuHeld: false,
		mergeQueued: false,
		checking: false,
		turnRunning: false,
	};
}
