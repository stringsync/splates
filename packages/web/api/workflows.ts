import type {
	ActiveRunView,
	CompleteStepResponse,
	InlineStepInput,
	Page,
	PromoteRunResponse,
	WorkflowDetail,
	WorkflowIndexResponse,
	WorkflowNote,
	WorkflowRun,
	WorkflowRunStatus,
	WorkflowVersion,
	WorkflowVersionDiff,
} from "@splates/server/workflows/browser";
import { ApiError, answered, scoped } from "./api-error";

/** Query parameters for the grouped workflow index (`All / Live now / One-offs`). */
export interface WorkflowIndexQuery {
	tab?: "all" | "live" | "one-offs";
	group?: string;
	query?: string;
	cursor?: string;
	limit?: number;
}

/** Query parameters for listing workflow runs. */
export interface WorkflowRunsQuery {
	workflow?: string;
	version?: number;
	oneOffs?: boolean;
	status?: WorkflowRunStatus | "live";
	conversationId?: string;
	task?: string;
	lane?: number;
	query?: string;
	cursor?: string;
	limit?: number;
}

/** Fetches one paginated slice of the workflow index. */
export async function listWorkflows(
	query: WorkflowIndexQuery = {},
): Promise<WorkflowIndexResponse> {
	const params = new URLSearchParams();
	if (query.tab !== undefined) {
		params.set("tab", query.tab);
	}
	if (query.group !== undefined && query.group !== "") {
		params.set("group", query.group);
	}
	if (query.query !== undefined && query.query !== "") {
		params.set("query", query.query);
	}
	if (query.cursor !== undefined) {
		params.set("cursor", query.cursor);
	}
	if (query.limit !== undefined) {
		params.set("limit", String(query.limit));
	}
	return readJson<WorkflowIndexResponse>(withQuery("/api/workflows", params));
}

/** Fetches summary and latest version details for a single workflow. */
export async function getWorkflow(name: string): Promise<WorkflowDetail> {
	return readJson<WorkflowDetail>(`/api/workflows/${encodeURIComponent(name)}`);
}

/** Fetches paginated version history for a workflow, newest-first. */
export async function listWorkflowVersions(
	name: string,
	opts: { cursor?: string; limit?: number } = {},
): Promise<Page<WorkflowVersion>> {
	const params = new URLSearchParams();
	if (opts.cursor !== undefined) {
		params.set("cursor", opts.cursor);
	}
	if (opts.limit !== undefined) {
		params.set("limit", String(opts.limit));
	}
	return readJson<Page<WorkflowVersion>>(
		withQuery(`/api/workflows/${encodeURIComponent(name)}/versions`, params),
	);
}

/** Fetches the step-level diff between two recorded versions of a workflow. */
export async function diffWorkflowVersions(
	name: string,
	from: number,
	to: number,
): Promise<WorkflowVersionDiff> {
	const params = new URLSearchParams({
		from: String(from),
		to: String(to),
	});
	return readJson<WorkflowVersionDiff>(
		withQuery(`/api/workflows/${encodeURIComponent(name)}/diff`, params),
	);
}

/** Fetches paginated notes for a workflow or a specific version. */
export async function listWorkflowNotes(
	name: string,
	opts: { version?: number | null; cursor?: string; limit?: number } = {},
): Promise<Page<WorkflowNote>> {
	const params = new URLSearchParams();
	if (opts.version === null) {
		params.set("version", "null");
	} else if (opts.version !== undefined) {
		params.set("version", String(opts.version));
	}
	if (opts.cursor !== undefined) {
		params.set("cursor", opts.cursor);
	}
	if (opts.limit !== undefined) {
		params.set("limit", String(opts.limit));
	}
	return readJson<Page<WorkflowNote>>(
		withQuery(`/api/workflows/${encodeURIComponent(name)}/notes`, params),
	);
}

/** Appends a note to a workflow or specific version. */
export async function addWorkflowNote(
	name: string,
	input: {
		body: string;
		version?: number | null;
		author?: string | null;
		runId?: string | null;
	},
): Promise<WorkflowNote> {
	return sendJson<WorkflowNote>(
		`/api/workflows/${encodeURIComponent(name)}/notes`,
		"POST",
		input,
	);
}

/** Fetches paginated runs for a specific workflow. */
export async function listWorkflowRuns(
	name: string,
	opts: {
		version?: number;
		status?: WorkflowRunStatus | "live";
		query?: string;
		cursor?: string;
		limit?: number;
	} = {},
): Promise<Page<WorkflowRun>> {
	const params = new URLSearchParams();
	if (opts.version !== undefined) {
		params.set("version", String(opts.version));
	}
	if (opts.status !== undefined) {
		params.set("status", opts.status);
	}
	if (opts.query !== undefined && opts.query !== "") {
		params.set("query", opts.query);
	}
	if (opts.cursor !== undefined) {
		params.set("cursor", opts.cursor);
	}
	if (opts.limit !== undefined) {
		params.set("limit", String(opts.limit));
	}
	return readJson<Page<WorkflowRun>>(
		withQuery(`/api/workflows/${encodeURIComponent(name)}/runs`, params),
	);
}

/** Fetches paginated workflow runs across templates and one-offs. */
export async function listRuns(
	query: WorkflowRunsQuery = {},
): Promise<Page<WorkflowRun>> {
	const params = new URLSearchParams();
	if (query.workflow !== undefined) {
		params.set("workflow", query.workflow);
	}
	if (query.version !== undefined) {
		params.set("version", String(query.version));
	}
	if (query.oneOffs) {
		params.set("oneOffs", "1");
	}
	if (query.status !== undefined) {
		params.set("status", query.status);
	}
	if (query.conversationId !== undefined) {
		params.set("conversationId", query.conversationId);
	}
	if (query.task !== undefined) {
		params.set("task", query.task);
	}
	if (query.lane !== undefined) {
		params.set("lane", String(query.lane));
	}
	if (query.query !== undefined && query.query !== "") {
		params.set("query", query.query);
	}
	if (query.cursor !== undefined) {
		params.set("cursor", query.cursor);
	}
	if (query.limit !== undefined) {
		params.set("limit", String(query.limit));
	}
	return readJson<Page<WorkflowRun>>(withQuery("/api/workflows/runs", params));
}

/** Starts a new workflow run from a template, prior run, or inline one-off steps. */
export async function startWorkflowRun(input: {
	workflow?: string;
	fromRunId?: string;
	title?: string;
	description?: string;
	group?: string | null;
	steps?: InlineStepInput[];
	owner?: string;
	conversationId?: string | null;
	task?: string | null;
	lane?: number | null;
	versionSummary?: string;
}): Promise<ActiveRunView> {
	return sendJson<ActiveRunView>("/api/workflows/runs", "POST", input);
}

/** Fetches the current state and fresh active-step Markdown for a workflow run. */
export async function getWorkflowRun(runId: string): Promise<ActiveRunView> {
	return readJson<ActiveRunView>(
		`/api/workflows/runs/${encodeURIComponent(runId)}`,
	);
}

/** Quiet escape hatch that marks an active external/user step done and wakes the owning conversation. */
export async function completeWorkflowStep(
	runId: string,
	note?: string,
): Promise<CompleteStepResponse> {
	return sendJson<CompleteStepResponse>(
		`/api/workflows/runs/${encodeURIComponent(runId)}/complete-step`,
		"POST",
		note === undefined ? {} : { note },
	);
}

/** Promotes a one-off run into a checked-in workflow template. */
export async function promoteWorkflowRun(
	runId: string,
	input: {
		name: string;
		description?: string;
		group?: string | null;
		paths?: string[];
		overwrite?: boolean;
		summary?: string;
	},
): Promise<PromoteRunResponse> {
	return sendJson<PromoteRunResponse>(
		`/api/workflows/runs/${encodeURIComponent(runId)}/promote`,
		"POST",
		input,
	);
}

function withQuery(path: string, params: URLSearchParams): string {
	return params.size > 0 ? `${path}?${params}` : path;
}

async function readJson<T>(path: string): Promise<T> {
	const response = await answered(scoped(path));
	if (!response.ok) {
		const answer = (await response.json().catch(() => ({}))) as {
			message?: string;
			error?: string;
		};
		throw new ApiError(
			"error",
			answer.message ?? answer.error ?? `${path}: ${response.status}`,
		);
	}
	return (await response.json()) as T;
}

async function sendJson<T>(
	path: string,
	method: string,
	body: unknown,
): Promise<T> {
	const response = await answered(scoped(path), {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const answer = (await response.json().catch(() => ({}))) as {
		message?: string;
		error?: string;
	};
	if (!response.ok) {
		throw new ApiError(
			"error",
			answer.message ?? answer.error ?? `${path}: ${response.status}`,
		);
	}
	return answer as T;
}
