import type {
	ActiveRunView,
	WorkflowRun,
	WorkflowSummary,
	WorkflowTemplate,
	WorkflowVersion,
} from "./types";

export type {
	ActiveRunView,
	InlineStepInput,
	Page,
	StepMarker,
	WorkflowDetail,
	WorkflowDetour,
	WorkflowNote,
	WorkflowRun,
	WorkflowRunStatus,
	WorkflowRunStep,
	WorkflowStepDiff,
	WorkflowStepSpec,
	WorkflowSummary,
	WorkflowVersion,
	WorkflowVersionDiff,
} from "./types";

/** Paginated response returned by `GET /api/workflows`. */
export type WorkflowIndexResponse =
	| {
			tab: "all";
			items: WorkflowSummary[];
			nextCursor: string | null;
			total: number;
	  }
	| {
			tab: "live" | "one-offs";
			items: WorkflowRun[];
			nextCursor: string | null;
			total: number;
	  };

/** Response returned by `POST /api/workflows/runs/:id/complete-step`. */
export interface CompleteStepResponse extends ActiveRunView {
	/** Conversation ID that was woken after completing the step, or null when none needed waking. */
	wokeConversationId: string | null;
}

/** Response returned by `POST /api/workflows/runs/:id/promote`. */
export interface PromoteRunResponse {
	template: WorkflowTemplate;
	version: WorkflowVersion;
	run: WorkflowRun;
}

/** Live SSE payload broadcast on the project's `/events` stream under `event: workflow`. */
export type WorkflowStreamEvent =
	| {
			kind: "run";
			runId: string;
			conversationId: string | null;
			task?: string | null;
			workflow: string | null;
	  }
	| {
			kind: "workflow";
			workflow: string;
	  }
	| {
			kind: "sync";
	  };
