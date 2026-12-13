import { color, type Logger } from "core/log";
import { fail } from "../exit";
import { table } from "../table";
import { formatActiveRunView, parseWorkflowMarkdown } from "./parse";
import type {
	InlineStepInput,
	WorkflowRun,
	WorkflowSummary,
	WorkflowVersion,
} from "./types";
import type { WorkflowStore } from "./workflow-store";

/**
 * CLI command handlers for `splates workflow`, formatting paginated listings,
 * diffs, notes, and fresh active-step Markdown views for stdout.
 */
export class WorkflowCommands {
	constructor(
		private readonly deps: {
			workflows: WorkflowStore;
			log: Logger;
		},
	) {}

	/** Lists checked-in workflow templates, or runs / `v0` one-offs when filtered. */
	async list(opts: WorkflowListCommandOptions = {}): Promise<void> {
		const { workflows, log } = this.deps;
		if (opts.oneOffs || opts.runs || opts.workflow !== undefined) {
			const page = await workflows.listRuns({
				oneOffsOnly: opts.oneOffs,
				workflow: opts.workflow,
				status: opts.live ? "live" : undefined,
				cursor: opts.cursor,
				limit: opts.limit,
			});
			if (opts.json) {
				log.info(JSON.stringify(page, null, "\t"));
				return;
			}
			this.printRunsTable(page.items, page.total, page.nextCursor);
			return;
		}

		const page = await workflows.listWorkflows({
			filter: opts.live ? "live" : "all",
			group: opts.group,
			cursor: opts.cursor,
			limit: opts.limit,
		});
		if (opts.json) {
			log.info(JSON.stringify(page, null, "\t"));
			return;
		}
		this.printWorkflowsTable(page.items, page.total, page.nextCursor);
	}

	/** Searches prior workflow runs and `v0` one-offs with cursor/limit pagination. */
	async search(
		query: string,
		opts: WorkflowSearchCommandOptions = {},
	): Promise<void> {
		const { workflows, log } = this.deps;
		const page = await workflows.searchRuns(query, {
			oneOffsOnly: opts.oneOffs,
			workflow: opts.workflow,
			status: opts.live ? "live" : undefined,
			cursor: opts.cursor,
			limit: opts.limit,
		});
		if (opts.json) {
			log.info(JSON.stringify(page, null, "\t"));
			return;
		}
		this.printRunsTable(page.items, page.total, page.nextCursor);
	}

	/** Shows either a single run by ID or a versioned workflow definition with notes and runs. */
	async show(
		target: string,
		opts: WorkflowShowCommandOptions = {},
	): Promise<void> {
		const { workflows, log } = this.deps;
		const run = await workflows.getRun(target);
		if (run !== null) {
			const view = await workflows.currentRun(run.id);
			if (opts.json) {
				log.info(JSON.stringify(view, null, "\t"));
				return;
			}
			log.info(formatActiveRunView(view));
			return;
		}

		const detail = await workflows.getWorkflow(target);
		if (detail === null) {
			fail("not_found", `no workflow or run '${target}'`, { target });
		}
		const versions = await workflows.listVersions(target, {
			cursor: opts.cursor,
			limit: opts.limit,
		});
		const focusedVersionNumber = opts.version ?? detail.summary.latestVersion;
		const focused =
			focusedVersionNumber > 0
				? await workflows.getVersion(target, focusedVersionNumber)
				: null;
		const diff =
			opts.diff !== undefined && focused !== null
				? await workflows.diffVersions(target, opts.diff, focused.version)
				: null;
		const notes = await workflows.listNotes(target, {
			version: opts.version,
			limit: opts.limit,
		});
		const runs = await workflows.listRuns({
			workflow: target,
			version: focused?.version,
			limit: opts.limit,
		});

		if (opts.json) {
			log.info(
				JSON.stringify(
					{
						workflow: detail.summary,
						focusedVersion: focused,
						diff,
						versions,
						notes,
						runs,
					},
					null,
					"\t",
				),
			);
			return;
		}

		const lines = formatWorkflowShow(
			detail.summary,
			focused,
			versions.items,
			notes.items,
			runs.items,
			diff,
		);
		if (versions.nextCursor !== null) {
			lines.push("", `more versions: --cursor ${versions.nextCursor}`);
		}
		log.info(lines.join("\n"));
	}

	/** Starts a run from a template, inline `v0` one-off steps, or `--from-run`, printing fresh step 1 Markdown. */
	async start(opts: WorkflowStartCommandOptions): Promise<void> {
		const { workflows, log } = this.deps;
		const inlineSteps =
			opts.steps !== undefined && opts.steps.length > 0
				? parseInlineSteps(opts.steps)
				: undefined;
		const view = await workflows.startRun({
			workflow: opts.workflow,
			fromRunId: opts.fromRunId,
			title: opts.title,
			description: opts.description,
			group: opts.group ?? null,
			steps: inlineSteps,
			owner: opts.owner,
			conversationId: opts.conversationId,
			task: opts.task,
			lane: opts.lane,
			versionSummary: opts.summary,
		});
		if (opts.json) {
			log.info(JSON.stringify(view, null, "\t"));
			return;
		}
		log.info(formatActiveRunView(view));
	}

	/** Prints the current outline, settled notes, and full fresh active-step Markdown for a run. */
	async current(opts: WorkflowCurrentCommandOptions = {}): Promise<void> {
		const { workflows, log } = this.deps;
		const runId = await this.resolveRunId(opts);
		const view = await workflows.currentRun(runId);
		if (opts.json) {
			log.info(JSON.stringify(view, null, "\t"));
			return;
		}
		log.info(formatActiveRunView(view));
	}

	/** Advances a step, loop round, or active detour step, printing fresh Markdown for what comes next. */
	async next(opts: WorkflowNextCommandOptions): Promise<void> {
		const { workflows, log } = this.deps;
		const runId = await this.resolveRunId({
			runId: opts.runId,
			conversationId: opts.conversationId ?? undefined,
			task: opts.task,
			lane: opts.lane,
		});
		const view = opts.externalDone
			? await workflows.completeExternalStep(runId, { note: opts.note })
			: await workflows.nextStep(runId, {
					owner: opts.owner,
					note: opts.note,
					done: opts.done,
					pause: opts.pause,
					pauseReason: opts.pauseReason,
					takeover: opts.takeover,
					conversationId: opts.conversationId,
				});
		if (opts.json) {
			log.info(JSON.stringify(view, null, "\t"));
			return;
		}
		log.info(formatActiveRunView(view));
	}

	/** Pauses a run and releases its single-owner lease for clean handoff or external waits. */
	async pause(opts: WorkflowPauseCommandOptions): Promise<void> {
		const { workflows, log } = this.deps;
		const runId = await this.resolveRunId(opts);
		const run = await workflows.pauseRun(runId, {
			owner: opts.owner,
			reason: opts.reason,
			takeover: opts.takeover,
		});
		if (opts.json) {
			log.info(JSON.stringify(run, null, "\t"));
			return;
		}
		const reason = run.pauseReason === null ? "" : ` (${run.pauseReason})`;
		log.info(`${color.yellow("paused")} workflow run ${run.id}${reason}`);
	}

	/** Starts a copy-by-value template or inline detour inside the active step and prints detour step 1. */
	async detour(opts: WorkflowDetourCommandOptions): Promise<void> {
		const { workflows, log } = this.deps;
		const runId = await this.resolveRunId({
			runId: opts.runId,
			conversationId: opts.conversationId ?? undefined,
			task: opts.task,
			lane: opts.lane,
		});
		const hasInlineSteps = opts.steps !== undefined && opts.steps.length > 0;
		const view = hasInlineSteps
			? await workflows.startDetour(runId, {
					owner: opts.owner,
					name: opts.target,
					steps: parseInlineSteps(opts.steps ?? []),
					takeover: opts.takeover,
					conversationId: opts.conversationId,
				})
			: opts.body !== undefined && opts.body !== ""
				? await workflows.startDetour(runId, {
						owner: opts.owner,
						name: opts.target,
						steps: [{ title: opts.target, body: opts.body }],
						takeover: opts.takeover,
						conversationId: opts.conversationId,
					})
				: await workflows.startDetour(runId, {
						owner: opts.owner,
						template: opts.target,
						takeover: opts.takeover,
						conversationId: opts.conversationId,
					});
		if (opts.json) {
			log.info(JSON.stringify(view, null, "\t"));
			return;
		}
		log.info(formatActiveRunView(view));
	}

	/** Records a workflow-level or version-level note. */
	async note(opts: WorkflowNoteCommandOptions): Promise<void> {
		const { workflows, log } = this.deps;
		const saved = await workflows.addNote({
			workflow: opts.workflow,
			version: opts.version,
			body: opts.body,
			author: opts.author,
			runId: opts.runId,
		});
		if (opts.json) {
			log.info(JSON.stringify(saved, null, "\t"));
			return;
		}
		const scope =
			saved.version === null
				? saved.workflow
				: `${saved.workflow}@v${saved.version}`;
		log.info(`${color.green("noted")} ${scope}: ${saved.body}`);
	}

	/** Links a child task to a workflow step without taking the run lease or mutating progress. */
	async linkTask(opts: WorkflowLinkTaskCommandOptions): Promise<void> {
		const { workflows, log } = this.deps;
		const run = await workflows.linkTask(opts.runId, {
			task: opts.task,
			step: opts.step,
			label: opts.label,
		});
		if (opts.json) {
			log.info(JSON.stringify(run, null, "\t"));
			return;
		}
		log.info(
			`${color.green("linked")} task ${opts.task} to workflow run ${run.id}`,
		);
	}

	/** Promotes a run into `.agents/workflows/<name>/` and records its initial version snapshot. */
	async promote(opts: WorkflowPromoteCommandOptions): Promise<void> {
		const { workflows, log } = this.deps;
		const result = await workflows.promoteRun(opts.runId, opts.name, {
			description: opts.description,
			group: opts.group,
			paths: opts.paths,
			summary: opts.summary,
			overwrite: opts.overwrite,
		});
		if (opts.json) {
			log.info(JSON.stringify(result, null, "\t"));
			return;
		}
		log.info(
			[
				`${color.green("promoted")} run ${result.run.id} to ${result.template.name} [v${result.version.version}]`,
				`  wrote ${result.template.workflowFile}`,
			].join("\n"),
		);
	}

	private async resolveRunId(opts: ResolveRunOptions): Promise<string> {
		if (opts.runId !== undefined && opts.runId !== "") {
			return opts.runId;
		}
		const active = await this.deps.workflows.findActiveRun({
			conversationId: opts.conversationId,
			task: opts.task,
			lane: opts.lane,
		});
		if (active === null) {
			fail(
				"not_found",
				"no active workflow run found here: pass a run ID or start one with `splates workflow start`",
			);
		}
		return active.id;
	}

	private printWorkflowsTable(
		items: WorkflowSummary[],
		total: number,
		nextCursor: string | null,
	): void {
		const { log } = this.deps;
		if (items.length === 0) {
			log.info(
				"no workflows found under .agents/workflows/: add a template or start a one-off with `splates workflow start --title <title> --step <step>`",
			);
			return;
		}
		const out = [
			table(
				["WORKFLOW", "VER", "STEPS", "LIVE", "NOTES", "GROUP", "DESCRIPTION"],
				items.map((item) => [
					item.name,
					item.latestVersion > 0 ? `v${item.latestVersion}` : "-",
					String(item.stepCount),
					item.liveRunCount > 0 ? String(item.liveRunCount) : "",
					item.noteCount > 0 ? String(item.noteCount) : "",
					item.group ?? "",
					item.description,
				]),
			),
		];
		if (nextCursor !== null) {
			out.push(
				`showing ${items.length} of ${total} (next: --cursor ${nextCursor})`,
			);
		}
		log.info(out.join("\n"));
	}

	private printRunsTable(
		runs: WorkflowRun[],
		total: number,
		nextCursor: string | null,
	): void {
		const { log } = this.deps;
		if (runs.length === 0) {
			log.info("no matching workflow runs");
			return;
		}
		const out = [
			table(
				["RUN", "WORKFLOW", "VER", "STATUS", "STEP", "OWNER", "TITLE"],
				runs.map((run) => [
					run.id,
					run.workflow ?? "one-off",
					`v${run.version}`,
					run.status,
					`${Math.min(run.currentStepIndex + 1, run.steps.length)}/${run.steps.length}`,
					run.owner?.id ?? "",
					run.title,
				]),
			),
		];
		if (nextCursor !== null) {
			out.push(
				`showing ${runs.length} of ${total} (next: --cursor ${nextCursor})`,
			);
		}
		log.info(out.join("\n"));
	}
}

/** Parses CLI `--step` entries into inline steps, reusing the marker/inline parser. */
function parseInlineSteps(rawSteps: string[]): InlineStepInput[] {
	const numbered = rawSteps
		.map((step, idx) => `${idx + 1}. ${step.trim()}`)
		.join("\n");
	const parsed = parseWorkflowMarkdown(numbered, "one-off");
	return parsed.steps.map((step) => ({
		title: step.title,
		markers: step.markers,
		body: step.body,
	}));
}

function formatWorkflowShow(
	summary: WorkflowSummary,
	focused: WorkflowVersion | null,
	versions: WorkflowVersion[],
	notes: { version: number | null; body: string; createdAt: string }[],
	runs: WorkflowRun[],
	diff: {
		fromVersion: number;
		toVersion: number;
		steps: { id: string; title: string; status: string }[];
	} | null,
): string[] {
	const lines = [
		`${color.bold(summary.name)} [v${summary.latestVersion}]${summary.group === null ? "" : ` (${summary.group})`}`,
	];
	if (summary.description !== "") {
		lines.push(`  ${summary.description}`);
	}
	if (summary.paths.length > 0) {
		lines.push(`  paths: ${summary.paths.join(", ")}`);
	}
	lines.push(
		`  versions: ${versions.map((ver) => `v${ver.version}`).join(", ") || "none"}`,
	);

	if (focused !== null) {
		const diffById = new Map(
			(diff?.steps ?? []).map((entry) => [entry.id, entry.status]),
		);
		lines.push("", `Steps (v${focused.version}):`);
		for (const step of focused.steps) {
			const markers =
				step.markers.length === 0 ? "" : ` (${step.markers.join(", ")})`;
			const status = diffById.get(step.id);
			const tag =
				status !== undefined && status !== "unchanged" ? ` [${status}]` : "";
			lines.push(`  ${step.index}. ${step.title}${markers}${tag}`);
		}
		if (diff !== null) {
			const removed = diff.steps.filter((each) => each.status === "removed");
			for (const gone of removed) {
				lines.push(`  - ${gone.title} [removed since v${diff.fromVersion}]`);
			}
		}
	}

	if (notes.length > 0) {
		lines.push("", "Notes:");
		for (const note of notes) {
			const tag = note.version === null ? "all" : `v${note.version}`;
			lines.push(`  - [${tag}] ${note.body}`);
		}
	}

	if (runs.length > 0) {
		lines.push("", "Runs:");
		for (const run of runs) {
			lines.push(
				`  - ${run.id} [v${run.version}] ${run.status} (${Math.min(run.currentStepIndex + 1, run.steps.length)}/${run.steps.length})`,
			);
		}
	}
	return lines;
}

interface WorkflowListCommandOptions {
	oneOffs?: boolean;
	runs?: boolean;
	live?: boolean;
	workflow?: string;
	group?: string;
	cursor?: string;
	limit?: number;
	json?: boolean;
}

interface WorkflowSearchCommandOptions {
	oneOffs?: boolean;
	live?: boolean;
	workflow?: string;
	cursor?: string;
	limit?: number;
	json?: boolean;
}

interface WorkflowShowCommandOptions {
	version?: number;
	diff?: number;
	cursor?: string;
	limit?: number;
	json?: boolean;
}

interface WorkflowStartCommandOptions {
	workflow?: string;
	fromRunId?: string;
	title?: string;
	description?: string;
	group?: string;
	steps?: string[];
	owner: string;
	conversationId?: string | null;
	task?: string | null;
	lane?: number | null;
	summary?: string;
	json?: boolean;
}

interface WorkflowCurrentCommandOptions {
	runId?: string;
	conversationId?: string;
	task?: string;
	lane?: number;
	json?: boolean;
}

interface WorkflowNextCommandOptions {
	runId?: string;
	owner: string;
	note?: string;
	done?: boolean;
	pause?: boolean;
	pauseReason?: string;
	externalDone?: boolean;
	takeover?: boolean;
	conversationId?: string | null;
	task?: string;
	lane?: number;
	json?: boolean;
}

interface WorkflowPauseCommandOptions {
	runId?: string;
	owner: string;
	reason?: string;
	takeover?: boolean;
	conversationId?: string;
	task?: string;
	lane?: number;
	json?: boolean;
}

interface WorkflowDetourCommandOptions {
	target: string;
	runId?: string;
	steps?: string[];
	body?: string;
	owner: string;
	takeover?: boolean;
	conversationId?: string | null;
	task?: string;
	lane?: number;
	json?: boolean;
}

interface WorkflowNoteCommandOptions {
	workflow: string;
	body: string;
	version?: number | null;
	author?: string | null;
	runId?: string | null;
	json?: boolean;
}

interface WorkflowLinkTaskCommandOptions {
	runId: string;
	task: string;
	step?: number | string;
	label?: string | null;
	json?: boolean;
}

interface WorkflowPromoteCommandOptions {
	runId: string;
	name: string;
	description?: string;
	group?: string | null;
	paths?: string[];
	summary?: string;
	overwrite?: boolean;
	json?: boolean;
}

interface ResolveRunOptions {
	runId?: string;
	conversationId?: string;
	task?: string;
	lane?: number;
}
