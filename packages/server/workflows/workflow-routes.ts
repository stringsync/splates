import { z } from "zod";
import { fail } from "../exit";
import type {
	CompleteStepResponse,
	PromoteRunResponse,
	WorkflowIndexResponse,
	WorkflowStreamEvent,
} from "./browser";
import type { StepMarker, WorkflowRunStatus } from "./types";
import type { WorkflowStore } from "./workflow-store";

/**
 * Paginated HTTP route handlers for workflow templates, versions, diffs, notes,
 * runs, one-offs, promotions, and manual external-step completion.
 */
export class WorkflowRoutes {
	readonly #workflows: WorkflowStore;
	readonly #wakeConversation?: (
		conversationId: string,
		prompt: string,
	) => Promise<boolean>;
	readonly #announce?: (event: WorkflowStreamEvent) => void;

	constructor(deps: WorkflowRoutesDeps) {
		this.#workflows = deps.workflows;
		this.#wakeConversation = deps.wakeConversation;
		this.#announce = deps.announce;
	}

	/** `GET /api/workflows?tab=all|live|one-offs&group=&query=&cursor=&limit=` */
	readonly listWorkflows = async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		const rawTab = url.searchParams.get("tab") ?? "all";
		if (rawTab !== "all" && rawTab !== "live" && rawTab !== "one-offs") {
			fail("usage", `invalid workflows tab '${rawTab}'`, { tab: rawTab });
		}
		const { cursor, limit } = parsePagination(url.searchParams);
		const query = url.searchParams.get("query") ?? undefined;
		const group = url.searchParams.get("group") ?? undefined;

		if (rawTab === "live") {
			const page = await this.#workflows.listRuns({
				status: "live",
				query,
				cursor,
				limit,
			});
			const body: WorkflowIndexResponse = {
				tab: "live",
				...page,
			};
			return Response.json(body);
		}

		if (rawTab === "one-offs") {
			const page = await this.#workflows.listRuns({
				oneOffsOnly: true,
				query,
				cursor,
				limit,
			});
			const body: WorkflowIndexResponse = {
				tab: "one-offs",
				...page,
			};
			return Response.json(body);
		}

		const page = await this.#workflows.listWorkflows({
			filter: "all",
			group,
			query,
			cursor,
			limit,
		});
		const body: WorkflowIndexResponse = {
			tab: "all",
			...page,
		};
		return Response.json(body);
	};

	/** `GET /api/workflows/:name` */
	readonly getWorkflow = async (request: Request): Promise<Response> => {
		const name = decodeSegment(request, 3);
		const detail = await this.#workflows.getWorkflow(name);
		if (detail === null) {
			fail("not_found", `no workflow '${name}'`, { workflow: name });
		}
		return Response.json(detail);
	};

	/** `GET /api/workflows/:name/versions?cursor=&limit=` */
	readonly listWorkflowVersions = async (
		request: Request,
	): Promise<Response> => {
		const name = decodeSegment(request, 3);
		const url = new URL(request.url);
		const { cursor, limit } = parsePagination(url.searchParams);
		const page = await this.#workflows.listVersions(name, { cursor, limit });
		return Response.json(page);
	};

	/** `GET /api/workflows/:name/diff?from=&to=` */
	readonly diffWorkflowVersions = async (
		request: Request,
	): Promise<Response> => {
		const name = decodeSegment(request, 3);
		const params = new URL(request.url).searchParams;
		const from = parsePositiveInt(params.get("from"), "from");
		const to = parsePositiveInt(params.get("to"), "to");
		const diff = await this.#workflows.diffVersions(name, from, to);
		return Response.json(diff);
	};

	/** `GET /api/workflows/:name/notes?version=&cursor=&limit=` */
	readonly listWorkflowNotes = async (request: Request): Promise<Response> => {
		const name = decodeSegment(request, 3);
		const params = new URL(request.url).searchParams;
		const { cursor, limit } = parsePagination(params);
		const versionRaw = params.get("version");
		const version =
			versionRaw === null || versionRaw === ""
				? undefined
				: versionRaw === "null"
					? null
					: parsePositiveInt(versionRaw, "version");
		const page = await this.#workflows.listNotes(name, {
			version,
			cursor,
			limit,
		});
		return Response.json(page);
	};

	/** `POST /api/workflows/:name/notes` */
	readonly addWorkflowNote = async (request: Request): Promise<Response> => {
		const name = decodeSegment(request, 3);
		const parsed = ADD_NOTE_SCHEMA.safeParse(
			await request.json().catch(() => null),
		);
		if (!parsed.success) {
			fail("usage", "send { body, version?, author?, runId? }");
		}
		const note = await this.#workflows.addNote({
			workflow: name,
			body: parsed.data.body,
			version: parsed.data.version,
			author: parsed.data.author,
			runId: parsed.data.runId,
		});
		this.#announce?.({ kind: "workflow", workflow: name });
		return Response.json(note, { status: 201 });
	};

	/** `GET /api/workflows/:name/runs?version=&status=&query=&cursor=&limit=` */
	readonly listWorkflowRuns = async (request: Request): Promise<Response> => {
		const name = decodeSegment(request, 3);
		const params = new URL(request.url).searchParams;
		const { cursor, limit } = parsePagination(params);
		const versionRaw = params.get("version");
		const version =
			versionRaw === null || versionRaw === ""
				? undefined
				: parsePositiveInt(versionRaw, "version");
		const status = parseRunStatus(params.get("status"));
		const query = params.get("query") ?? undefined;
		const page = await this.#workflows.listRuns({
			workflow: name,
			version,
			status,
			query,
			cursor,
			limit,
		});
		return Response.json(page);
	};

	/** `GET /api/workflows/runs?workflow=&version=&oneOffs=&status=&conversationId=&task=&lane=&query=&cursor=&limit=` */
	readonly listRuns = async (request: Request): Promise<Response> => {
		const params = new URL(request.url).searchParams;
		const { cursor, limit } = parsePagination(params);
		const workflow = params.get("workflow") ?? undefined;
		const versionRaw = params.get("version");
		const version =
			versionRaw === null || versionRaw === ""
				? undefined
				: parseNonNegativeInt(versionRaw, "version");
		const oneOffsOnly = params.get("oneOffs") === "1";
		const status = parseRunStatus(params.get("status"));
		const conversationId = params.get("conversationId") ?? undefined;
		const task = params.get("task") ?? undefined;
		const laneRaw = params.get("lane");
		const lane =
			laneRaw === null || laneRaw === ""
				? undefined
				: parsePositiveInt(laneRaw, "lane");
		const query = params.get("query") ?? undefined;
		const page = await this.#workflows.listRuns({
			workflow,
			version,
			oneOffsOnly,
			status,
			conversationId,
			task,
			lane,
			query,
			cursor,
			limit,
		});
		return Response.json(page);
	};

	/** `POST /api/workflows/runs` */
	readonly startRun = async (request: Request): Promise<Response> => {
		const parsed = START_RUN_SCHEMA.safeParse(
			await request.json().catch(() => null),
		);
		if (!parsed.success) {
			fail(
				"usage",
				"send { workflow?, fromRunId?, title?, description?, group?, steps?, owner?, conversationId?, task?, lane?, versionSummary? }",
			);
		}
		const data = parsed.data;
		const conversationId = data.conversationId ?? null;
		const owner =
			conversationId !== null &&
			(data.owner === undefined || data.owner === conversationId)
				? `conversation:${conversationId}`
				: (data.owner ?? "user");
		const view = await this.#workflows.startRun({
			workflow: data.workflow,
			fromRunId: data.fromRunId,
			title: data.title,
			description: data.description,
			group: data.group,
			steps: data.steps?.map((step) => ({
				title: step.title,
				body: step.body,
				markers: step.markers as StepMarker[] | undefined,
			})),
			owner,
			conversationId,
			task: data.task ?? null,
			lane: data.lane ?? null,
			versionSummary: data.versionSummary,
		});
		this.#announce?.({
			kind: "run",
			runId: view.run.id,
			conversationId: view.run.attachment.conversationId,
			task: view.run.attachment.task,
			workflow: view.run.workflow,
		});
		return Response.json(view, { status: 201 });
	};

	/** `GET /api/workflows/runs/:id` */
	readonly getRun = async (request: Request): Promise<Response> => {
		const id = decodeSegment(request, 4);
		const view = await this.#workflows.currentRun(id);
		return Response.json(view);
	};

	/** `POST /api/workflows/runs/:id/complete-step` */
	readonly completeRunStep = async (request: Request): Promise<Response> => {
		const id = decodeSegment(request, 4);
		const parsed = COMPLETE_STEP_SCHEMA.safeParse(
			await request.json().catch(() => ({})),
		);
		if (!parsed.success) {
			fail("usage", "send { note? }");
		}
		const before = await this.#workflows.getRun(id);
		const completedStep =
			before === null ? null : (before.steps[before.currentStepIndex] ?? null);
		const view = await this.#workflows.completeExternalStep(id, {
			note: parsed.data.note,
		});
		this.#announce?.({
			kind: "run",
			runId: view.run.id,
			conversationId: view.run.attachment.conversationId,
			task: view.run.attachment.task,
			workflow: view.run.workflow,
		});

		let wokeConversationId: string | null = null;
		const targetConversation =
			view.run.owner?.conversationId ?? view.run.attachment.conversationId;
		if (targetConversation !== null && this.#wakeConversation !== undefined) {
			const stepLabel =
				completedStep === null
					? "the active external step"
					: `step ${completedStep.index} (${completedStep.title})`;
			const noteSuffix = parsed.data.note?.trim()
				? ` Note: ${parsed.data.note.trim()}`
				: "";
			const nextSummary =
				view.activeStep === null
					? "The workflow run is now complete."
					: `Continue with step ${view.activeStep.index} (${view.activeStep.title}) via \`splates workflow current --run ${view.run.id}\`.`;
			const woke = await this.#wakeConversation(
				targetConversation,
				`[SPLATES WORKFLOW ${view.run.id}] Marked ${stepLabel} done.${noteSuffix} ${nextSummary}`,
			);
			if (woke) {
				wokeConversationId = targetConversation;
			}
		}

		const response: CompleteStepResponse = {
			...view,
			wokeConversationId,
		};
		return Response.json(response);
	};

	/** `POST /api/workflows/runs/:id/promote` */
	readonly promoteRun = async (request: Request): Promise<Response> => {
		const id = decodeSegment(request, 4);
		const parsed = PROMOTE_RUN_SCHEMA.safeParse(
			await request.json().catch(() => null),
		);
		if (!parsed.success) {
			fail(
				"usage",
				"send { name, description?, group?, paths?, overwrite?, summary? }",
			);
		}
		const result: PromoteRunResponse = await this.#workflows.promoteRun(
			id,
			parsed.data.name,
			{
				description: parsed.data.description,
				group: parsed.data.group,
				paths: parsed.data.paths,
				overwrite: parsed.data.overwrite,
				summary: parsed.data.summary,
			},
		);
		this.#announce?.({
			kind: "run",
			runId: result.run.id,
			conversationId: result.run.attachment.conversationId,
			task: result.run.attachment.task,
			workflow: result.template.name,
		});
		this.#announce?.({
			kind: "workflow",
			workflow: result.template.name,
		});
		return Response.json(result, { status: 201 });
	};
}

function decodeSegment(request: Request, index: number): string {
	const raw = new URL(request.url).pathname.split("/")[index] ?? "";
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

function parsePagination(params: URLSearchParams): {
	cursor?: string;
	limit?: number;
} {
	const cursorRaw = params.get("cursor");
	const cursor = cursorRaw === null || cursorRaw === "" ? undefined : cursorRaw;
	const limitRaw = params.get("limit");
	const limit =
		limitRaw === null || limitRaw === ""
			? undefined
			: parsePositiveInt(limitRaw, "limit");
	return { cursor, limit };
}

function parsePositiveInt(raw: string | null, name: string): number {
	const parsed = Number(raw);
	if (raw === null || !Number.isInteger(parsed) || parsed <= 0) {
		fail("usage", `'${name}' must be a positive integer`, { [name]: raw });
	}
	return parsed;
}

function parseNonNegativeInt(raw: string | null, name: string): number {
	const parsed = Number(raw);
	if (raw === null || !Number.isInteger(parsed) || parsed < 0) {
		fail("usage", `'${name}' must be a non-negative integer`, {
			[name]: raw,
		});
	}
	return parsed;
}

function parseRunStatus(
	raw: string | null,
): WorkflowRunStatus | "live" | undefined {
	if (raw === null || raw === "") {
		return undefined;
	}
	if (!RUN_STATUS_VALUES.has(raw as WorkflowRunStatus | "live")) {
		fail("usage", `invalid run status '${raw}'`, { status: raw });
	}
	return raw as WorkflowRunStatus | "live";
}

interface WorkflowRoutesDeps {
	workflows: WorkflowStore;
	wakeConversation?: (
		conversationId: string,
		prompt: string,
	) => Promise<boolean>;
	announce?: (event: WorkflowStreamEvent) => void;
}

const MARKER_SCHEMA = z.enum(["external", "user", "loop"]);

const INLINE_STEP_SCHEMA = z.object({
	title: z.string().trim().min(1),
	body: z.string().optional(),
	markers: z.array(MARKER_SCHEMA).optional(),
});

const START_RUN_SCHEMA = z.object({
	workflow: z.string().trim().min(1).optional(),
	fromRunId: z.string().trim().min(1).optional(),
	title: z.string().trim().min(1).optional(),
	description: z.string().optional(),
	group: z.string().nullable().optional(),
	steps: z.array(INLINE_STEP_SCHEMA).optional(),
	owner: z.string().trim().min(1).optional(),
	conversationId: z.string().trim().min(1).nullable().optional(),
	task: z.string().trim().min(1).nullable().optional(),
	lane: z.number().int().positive().nullable().optional(),
	versionSummary: z.string().optional(),
});

const ADD_NOTE_SCHEMA = z.object({
	body: z.string().trim().min(1),
	version: z.number().int().positive().nullable().optional(),
	author: z.string().trim().min(1).nullable().optional(),
	runId: z.string().trim().min(1).nullable().optional(),
});

const COMPLETE_STEP_SCHEMA = z.object({
	note: z.string().optional(),
});

const PROMOTE_RUN_SCHEMA = z.object({
	name: z.string().trim().min(1),
	description: z.string().optional(),
	group: z.string().nullable().optional(),
	paths: z.array(z.string()).optional(),
	overwrite: z.boolean().optional(),
	summary: z.string().optional(),
});

const RUN_STATUS_VALUES = new Set<WorkflowRunStatus | "live">([
	"live",
	"active",
	"paused",
	"completed",
	"cancelled",
]);
