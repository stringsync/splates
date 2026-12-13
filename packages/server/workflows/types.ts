/** Directory under a repository root where workflow templates live. */
export const WORKFLOWS_DIR = ".agents/workflows";

/** Entry markdown filename inside each workflow template directory. */
export const WORKFLOW_FILE = "WORKFLOW.md";

/** Behavior markers supported on workflow step headings. */
export type StepMarker = "external" | "user" | "loop";

/** A single parsed step from a workflow template or snapshot. */
export interface WorkflowStepSpec {
	/** 1-based position in the workflow outline. */
	index: number;
	/** Stable slug identifier used for diffs and step lookups. */
	id: string;
	/** Human-readable step title with markers and link syntax removed. */
	title: string;
	/** Behavior flags declared on the step, such as `external`, `user`, or `loop`. */
	markers: StepMarker[];
	/** Relative path to a linked `steps/*.md` file, or null for an inline step. */
	file: string | null;
	/** Inline description text written under the numbered step in `WORKFLOW.md`. */
	inline: string;
	/** Full markdown instructions for the step, loaded from `file` or `inline`. */
	body: string;
}

/** A workflow template loaded from `.agents/workflows/<name>/`. */
export interface WorkflowTemplate {
	/** Directory name and canonical workflow slug. */
	name: string;
	/** One-line description from `WORKFLOW.md` frontmatter. */
	description: string;
	/** Optional glob paths indicating where this workflow applies. */
	paths: string[];
	/** Optional project or area grouping for index views. */
	group: string | null;
	/** Absolute path to the workflow directory on disk. */
	dir: string;
	/** Absolute path to `WORKFLOW.md`. */
	workflowFile: string;
	/** Ordered step specifications. */
	steps: WorkflowStepSpec[];
	/** Sorted relative paths of files under `scripts/`. */
	scripts: string[];
	/** Sorted relative paths of files under `assets/`. */
	assets: string[];
	/** Deterministic SHA-256 content hash over `WORKFLOW.md`, steps, scripts, and assets. */
	hash: string;
}

/** Compact workflow entry surfaced in conversation startup prompts. */
export interface WorkflowCatalogEntry {
	name: string;
	description: string;
	paths: string[];
	group: string | null;
}

/** Immutable numbered snapshot recorded whenever a workflow template's content hash changes. */
export interface WorkflowVersion {
	workflow: string;
	version: number;
	hash: string;
	description: string;
	paths: string[];
	group: string | null;
	steps: WorkflowStepSpec[];
	scripts: string[];
	assets: string[];
	commit: string | null;
	summary: string | null;
	createdAt: string;
}

/** Change classification for one step when comparing two workflow versions. */
type WorkflowStepDiffStatus = "added" | "removed" | "changed" | "unchanged";

/** Step-level diff entry between two workflow versions. */
export interface WorkflowStepDiff {
	id: string;
	title: string;
	status: WorkflowStepDiffStatus;
	fromIndex: number | null;
	toIndex: number | null;
	markersChanged: boolean;
	bodyChanged: boolean;
}

/** Diff summary comparing two versions of a workflow. */
export interface WorkflowVersionDiff {
	workflow: string;
	fromVersion: number;
	toVersion: number;
	steps: WorkflowStepDiff[];
	changedCount: number;
}

/** A note recorded on a workflow as a whole (`version: null`) or on a specific version. */
export interface WorkflowNote {
	id: string;
	workflow: string;
	version: number | null;
	body: string;
	author: string | null;
	runId: string | null;
	createdAt: string;
}

/** Active single-owner lease holder for a workflow run. */
interface WorkflowOwner {
	/** Stable owner identifier (conversation ID or explicit caller ID). */
	id: string;
	/** Conversation ID when owned by a splates conversation, or null. */
	conversationId: string | null;
	/** ISO timestamp when this owner acquired or resumed the lease. */
	acquiredAt: string;
}

/** Where a workflow run is attached (conversation, task, and/or lane). */
export interface WorkflowAttachment {
	conversationId: string | null;
	task: string | null;
	lane: number | null;
}

/** A child task linked to a workflow step without mutating workflow progress. */
interface WorkflowLinkedTask {
	task: string;
	label: string | null;
	linkedAt: string;
}

/** Lifecycle status of an individual step or detour step. */
type WorkflowStepStatus = "pending" | "active" | "done";

/** A single step snapshotted by value inside a detour. */
export interface WorkflowDetourStep {
	index: number;
	id: string;
	title: string;
	markers: StepMarker[];
	body: string;
	status: WorkflowStepStatus;
	note: string | null;
	completedAt: string | null;
}

/** A copy-by-value detour nested inside an active workflow step. */
export interface WorkflowDetour {
	id: string;
	name: string;
	source: "template" | "inline";
	status: "active" | "done";
	currentStepIndex: number;
	steps: WorkflowDetourStep[];
	outcome: string | null;
	startedAt: string;
	completedAt: string | null;
}

/** One recorded round on a `(loop)` workflow step. */
interface WorkflowLoopRound {
	round: number;
	note: string;
	recordedAt: string;
}

/** Runtime state for one step in a workflow run. */
export interface WorkflowRunStep {
	index: number;
	id: string;
	title: string;
	markers: StepMarker[];
	file: string | null;
	body: string;
	status: WorkflowStepStatus;
	note: string | null;
	round: number;
	rounds: WorkflowLoopRound[];
	detours: WorkflowDetour[];
	linkedTasks: WorkflowLinkedTask[];
	startedAt: string | null;
	completedAt: string | null;
}

/** Lifecycle status of a workflow run. */
export type WorkflowRunStatus = "active" | "paused" | "completed" | "cancelled";

/** A durable, single-owner execution of a workflow template or `v0` one-off. */
export interface WorkflowRun {
	id: string;
	/** Template workflow name, or null for ad-hoc `v0` one-off runs. */
	workflow: string | null;
	title: string;
	description: string;
	/** Pinned version number (`1..N`), or `0` for one-off runs. */
	version: number;
	versionHash: string | null;
	group: string | null;
	status: WorkflowRunStatus;
	pauseReason: string | null;
	owner: WorkflowOwner | null;
	attachment: WorkflowAttachment;
	/** 0-based index into `steps`, or `steps.length` once completed. */
	currentStepIndex: number;
	steps: WorkflowRunStep[];
	linkedConversations: string[];
	clonedFromRunId: string | null;
	promotedToWorkflow: string | null;
	createdAt: string;
	updatedAt: string;
	completedAt: string | null;
}

/** Summary card data for a workflow definition in paginated listings. */
export interface WorkflowSummary {
	name: string;
	description: string;
	paths: string[];
	group: string | null;
	latestVersion: number;
	stepCount: number;
	noteCount: number;
	runCount: number;
	liveRunCount: number;
	updatedAt: string;
	onDisk: boolean;
}

/** Detailed view of a workflow definition with its latest recorded version. */
export interface WorkflowDetail {
	summary: WorkflowSummary;
	latestVersion: WorkflowVersion | null;
}

/** Cursor and limit options accepted by every paginated workflow query. */
export interface PageOptions {
	/** Opaque cursor returned by a previous page, or omitted for the first page. */
	cursor?: string;
	/** Maximum number of items to return (defaults to 20, capped at 100). */
	limit?: number;
}

/** A paginated slice of items with an opaque next-page cursor and total count. */
export interface Page<T> {
	items: T[];
	nextCursor: string | null;
	total: number;
}

/** Input shape for specifying an ad-hoc inline step (one-off run or inline detour). */
export interface InlineStepInput {
	title: string;
	body?: string;
	markers?: StepMarker[];
}

/** Active run state paired with the freshly read Markdown body of its active step or detour step. */
export interface ActiveRunView {
	run: WorkflowRun;
	/** Active step inside `run.steps`, or null when the run is completed or cancelled. */
	activeStep: WorkflowRunStep | null;
	/** Active detour inside `activeStep`, or null when not inside a detour. */
	activeDetour: WorkflowDetour | null;
	/** Active step inside `activeDetour`, or null when not inside a detour. */
	activeDetourStep: WorkflowDetourStep | null;
	/** Fresh Markdown body of the active detour step or active step, or null when finished. */
	activeBody: string | null;
}
