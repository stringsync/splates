import { type IdProvider, UuidProvider } from "core/id";
import type { Fs, Lock } from "core/system";
import { SystemWallClock, type WallClock } from "core/time";
import { fail } from "../exit";
import type { Collection, Storage } from "../storage";
import { isValidWorkflowName, paginate } from "./parse";
import {
	advanceParentStep,
	buildInlineStepSpecs,
	claimRunOwner,
	findActiveDetour,
	instantiateRunSteps,
	matchesRunQuery,
	resolveTargetStep,
} from "./run-helpers";
import type {
	ActiveRunView,
	InlineStepInput,
	Page,
	PageOptions,
	WorkflowAttachment,
	WorkflowCatalogEntry,
	WorkflowDetail,
	WorkflowDetour,
	WorkflowDetourStep,
	WorkflowNote,
	WorkflowRun,
	WorkflowRunStatus,
	WorkflowStepSpec,
	WorkflowSummary,
	WorkflowTemplate,
	WorkflowVersion,
	WorkflowVersionDiff,
} from "./types";
import { WorkflowLoader } from "./workflow-loader";
import { readJsonEntries, WorkflowRegistry } from "./workflow-registry";

/**
 * Durable project-scoped store for checked-in workflow versions, notes,
 * single-owner runs, loop rounds, copy-by-value detours, and `v0` one-offs.
 */
export class WorkflowStore {
	private readonly runsCollection: Collection;
	private readonly lock: Lock;
	private readonly loader: WorkflowLoader;
	private readonly registry: WorkflowRegistry;
	private readonly clock: WallClock;
	private readonly ids: IdProvider;

	constructor(storage: Storage, deps: WorkflowStoreDeps) {
		const rootStorage = storage.within("workflows");
		this.runsCollection = rootStorage.collection("runs");
		this.lock = rootStorage.lock("workflows.lock");
		this.loader = new WorkflowLoader({ fs: deps.fs, root: deps.root });
		this.clock = deps.clock ?? new SystemWallClock();
		this.ids = deps.ids ?? new UuidProvider();
		this.registry = new WorkflowRegistry(rootStorage, {
			loader: this.loader,
			clock: this.clock,
			ids: this.ids,
			headCommit: deps.headCommit ?? (async () => null),
		});
	}

	/** Returns the compact catalog of checked-in templates for conversation startup prompts. */
	catalog(): Promise<WorkflowCatalogEntry[]> {
		return this.loader.catalog();
	}

	/** Syncs `.agents/workflows/<name>/` into storage, snapshotting `v(N+1)` on hash change. */
	syncWorkflow(
		name: string,
		opts: SyncWorkflowOptions = {},
	): Promise<WorkflowVersion | null> {
		return this.locked(() => this.registry.syncWorkflow(name, opts.summary));
	}

	/** Discovers and syncs every checked-in workflow directory under `.agents/workflows/`. */
	syncAll(): Promise<WorkflowVersion[]> {
		return this.locked(async () => {
			const templates = await this.loader.discover();
			const versions: WorkflowVersion[] = [];
			for (const template of templates) {
				versions.push(await this.registry.syncTemplate(template));
			}
			return versions;
		});
	}

	/** Lists known workflow definitions (auto-syncing on-disk templates) with cursor/limit pagination. */
	async listWorkflows(
		opts: ListWorkflowsOptions = {},
	): Promise<Page<WorkflowSummary>> {
		await this.syncAll();
		const index = await this.registry.readIndex();
		const onDisk = new Set(
			(await this.loader.discover()).map((template) => template.name),
		);
		const allRuns = await this.readAllRuns();
		const allNotes = await this.registry.readAllNotes();

		const summaries: WorkflowSummary[] = [];
		for (const record of Object.values(index.definitions)) {
			const latest = await this.registry.readVersion(
				record.name,
				record.latestVersion,
			);
			const runs = allRuns.filter((run) => run.workflow === record.name);
			const liveRunCount = runs.filter(
				(run) => run.status === "active" || run.status === "paused",
			).length;
			const noteCount = allNotes.filter(
				(note) => note.workflow === record.name,
			).length;
			summaries.push({
				name: record.name,
				description: record.description,
				paths: record.paths,
				group: record.group,
				latestVersion: record.latestVersion,
				stepCount: latest?.steps.length ?? 0,
				noteCount,
				runCount: runs.length,
				liveRunCount,
				updatedAt: record.updatedAt,
				onDisk: onDisk.has(record.name),
			});
		}

		const query = opts.query?.trim().toLowerCase() ?? "";
		const filtered = summaries
			.filter((item) => {
				if (opts.filter === "live" && item.liveRunCount === 0) {
					return false;
				}
				if (
					opts.group !== undefined &&
					opts.group !== "" &&
					item.group !== opts.group
				) {
					return false;
				}
				if (query !== "") {
					const haystack = [
						item.name,
						item.description,
						item.group ?? "",
						...item.paths,
					]
						.join(" ")
						.toLowerCase();
					if (!haystack.includes(query)) {
						return false;
					}
				}
				return true;
			})
			.sort((left, right) => left.name.localeCompare(right.name));

		return paginate(filtered, opts);
	}

	/** Loads a single workflow's summary and latest recorded version, or null when unknown. */
	async getWorkflow(name: string): Promise<WorkflowDetail | null> {
		if (!isValidWorkflowName(name)) {
			return null;
		}
		await this.syncWorkflow(name);
		const index = await this.registry.readIndex();
		const record = index.definitions[name];
		if (record === undefined) {
			return null;
		}
		const latest = await this.registry.readVersion(name, record.latestVersion);
		const allRuns = await this.readAllRuns();
		const allNotes = await this.registry.readAllNotes();
		const runs = allRuns.filter((run) => run.workflow === name);
		const liveRunCount = runs.filter(
			(run) => run.status === "active" || run.status === "paused",
		).length;
		const noteCount = allNotes.filter((note) => note.workflow === name).length;
		const template = await this.loader.load(name);
		return {
			summary: {
				name: record.name,
				description: record.description,
				paths: record.paths,
				group: record.group,
				latestVersion: record.latestVersion,
				stepCount: latest?.steps.length ?? 0,
				noteCount,
				runCount: runs.length,
				liveRunCount,
				updatedAt: record.updatedAt,
				onDisk: template !== null,
			},
			latestVersion: latest,
		};
	}

	/** Reads a recorded workflow version (`version` defaults to the latest version). */
	getVersion(
		workflow: string,
		version?: number,
	): Promise<WorkflowVersion | null> {
		return this.registry.getVersion(workflow, version);
	}

	/** Lists recorded versions of `workflow` newest-first with cursor/limit pagination. */
	listVersions(
		workflow: string,
		opts: PageOptions = {},
	): Promise<Page<WorkflowVersion>> {
		return this.registry.listVersions(workflow, opts);
	}

	/** Computes a step-level diff between two recorded versions of `workflow`. */
	diffVersions(
		workflow: string,
		fromVersion: number,
		toVersion: number,
	): Promise<WorkflowVersionDiff> {
		return this.registry.diffVersions(workflow, fromVersion, toVersion);
	}

	/** Records a note attached to `workflow` as a whole (`version: null`) or to a specific version. */
	addNote(input: AddNoteInput): Promise<WorkflowNote> {
		return this.locked(() => this.registry.addNote(input));
	}

	/** Lists notes for `workflow` newest-first, optionally filtered by version, with pagination. */
	listNotes(
		workflow: string,
		opts: ListNotesOptions = {},
	): Promise<Page<WorkflowNote>> {
		return this.registry.listNotes(workflow, opts);
	}

	/**
	 * Starts a new durable single-owner run from a checked-in workflow template,
	 * from inline one-off steps (`v0`), or cloned from an existing run (`--from-run`).
	 */
	async startRun(input: StartRunInput): Promise<ActiveRunView> {
		const ownerId = input.owner.trim();
		if (ownerId === "") {
			fail("usage", "a workflow run requires an owner");
		}
		return this.locked(async () => {
			const now = this.nowIso();
			let workflow: string | null = null;
			let title: string;
			let description: string;
			let versionNumber = 0;
			let versionHash: string | null = null;
			let group: string | null = input.group ?? null;
			let stepSpecs: WorkflowStepSpec[];
			let clonedFromRunId: string | null = null;

			if (input.workflow !== undefined && input.workflow !== "") {
				const version = await this.registry.syncWorkflow(
					input.workflow,
					input.versionSummary,
				);
				if (version === null) {
					fail(
						"not_found",
						`no workflow '${input.workflow}' found under .agents/workflows/${input.workflow}/WORKFLOW.md`,
						{ workflow: input.workflow },
					);
				}
				if (version.steps.length === 0) {
					fail(
						"usage",
						`workflow '${input.workflow}' defines no numbered steps in WORKFLOW.md`,
						{ workflow: input.workflow },
					);
				}
				workflow = version.workflow;
				title = input.title?.trim() || version.workflow;
				description = input.description?.trim() ?? version.description;
				versionNumber = version.version;
				versionHash = version.hash;
				group = input.group ?? version.group;
				stepSpecs = version.steps;
			} else if (input.fromRunId !== undefined && input.fromRunId !== "") {
				const prior = await this.requireRun(input.fromRunId);
				clonedFromRunId = prior.id;
				title = input.title?.trim() || prior.title;
				description = input.description?.trim() ?? prior.description;
				group = input.group ?? prior.group;
				stepSpecs = prior.steps.map((step) => ({
					index: step.index,
					id: step.id,
					title: step.title,
					markers: [...step.markers],
					file: null,
					inline: "",
					body: step.body,
				}));
			} else {
				const inlineSteps = input.steps ?? [];
				if (inlineSteps.length === 0) {
					fail(
						"usage",
						"specify a workflow template name, --from-run <id>, or at least one --step for a v0 one-off run",
					);
				}
				title = input.title?.trim() || "One-off workflow";
				description = input.description?.trim() ?? "";
				stepSpecs = buildInlineStepSpecs(inlineSteps);
			}

			const attachment: WorkflowAttachment = {
				conversationId: input.conversationId ?? null,
				task: input.task ?? null,
				lane: input.lane ?? null,
			};
			const run: WorkflowRun = {
				id: this.ids.next(),
				workflow,
				title,
				description,
				version: versionNumber,
				versionHash,
				group,
				status: "active",
				pauseReason: null,
				owner: {
					id: ownerId,
					conversationId: attachment.conversationId,
					acquiredAt: now,
				},
				attachment,
				currentStepIndex: 0,
				steps: instantiateRunSteps(stepSpecs, now),
				linkedConversations:
					attachment.conversationId !== null ? [attachment.conversationId] : [],
				clonedFromRunId,
				promotedToWorkflow: null,
				createdAt: now,
				updatedAt: now,
				completedAt: null,
			};
			await this.writeRun(run);
			return this.buildActiveRunView(run);
		});
	}

	/** Reads a run by ID, or returns null when absent. */
	getRun(runId: string): Promise<WorkflowRun | null> {
		return this.readRun(runId);
	}

	/** Returns the active outline and fresh active-step Markdown body for `runId`. */
	async currentRun(runId: string): Promise<ActiveRunView> {
		const run = await this.requireRun(runId);
		return this.buildActiveRunView(run);
	}

	/** Finds the most recently updated live run attached to a conversation, task, or lane. */
	async findActiveRun(filter: ActiveRunFilter): Promise<WorkflowRun | null> {
		const runs = (await this.readAllRuns())
			.filter((run) => {
				if (run.status !== "active" && run.status !== "paused") {
					return false;
				}
				if (
					filter.conversationId !== undefined &&
					run.attachment.conversationId !== filter.conversationId &&
					!run.linkedConversations.includes(filter.conversationId)
				) {
					return false;
				}
				if (filter.task !== undefined && run.attachment.task !== filter.task) {
					return false;
				}
				if (filter.lane !== undefined && run.attachment.lane !== filter.lane) {
					return false;
				}
				return true;
			})
			.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
		return runs[0] ?? null;
	}

	/** Lists workflow runs with flexible filters and cursor/limit pagination, newest-updated first. */
	async listRuns(opts: ListRunsOptions = {}): Promise<Page<WorkflowRun>> {
		const query = opts.query?.trim().toLowerCase() ?? "";
		const runs = (await this.readAllRuns())
			.filter((run) => {
				if (opts.oneOffsOnly && run.workflow !== null) {
					return false;
				}
				if (opts.workflow !== undefined && run.workflow !== opts.workflow) {
					return false;
				}
				if (opts.version !== undefined && run.version !== opts.version) {
					return false;
				}
				if (opts.status === "live") {
					if (run.status !== "active" && run.status !== "paused") {
						return false;
					}
				} else if (opts.status !== undefined && run.status !== opts.status) {
					return false;
				}
				if (
					opts.conversationId !== undefined &&
					run.attachment.conversationId !== opts.conversationId &&
					!run.linkedConversations.includes(opts.conversationId)
				) {
					return false;
				}
				if (opts.task !== undefined) {
					const linked = run.steps.some((step) =>
						step.linkedTasks.some((each) => each.task === opts.task),
					);
					if (run.attachment.task !== opts.task && !linked) {
						return false;
					}
				}
				if (opts.lane !== undefined && run.attachment.lane !== opts.lane) {
					return false;
				}
				if (query !== "" && !matchesRunQuery(run, query)) {
					return false;
				}
				return true;
			})
			.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
		return paginate(runs, opts);
	}

	/** Searches runs (templates and/or `v0` one-offs) by title, steps, notes, tasks, and conversations. */
	searchRuns(
		query: string,
		opts: Omit<ListRunsOptions, "query"> = {},
	): Promise<Page<WorkflowRun>> {
		return this.listRuns({ ...opts, query });
	}

	/**
	 * Acquires or resumes the single-owner lease on `runId`. Refuses if another
	 * active owner holds the lease unless `takeover` is explicitly requested.
	 */
	async acquireLease(
		runId: string,
		owner: string,
		opts: AcquireLeaseOptions = {},
	): Promise<WorkflowRun> {
		return this.locked(async () => {
			const run = await this.requireRun(runId);
			const now = this.nowIso();
			claimRunOwner(run, owner, now, opts);
			run.updatedAt = now;
			await this.writeRun(run);
			return run;
		});
	}

	/** Pauses `runId` and releases its single-owner lease for clean handoff or external waits. */
	async pauseRun(runId: string, opts: PauseRunOptions): Promise<WorkflowRun> {
		return this.locked(async () => {
			const run = await this.requireRun(runId);
			const now = this.nowIso();
			claimRunOwner(run, opts.owner, now, { takeover: opts.takeover });
			run.status = "paused";
			run.pauseReason = opts.reason?.trim() || null;
			run.owner = null;
			run.updatedAt = now;
			await this.writeRun(run);
			return run;
		});
	}

	/**
	 * Advances the active detour step, records a loop round, or settles the
	 * active step and enters the next one, enforcing single-owner lease rules.
	 */
	async nextStep(runId: string, input: NextStepInput): Promise<ActiveRunView> {
		return this.locked(async () => {
			const run = await this.requireRun(runId);
			const now = this.nowIso();
			claimRunOwner(run, input.owner, now, {
				conversationId: input.conversationId,
				takeover: input.takeover,
			});
			const step = run.steps[run.currentStepIndex];
			if (step === undefined) {
				fail("conflict", `workflow run '${runId}' has no active step`, {
					run: runId,
				});
			}

			const note = input.note?.trim() ?? "";
			const activeDetour = findActiveDetour(step);

			if (activeDetour !== null) {
				const detourStep = activeDetour.steps[activeDetour.currentStepIndex];
				if (detourStep !== undefined) {
					detourStep.status = "done";
					detourStep.note = note === "" ? null : note;
					detourStep.completedAt = now;
				}
				const nextDetourIndex = activeDetour.currentStepIndex + 1;
				if (nextDetourIndex < activeDetour.steps.length) {
					activeDetour.currentStepIndex = nextDetourIndex;
					const upcoming = activeDetour.steps[nextDetourIndex];
					if (upcoming !== undefined) {
						upcoming.status = "active";
					}
				} else {
					activeDetour.currentStepIndex = activeDetour.steps.length;
					activeDetour.status = "done";
					activeDetour.outcome = note === "" ? "completed" : note;
					activeDetour.completedAt = now;
				}
			} else if (step.markers.includes("loop") && input.done !== true) {
				const roundNumber = Math.max(1, step.round);
				step.rounds.push({
					round: roundNumber,
					note: note === "" ? `Round ${roundNumber} complete` : note,
					recordedAt: now,
				});
				step.round = roundNumber + 1;
			} else {
				advanceParentStep(run, step, note === "" ? null : note, now);
			}

			if (input.pause && run.status === "active") {
				run.status = "paused";
				run.pauseReason = input.pauseReason?.trim() || null;
				run.owner = null;
			}
			run.updatedAt = now;
			await this.writeRun(run);
			return this.buildActiveRunView(run);
		});
	}

	/**
	 * Marks an active `(external)` or `(user)` step done without requiring the
	 * agent's lease, used as a quiet escape hatch for off-repo human actions.
	 */
	async completeExternalStep(
		runId: string,
		opts: CompleteExternalStepOptions = {},
	): Promise<ActiveRunView> {
		return this.locked(async () => {
			const run = await this.requireRun(runId);
			if (run.status === "completed" || run.status === "cancelled") {
				fail("conflict", `workflow run '${runId}' is already ${run.status}`, {
					run: runId,
				});
			}
			const step = run.steps[run.currentStepIndex];
			if (step === undefined) {
				fail("conflict", `workflow run '${runId}' has no active step`, {
					run: runId,
				});
			}
			if (
				!step.markers.includes("external") &&
				!step.markers.includes("user")
			) {
				fail(
					"usage",
					`step ${step.index} (${step.title}) is not marked (external) or (user)`,
					{ run: runId, step: step.index },
				);
			}
			const now = this.nowIso();
			const note = opts.note?.trim() ?? "";
			advanceParentStep(run, step, note === "" ? null : note, now);
			if (run.status === "paused") {
				run.status = "active";
				run.pauseReason = null;
			}
			run.updatedAt = now;
			await this.writeRun(run);
			return this.buildActiveRunView(run);
		});
	}

	/**
	 * Opens a copy-by-value detour inside the active step of `runId` from either
	 * a checked-in template or inline steps, with zero foreign-key coupling.
	 */
	async startDetour(
		runId: string,
		input: StartDetourInput,
	): Promise<ActiveRunView> {
		return this.locked(async () => {
			const run = await this.requireRun(runId);
			const now = this.nowIso();
			claimRunOwner(run, input.owner, now, {
				conversationId: input.conversationId,
				takeover: input.takeover,
			});
			const step = run.steps[run.currentStepIndex];
			if (step === undefined) {
				fail("conflict", `workflow run '${runId}' has no active step`, {
					run: runId,
				});
			}
			if (findActiveDetour(step) !== null) {
				fail(
					"conflict",
					`step ${step.index} already has an active detour; finish it before starting another`,
					{ run: runId, step: step.index },
				);
			}

			let detourName: string;
			let source: "template" | "inline";
			let specs: WorkflowStepSpec[];

			if (input.template !== undefined && input.template !== "") {
				const loaded = await this.loader.load(input.template);
				if (loaded === null) {
					fail(
						"not_found",
						`no detour template '${input.template}' under .agents/workflows/${input.template}/WORKFLOW.md`,
						{ template: input.template },
					);
				}
				if (loaded.steps.length === 0) {
					fail(
						"usage",
						`detour template '${input.template}' defines no numbered steps`,
						{ template: input.template },
					);
				}
				detourName = input.name?.trim() || loaded.name;
				source = "template";
				specs = loaded.steps;
			} else {
				const inline = input.steps ?? [];
				if (inline.length === 0) {
					fail(
						"usage",
						"provide a detour template name or at least one --step for an inline detour",
					);
				}
				detourName = input.name?.trim() || "Detour";
				source = "inline";
				specs = buildInlineStepSpecs(inline);
			}

			const detourSteps: WorkflowDetourStep[] = specs.map((spec, idx) => ({
				index: idx + 1,
				id: spec.id,
				title: spec.title,
				markers: [...spec.markers],
				body: spec.body,
				status: idx === 0 ? "active" : "pending",
				note: null,
				completedAt: null,
			}));
			const detour: WorkflowDetour = {
				id: this.ids.next(),
				name: detourName,
				source,
				status: "active",
				currentStepIndex: 0,
				steps: detourSteps,
				outcome: null,
				startedAt: now,
				completedAt: null,
			};
			step.detours.push(detour);
			run.updatedAt = now;
			await this.writeRun(run);
			return this.buildActiveRunView(run);
		});
	}

	/**
	 * Links a child task to a workflow step without taking the run lease or
	 * mutating workflow progress.
	 */
	async linkTask(runId: string, input: LinkTaskInput): Promise<WorkflowRun> {
		const task = input.task.trim();
		if (task === "") {
			fail("usage", "task identifier cannot be empty");
		}
		return this.locked(async () => {
			const run = await this.requireRun(runId);
			const target = resolveTargetStep(run, input.step);
			if (target === null) {
				fail(
					"not_found",
					`step ${String(input.step)} not found in run '${runId}'`,
					{ run: runId },
				);
			}
			const existing = target.linkedTasks.find((each) => each.task === task);
			if (existing !== undefined) {
				if (input.label !== undefined) {
					existing.label = input.label;
				}
			} else {
				target.linkedTasks.push({
					task,
					label: input.label ?? null,
					linkedAt: this.nowIso(),
				});
			}
			run.updatedAt = this.nowIso();
			await this.writeRun(run);
			return run;
		});
	}

	/**
	 * Promotes a run (typically a `v0` one-off) into a checked-in
	 * `.agents/workflows/<name>/` template and records its initial version snapshot.
	 */
	async promoteRun(
		runId: string,
		name: string,
		opts: PromoteRunOptions = {},
	): Promise<{
		template: WorkflowTemplate;
		version: WorkflowVersion;
		run: WorkflowRun;
	}> {
		return this.locked(async () => {
			const run = await this.requireRun(runId);
			const template = await this.loader.writeTemplate(
				name,
				{
					description: opts.description ?? run.description,
					group: opts.group !== undefined ? opts.group : run.group,
					paths: opts.paths,
					steps: run.steps.map((step) => ({
						id: step.id,
						title: step.title,
						markers: step.markers,
						body: step.body,
					})),
				},
				{ overwrite: opts.overwrite },
			);
			const version = await this.registry.syncTemplate(
				template,
				opts.summary ?? `Promoted from run ${run.id}`,
			);
			run.promotedToWorkflow = template.name;
			run.updatedAt = this.nowIso();
			await this.writeRun(run);
			return { template, version, run };
		});
	}

	private async locked<T>(run: () => Promise<T>): Promise<T> {
		await this.lock.acquire();
		try {
			return await run();
		} finally {
			await this.lock.release();
		}
	}

	private nowIso(): string {
		return new Date(this.clock.now()).toISOString();
	}

	private async readRun(runId: string): Promise<WorkflowRun | null> {
		if (runId === "" || runId.includes("/")) {
			return null;
		}
		const raw = await this.runsCollection
			.read(`${runId}.json`)
			.catch(() => null);
		if (raw === null) {
			return null;
		}
		try {
			return JSON.parse(raw) as WorkflowRun;
		} catch {
			return null;
		}
	}

	private async requireRun(runId: string): Promise<WorkflowRun> {
		const run = await this.readRun(runId);
		if (run === null) {
			fail("not_found", `no workflow run '${runId}'`, { run: runId });
		}
		return run;
	}

	private async writeRun(run: WorkflowRun): Promise<void> {
		await this.runsCollection.write(
			`${run.id}.json`,
			JSON.stringify(run, null, "\t"),
		);
	}

	private readAllRuns(): Promise<WorkflowRun[]> {
		return readJsonEntries<WorkflowRun>(this.runsCollection, (file) =>
			file.endsWith(".json"),
		);
	}

	private async buildActiveRunView(run: WorkflowRun): Promise<ActiveRunView> {
		if (run.status === "completed" || run.status === "cancelled") {
			return {
				run,
				activeStep: null,
				activeDetour: null,
				activeDetourStep: null,
				activeBody: null,
			};
		}
		const activeStep = run.steps[run.currentStepIndex] ?? null;
		if (activeStep === null) {
			return {
				run,
				activeStep: null,
				activeDetour: null,
				activeDetourStep: null,
				activeBody: null,
			};
		}
		const activeDetour = findActiveDetour(activeStep);
		if (activeDetour !== null) {
			const activeDetourStep =
				activeDetour.steps[activeDetour.currentStepIndex] ?? null;
			return {
				run,
				activeStep,
				activeDetour,
				activeDetourStep,
				activeBody: activeDetourStep?.body ?? null,
			};
		}

		// Re-read fresh Markdown from disk when the template still matches the run's pinned hash;
		// otherwise keep the run pinned to its version snapshot body.
		let activeBody = activeStep.body;
		if (run.workflow !== null && run.version > 0) {
			const onDisk = await this.loader.load(run.workflow);
			if (onDisk !== null && onDisk.hash === run.versionHash) {
				activeBody = await this.loader.readFreshStepBody(
					run.workflow,
					activeStep,
				);
			}
		}
		return {
			run,
			activeStep,
			activeDetour: null,
			activeDetourStep: null,
			activeBody,
		};
	}
}

interface WorkflowStoreDeps {
	fs: Fs;
	root: string;
	clock?: WallClock;
	ids?: IdProvider;
	headCommit?: () => Promise<string | null>;
}

interface SyncWorkflowOptions {
	summary?: string;
}

interface ListWorkflowsOptions extends PageOptions {
	filter?: "all" | "live";
	group?: string;
	query?: string;
}

interface ActiveRunFilter {
	conversationId?: string;
	task?: string;
	lane?: number;
}

interface ListRunsOptions extends PageOptions {
	workflow?: string | null;
	version?: number;
	oneOffsOnly?: boolean;
	status?: WorkflowRunStatus | "live";
	conversationId?: string;
	task?: string;
	lane?: number;
	query?: string;
}

interface ListNotesOptions extends PageOptions {
	version?: number | null;
}

interface AddNoteInput {
	workflow: string;
	version?: number | null;
	body: string;
	author?: string | null;
	runId?: string | null;
}

interface StartRunInput {
	workflow?: string;
	fromRunId?: string;
	title?: string;
	description?: string;
	group?: string | null;
	steps?: InlineStepInput[];
	owner: string;
	conversationId?: string | null;
	task?: string | null;
	lane?: number | null;
	versionSummary?: string;
}

interface AcquireLeaseOptions {
	conversationId?: string | null;
	takeover?: boolean;
}

interface PauseRunOptions {
	owner: string;
	reason?: string;
	takeover?: boolean;
}

interface NextStepInput {
	owner: string;
	note?: string;
	done?: boolean;
	takeover?: boolean;
	pause?: boolean;
	pauseReason?: string;
	conversationId?: string | null;
}

interface CompleteExternalStepOptions {
	note?: string;
}

interface StartDetourInput {
	owner: string;
	template?: string;
	name?: string;
	steps?: InlineStepInput[];
	takeover?: boolean;
	conversationId?: string | null;
}

interface LinkTaskInput {
	task: string;
	label?: string | null;
	step?: number | string;
}

interface PromoteRunOptions {
	description?: string;
	group?: string | null;
	paths?: string[];
	overwrite?: boolean;
	summary?: string;
}
