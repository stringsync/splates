/** Which kind of record a stored user decision came from. */
export type DecisionKind = "question" | "plan" | "task-decision";

/** Where a stored user decision originated. */
export type DecisionSource = "conversation" | "finished" | "trust-decisions";

/** How the user responded relative to the agent's recommendation. */
export type DecisionOutcome =
	| "kept"
	| "overturned"
	| "amended"
	| "approved"
	| "review"
	| "revised"
	| "recorded";

/** One permanent user decision indexed for prior-art search. */
export interface DecisionRecord {
	/** Deterministic identifier so live capture and backfills are idempotent. */
	id: string;
	/** ISO-8601 timestamp of when the decision was made. */
	at: string;
	/** Epoch milliseconds matching `at`, used for recency ranking. */
	atMs: number;
	/** Project root path or slug where the decision occurred. */
	project: string;
	/** Task slug or id if one was active, else null. */
	task: string | null;
	kind: DecisionKind;
	source: DecisionSource;
	outcome: DecisionOutcome;
	/** The question line, plan title, or decision subject. */
	question: string;
	/** The agent's recommended option or plan summary when applicable, else null. */
	agentPick: string | null;
	/** What the user chose or wrote, including accompanying notes. */
	userAnswer: string;
	/** Referenced screenshot or HTML mockup paths attached to the turn. */
	visualRefs: string[];
}

/** Options controlling `splates decisions search` ranking and filtering. */
export interface DecisionSearchOptions {
	/** Maximum number of ranked precedents to return (default 8). */
	limit?: number;
	/** Project path or slug to boost in ranking; omitted searches equally across projects. */
	project?: string;
	/** Search all projects without applying a same-project boost. */
	all?: boolean;
	/** Restrict results to one decision kind. */
	kind?: DecisionKind;
	/** Reference epoch ms for recency decay; defaults to current wall time. */
	nowMs?: number;
}

/** One ranked search hit returned by `DecisionsStore.search`. */
export interface DecisionHit {
	decision: DecisionRecord;
	score: number;
	bm25: number;
	recencyBoost: number;
	projectBoost: number;
}

/** Minimal sink passed to live capture hooks so callers stay decoupled from SQLite. */
export interface DecisionRecorder {
	record(decisions: readonly DecisionRecord[]): number;
	/** Waits for any asynchronous replication mirror writes to settle. */
	flush?(): Promise<void>;
}

/** Counts produced by `backfillDecisions`. */
export interface BackfillSummary {
	trustDecisions: number;
	finishedTasks: number;
	conversations: number;
	replicated: number;
	mirrored: number;
	totalIndexed: number;
}
