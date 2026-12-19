import type {
	ActiveRunView,
	InlineStepInput,
	StepMarker,
	WorkflowRun,
	WorkflowSummary,
} from "@splates/server/workflows/browser";
import { SystemWallClock } from "core/time";
import {
	addWorkflowNote,
	diffWorkflowVersions,
	getWorkflow,
	listWorkflowNotes,
	listWorkflowRuns,
	listWorkflows,
	listWorkflowVersions,
	promoteWorkflowRun,
	startWorkflowRun,
} from "./api/workflows";
import {
	agentFor,
	autoModelChosen,
	NEW,
	startsAuto,
} from "./conversation-address";
import {
	promptConversation,
	startAutopick,
	startConversation,
} from "./conversation-api";
import type { ConversationFeed } from "./conversation-feed";

const wallClock = new SystemWallClock();

/** Hash address for the workflow detail view of `name`. */
export function workflowAddress(name: string): string {
	return `#workflows/${encodeURIComponent(name)}`;
}

/** Workflow slug parsed from `#workflows/<name>`, or null on the index. */
export function workflowNameIn(hash: string): string | null {
	const [, raw] = hash.match(/^#workflows\/(.+)$/) ?? [];
	if (raw === undefined || raw === "") {
		return null;
	}
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

/** Groups workflow summaries by `group` alphabetically, placing ungrouped items last. */
export function groupWorkflows(
	items: WorkflowSummary[],
): { group: string; items: WorkflowSummary[] }[] {
	const buckets = new Map<string, WorkflowSummary[]>();
	for (const item of items) {
		const key = item.group?.trim() ? item.group.trim() : "General";
		const list = buckets.get(key);
		if (list === undefined) {
			buckets.set(key, [item]);
		} else {
			list.push(item);
		}
	}
	return [...buckets.entries()]
		.sort(([left], [right]) => {
			if (left === "General") {
				return 1;
			}
			if (right === "General") {
				return -1;
			}
			return left.localeCompare(right);
		})
		.map(([group, grouped]) => ({ group, items: grouped }));
}

/** Compact relative time label such as `just now`, `14m ago`, `2d ago`. */
export function formatRelativeTime(
	iso: string,
	nowMs: number = wallClock.now(),
): string {
	const parsed = Date.parse(iso);
	if (Number.isNaN(parsed)) {
		return "";
	}
	const diffSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
	if (diffSeconds < 60) {
		return "just now";
	}
	const minutes = Math.floor(diffSeconds / 60);
	if (minutes < 60) {
		return `${minutes}m ago`;
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		return `${hours}h ago`;
	}
	const days = Math.floor(hours / 24);
	if (days < 30) {
		return `${days}d ago`;
	}
	const months = Math.floor(days / 30);
	if (months < 12) {
		return `${months}mo ago`;
	}
	return `${Math.floor(months / 12)}y ago`;
}

/** Pluralizes a simple count label (`1 step`, `5 steps`). */
export function pluralize(
	count: number,
	singular: string,
	plural = `${singular}s`,
): string {
	return `${count} ${count === 1 ? singular : plural}`;
}

/** Primary conversation ID associated with a workflow run, or null when unattached. */
export function runConversationId(run: WorkflowRun): string | null {
	return (
		run.attachment.conversationId ??
		run.owner?.conversationId ??
		run.linkedConversations[0] ??
		null
	);
}

/** Counts distinct conversations attached to or linked from a run. */
export function runChatCount(run: WorkflowRun): number {
	const ids = new Set<string>(run.linkedConversations);
	if (run.attachment.conversationId !== null) {
		ids.add(run.attachment.conversationId);
	}
	if (run.owner?.conversationId != null) {
		ids.add(run.owner.conversationId);
	}
	return ids.size;
}

/** Whether a run is currently waiting on an external/user step or explicitly paused. */
export function isRunWaiting(run: WorkflowRun): boolean {
	if (run.status === "paused") {
		return true;
	}
	if (run.status !== "active") {
		return false;
	}
	const activeStep = run.steps[run.currentStepIndex] ?? null;
	if (activeStep === null) {
		return false;
	}
	return (
		activeStep.markers.includes("external") ||
		activeStep.markers.includes("user")
	);
}

/** Human-readable status label for a workflow run. */
export function runStatusLabel(
	run: WorkflowRun,
): "Running" | "Paused" | "Waiting on you" | "Completed" | "Cancelled" {
	if (run.status === "completed") {
		return "Completed";
	}
	if (run.status === "cancelled") {
		return "Cancelled";
	}
	if (run.status === "paused") {
		return "Paused";
	}
	return isRunWaiting(run) ? "Waiting on you" : "Running";
}

/** Concise step progress summary such as `Step 2/4 · Film raw clips`. */
export function formatRunProgress(run: WorkflowRun): string {
	const total = run.steps.length;
	const activeStep = run.steps[run.currentStepIndex] ?? null;
	if (activeStep !== null) {
		return `Step ${activeStep.index}/${total} · ${activeStep.title}`;
	}
	return `Step ${Math.min(run.currentStepIndex + 1, total)}/${total}`;
}

/** Concise one-line subtitle for a workflow run card. */
export function formatRunSubtitle(
	run: WorkflowRun,
	nowMs: number = wallClock.now(),
): string {
	const chats = runChatCount(run);
	const chatText = chats > 0 ? pluralize(chats, "chat") : null;
	if (run.status === "completed" || run.status === "cancelled") {
		const statusLabel = runStatusLabel(run);
		const ago = formatRelativeTime(run.completedAt ?? run.updatedAt, nowMs);
		return [statusLabel, chatText, ago || null].filter(Boolean).join(" · ");
	}
	const total = run.steps.length;
	const activeStep = run.steps[run.currentStepIndex] ?? null;
	const stepPart =
		activeStep !== null
			? `Step ${activeStep.index}/${total} (${activeStep.title})`
			: `Step ${Math.min(run.currentStepIndex + 1, total)}/${total}`;
	const statePart = runStatusLabel(run);
	return [stepPart, statePart, chatText].filter(Boolean).join(" · ");
}

/** Parses multiline one-off step input, recognizing trailing `(external)`, `(user)`, `(loop)` markers. */
export function parseInlineSteps(raw: string): InlineStepInput[] {
	const steps: InlineStepInput[] = [];
	for (const line of raw.split("\n")) {
		const stripped = line.trim().replace(/^\d+[.)]\s*/, "");
		if (stripped === "") {
			continue;
		}
		const markers: StepMarker[] = [];
		const title = stripped
			.replace(/\((external|user|loop)\)/gi, (_, marker: string) => {
				const lower = marker.toLowerCase() as StepMarker;
				if (!markers.includes(lower)) {
					markers.push(lower);
				}
				return "";
			})
			.trim();
		if (title !== "") {
			steps.push(markers.length > 0 ? { title, markers } : { title });
		}
	}
	return steps;
}

/** Suggests a lowercase kebab-case workflow slug from a one-off run title. */
export function slugifyWorkflowName(title: string): string {
	return title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64);
}

/** Injectable workflow API surface used by the Workflows page and tests. */
export interface WorkflowsApi {
	listWorkflows: typeof listWorkflows;
	getWorkflow: typeof getWorkflow;
	listWorkflowVersions: typeof listWorkflowVersions;
	diffWorkflowVersions: typeof diffWorkflowVersions;
	listWorkflowNotes: typeof listWorkflowNotes;
	addWorkflowNote: typeof addWorkflowNote;
	listWorkflowRuns: typeof listWorkflowRuns;
	startWorkflowRun: typeof startWorkflowRun;
	promoteWorkflowRun: typeof promoteWorkflowRun;
}

/** Default HTTP-backed workflow API surface. */
export const DEFAULT_WORKFLOWS_API: WorkflowsApi = {
	listWorkflows,
	getWorkflow,
	listWorkflowVersions,
	diffWorkflowVersions,
	listWorkflowNotes,
	addWorkflowNote,
	listWorkflowRuns,
	startWorkflowRun,
	promoteWorkflowRun,
};

/**
 * Starts a workflow run and, when conversations are available, creates and kicks off
 * an attached agent conversation on the active step.
 */
export async function launchWorkflowRun(
	opts: LaunchWorkflowRunOptions,
): Promise<{ view: ActiveRunView; conversationId: string | null }> {
	const {
		feed,
		api = DEFAULT_WORKFLOWS_API,
		workflow,
		title,
		description,
		group,
		steps,
	} = opts;
	if (feed === null) {
		const view = await api.startWorkflowRun({
			workflow,
			title,
			description,
			group,
			steps,
		});
		return { view, conversationId: null };
	}
	const initialLabel = title?.trim() || workflow || "workflow run";
	const state = await (startsAuto(NEW)
		? startAutopick({ words: `Start workflow ${initialLabel}`, task: null })
		: startConversation(agentFor(NEW, feed.agents, feed.conversations), null, {
				autoPick: autoModelChosen(),
			}));
	feed.put(state);
	const view = await api.startWorkflowRun({
		workflow,
		title,
		description,
		group,
		steps,
		owner: `conversation:${state.id}`,
		conversationId: state.id,
	});
	const prompt = `Start workflow run \`${view.run.id}\` (${view.run.title}). Inspect the active step with \`splates workflow current --run ${view.run.id}\` and begin.`;
	const sending = feed.send(state.id, prompt);
	void promptConversation(state.id, prompt, [], false, sending.id)
		.then((answered) => feed.answered(state.id, sending, answered))
		.catch((error: unknown) => feed.refused(state.id, sending, error));
	return { view, conversationId: state.id };
}

/** Parameters for starting a workflow run and optionally creating an attached conversation. */
export interface LaunchWorkflowRunOptions {
	feed: ConversationFeed | null;
	api?: WorkflowsApi;
	workflow?: string;
	title?: string;
	description?: string;
	group?: string | null;
	steps?: InlineStepInput[];
}
