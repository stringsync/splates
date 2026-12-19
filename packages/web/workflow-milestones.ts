import type { Message, Tool } from "@splates/server/conversations";

/** Kind of workflow transition rendered as a hairline milestone in the thread. */
export type WorkflowMilestoneKind =
	| "step"
	| "round"
	| "pause"
	| "detour"
	| "completed";

/** Active step metadata carried forward so `splates workflow pause` knows which step paused. */
export interface WorkflowStepRef {
	index: number;
	total: number;
	title: string;
}

/** A quiet hairline milestone divider derived from a completed workflow CLI transition. */
export interface WorkflowMilestone {
	/** Stable key for deduplicating repeated inspections of the same run state. */
	key: string;
	kind: WorkflowMilestoneKind;
	/** Label centered between hairline rules, e.g. `Step 1/6 · Brief and hook`. */
	label: string;
	runId: string | null;
	step: WorkflowStepRef | null;
}

/** Prior workflow run context carried across tool calls in a conversation. */
export interface WorkflowMilestoneContext {
	runId: string | null;
	step: WorkflowStepRef | null;
}

/**
 * Returns the subset of conversation-wide `all` milestones belonging to `message`,
 * or a shared empty map when the message contains none.
 */
export function milestonesFor(
	message: Message,
	all: ReadonlyMap<string, WorkflowMilestone>,
): ReadonlyMap<string, WorkflowMilestone> {
	if (all.size === 0 || message.role !== "agent") {
		return EMPTY_MILESTONES;
	}
	let subset: Map<string, WorkflowMilestone> | null = null;
	for (const part of message.parts) {
		if (part.type !== "tool") {
			continue;
		}
		const found = all.get(part.id);
		if (found !== undefined) {
			subset ??= new Map();
			subset.set(part.id, found);
		}
	}
	return subset ?? EMPTY_MILESTONES;
}

/**
 * Derives workflow thread milestones for every agent message in `messages`,
 * keyed by `tool.id`. Carries step context forward so `splates workflow pause`
 * names the paused step, and deduplicates repeated inspections of the same state.
 */
export function workflowMilestonesOf(
	messages: readonly Message[],
): Map<string, WorkflowMilestone> {
	const milestones = new Map<string, WorkflowMilestone>();
	let context: WorkflowMilestoneContext = { runId: null, step: null };
	let lastKey: string | null = null;

	for (const message of messages) {
		if (message.role !== "agent") {
			continue;
		}
		for (const part of message.parts) {
			if (part.type !== "tool") {
				continue;
			}
			const milestone = workflowMilestoneOf(part, context);
			if (milestone === null) {
				continue;
			}
			context = {
				runId: milestone.runId ?? context.runId,
				step: milestone.step ?? context.step,
			};
			if (milestone.key === lastKey) {
				continue;
			}
			lastKey = milestone.key;
			milestones.set(part.id, milestone);
		}
	}

	return milestones;
}

/**
 * Extracts a workflow milestone from a single completed `splates workflow`
 * CLI tool invocation, or `null` for ordinary commands and incomplete/failed calls.
 */
export function workflowMilestoneOf(
	tool: Tool,
	context: WorkflowMilestoneContext = { runId: null, step: null },
): WorkflowMilestone | null {
	if (
		tool.status !== "completed" ||
		tool.parent !== null ||
		(tool.exitCode !== undefined && tool.exitCode !== 0)
	) {
		return null;
	}
	const command = tool.command ?? tool.title;
	if (!hasWorkflowSubcommand(command)) {
		return null;
	}
	const output = tool.output.replace(ANSI_ESCAPE, "").trim();
	if (output === "") {
		return null;
	}
	if (output.startsWith("{")) {
		const fromJson = parseJsonMilestone(output);
		if (fromJson !== null) {
			return fromJson;
		}
	}
	return parseTextMilestone(output, context);
}

/** Whether `command` runs a workflow transition or active-step inspection subcommand. */
function hasWorkflowSubcommand(command: string): boolean {
	SPLATES_WORKFLOW_COMMAND.lastIndex = 0;
	return SPLATES_WORKFLOW_COMMAND.test(command);
}

const EMPTY_MILESTONES: ReadonlyMap<string, WorkflowMilestone> = new Map();

/** `splates workflow <subcommand>` where a shell would run it. */
const SPLATES_WORKFLOW_COMMAND =
	/(?:^|[;&|(\n])\s*(?:[A-Z_][A-Z0-9_]*=(?:"(?:\\.|[^"\\])*"|'[^']*'|\S*)\s+)*(?:(?:nohup|exec)\s+|timeout\s+\S+\s+)*(?:(?:bunx|npx)\s+)?(?:\S*\/)?splates(?:@\S+)?\s+workflow\s+(start|next|pause|detour|current)(?=\s|$|[;&|)\n])/g;

/** ANSI SGR escape sequences stripped before parsing CLI stdout. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal ANSI color codes from CLI output
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;

const HEADER_LINE =
	/^Workflow run (\S+): (.+?) \[v\d+(?: \(one-off\))?\] \| status=(\w+)/m;
const ACTIVE_DETOUR_LINE = /^Active detour \((.+?)\) step (\d+)\/(\d+): (.+)$/m;
const ACTIVE_STEP_LINE =
	/^Active step (\d+)\/(\d+): (.+?)(?: \(round (\d+)\))?$/m;
const COMPLETED_LINE = /^Run (\S+) is completed\.$/m;
const PAUSED_LINE = /^paused workflow run (\S+)(?:\s+\((.+)\))?$/m;
const OUTLINE_STEP_LINE = /^ {2}\[([x >])\] (\d+)\. (.+)$/gm;

/** Parses `--json` output from `splates workflow start|next|detour|current|pause`. */
function parseJsonMilestone(output: string): WorkflowMilestone | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(output);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const record = parsed as Record<string, unknown>;
	if (isRunRecord(record.run)) {
		return milestoneFromActiveView(
			record.run,
			isStepRecord(record.activeStep) ? record.activeStep : null,
			isDetourRecord(record.activeDetour) ? record.activeDetour : null,
			isDetourStepRecord(record.activeDetourStep)
				? record.activeDetourStep
				: null,
		);
	}
	if (isRunRecord(record) && record.status === "paused") {
		const active = record.steps[record.currentStepIndex] ?? null;
		const step: WorkflowStepRef | null =
			active === null
				? null
				: {
						index: active.index,
						total: record.steps.length,
						title: active.title,
					};
		const label =
			step !== null
				? `Step ${step.index}/${step.total} · ${step.title} · Paused`
				: `Workflow paused · ${record.workflow ?? record.title}`;
		return {
			key: `${record.id}:pause:${step?.index ?? 0}`,
			kind: "pause",
			label,
			runId: record.id,
			step,
		};
	}
	return null;
}

/** Formats a milestone from a parsed `ActiveRunView` JSON payload. */
function milestoneFromActiveView(
	run: JsonRun,
	activeStep: JsonStep | null,
	activeDetour: JsonDetour | null,
	activeDetourStep: JsonDetourStep | null,
): WorkflowMilestone | null {
	const name = run.workflow ?? run.title;
	if (run.status === "completed") {
		return {
			key: `${run.id}:completed`,
			kind: "completed",
			label: `Workflow completed · ${name}`,
			runId: run.id,
			step: null,
		};
	}
	const total = run.steps.length;
	const stepRef: WorkflowStepRef | null =
		activeStep !== null
			? { index: activeStep.index, total, title: activeStep.title }
			: null;
	if (activeDetour !== null && activeDetourStep !== null) {
		const parentIndex =
			activeStep?.index ?? Math.min(run.currentStepIndex + 1, total);
		const detourTotal = activeDetour.steps.length;
		const prefix = total > 0 ? `Step ${parentIndex}/${total} · ` : "";
		return {
			key: `${run.id}:detour:${parentIndex}:${activeDetour.name}:${activeDetourStep.index}/${detourTotal}`,
			kind: "detour",
			label: `${prefix}Detour: ${activeDetour.name} (${activeDetourStep.index}/${detourTotal})`,
			runId: run.id,
			step: stepRef,
		};
	}
	if (activeStep !== null && total > 0) {
		if (run.status === "paused") {
			return {
				key: `${run.id}:pause:${activeStep.index}`,
				kind: "pause",
				label: `Step ${activeStep.index}/${total} · ${activeStep.title} · Paused`,
				runId: run.id,
				step: stepRef,
			};
		}
		if (activeStep.round > 1) {
			return {
				key: `${run.id}:round:${activeStep.index}:${activeStep.round}`,
				kind: "round",
				label: `Step ${activeStep.index}/${total} · ${activeStep.title} · Round ${activeStep.round}`,
				runId: run.id,
				step: stepRef,
			};
		}
		return {
			key: `${run.id}:step:${activeStep.index}`,
			kind: "step",
			label: `Step ${activeStep.index}/${total} · ${activeStep.title}`,
			runId: run.id,
			step: stepRef,
		};
	}
	return null;
}

/** Parses plain-text stdout from `formatActiveRunView` or `splates workflow pause`. */
function parseTextMilestone(
	output: string,
	context: WorkflowMilestoneContext,
): WorkflowMilestone | null {
	const paused = PAUSED_LINE.exec(output);
	if (paused !== null) {
		const runId = paused[1] ?? null;
		const matchingStep =
			context.step !== null &&
			(context.runId === null || runId === null || context.runId === runId)
				? context.step
				: null;
		const label =
			matchingStep !== null
				? `Step ${matchingStep.index}/${matchingStep.total} · ${matchingStep.title} · Paused`
				: "Workflow paused";
		return {
			key: `${runId ?? ""}:pause:${matchingStep?.index ?? 0}`,
			kind: "pause",
			label,
			runId,
			step: matchingStep,
		};
	}

	const header = HEADER_LINE.exec(output);
	const runId = header?.[1] ?? null;
	const title = header?.[2]?.trim() ?? null;
	const status = header?.[3] ?? null;

	const detour = ACTIVE_DETOUR_LINE.exec(output);
	if (detour !== null) {
		const detourName = detour[1]?.trim() ?? "";
		const detourIndex = Number(detour[2]);
		const detourTotal = Number(detour[3]);
		const outline = parseOutline(output);
		const parent = outline.active;
		const prefix =
			parent !== null && outline.total > 0
				? `Step ${parent.index}/${outline.total} · `
				: "";
		return {
			key: `${runId ?? ""}:detour:${parent?.index ?? 0}:${detourName}:${detourIndex}/${detourTotal}`,
			kind: "detour",
			label: `${prefix}Detour: ${detourName} (${detourIndex}/${detourTotal})`,
			runId,
			step:
				parent !== null && outline.total > 0
					? { index: parent.index, total: outline.total, title: parent.title }
					: null,
		};
	}

	const activeStep = ACTIVE_STEP_LINE.exec(output);
	if (activeStep !== null) {
		const index = Number(activeStep[1]);
		const total = Number(activeStep[2]);
		const stepTitle = activeStep[3]?.trim() ?? "";
		const round = activeStep[4] !== undefined ? Number(activeStep[4]) : 0;
		const stepRef: WorkflowStepRef = { index, total, title: stepTitle };
		if (status === "paused") {
			return {
				key: `${runId ?? ""}:pause:${index}`,
				kind: "pause",
				label: `Step ${index}/${total} · ${stepTitle} · Paused`,
				runId,
				step: stepRef,
			};
		}
		if (round > 1) {
			return {
				key: `${runId ?? ""}:round:${index}:${round}`,
				kind: "round",
				label: `Step ${index}/${total} · ${stepTitle} · Round ${round}`,
				runId,
				step: stepRef,
			};
		}
		return {
			key: `${runId ?? ""}:step:${index}`,
			kind: "step",
			label: `Step ${index}/${total} · ${stepTitle}`,
			runId,
			step: stepRef,
		};
	}

	const completed = COMPLETED_LINE.exec(output);
	if (status === "completed" || completed !== null) {
		const completedRunId = runId ?? completed?.[1] ?? null;
		return {
			key: `${completedRunId ?? ""}:completed`,
			kind: "completed",
			label:
				title !== null && title !== ""
					? `Workflow completed · ${title}`
					: "Workflow completed",
			runId: completedRunId,
			step: null,
		};
	}

	return null;
}

/** Reads the outline section in `formatActiveRunView` output for parent step context on detours. */
function parseOutline(output: string): {
	total: number;
	active: { index: number; title: string } | null;
} {
	let total = 0;
	let active: { index: number; title: string } | null = null;
	OUTLINE_STEP_LINE.lastIndex = 0;
	for (const match of output.matchAll(OUTLINE_STEP_LINE)) {
		total += 1;
		if (match[1] === ">") {
			const index = Number(match[2]);
			const rawTitle = (match[3] ?? "")
				.replace(/\s+-\s+.*$/, "")
				.replace(/\s+\[round \d+\]$/, "")
				.replace(/\s+\([^)]+\)$/, "")
				.trim();
			active = { index, title: rawTitle };
		}
	}
	return { total, active };
}

interface JsonStep {
	index: number;
	title: string;
	round: number;
}

interface JsonDetourStep {
	index: number;
}

interface JsonDetour {
	name: string;
	steps: JsonDetourStep[];
}

interface JsonRun {
	id: string;
	workflow: string | null;
	title: string;
	status: string;
	currentStepIndex: number;
	steps: JsonStep[];
}

function isStepRecord(value: unknown): value is JsonStep {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const step = value as Record<string, unknown>;
	return (
		typeof step.index === "number" &&
		typeof step.title === "string" &&
		typeof step.round === "number"
	);
}

function isDetourStepRecord(value: unknown): value is JsonDetourStep {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as Record<string, unknown>).index === "number"
	);
}

function isDetourRecord(value: unknown): value is JsonDetour {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const detour = value as Record<string, unknown>;
	return (
		typeof detour.name === "string" &&
		Array.isArray(detour.steps) &&
		detour.steps.every(isDetourStepRecord)
	);
}

function isRunRecord(value: unknown): value is JsonRun {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const run = value as Record<string, unknown>;
	return (
		typeof run.id === "string" &&
		(run.workflow === null || typeof run.workflow === "string") &&
		typeof run.title === "string" &&
		typeof run.status === "string" &&
		typeof run.currentStepIndex === "number" &&
		Array.isArray(run.steps) &&
		run.steps.every(isStepRecord)
	);
}
