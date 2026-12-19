import type { Resource } from "core/disposable";
import { UuidProvider } from "core/id";
import { Debouncer, Duration, SystemTimer, SystemWallClock } from "core/time";
import { launcherOf, launch as launchHere } from "../agents/process";
import {
	AutopickRoutes,
	contextOf,
	ExhaustedPlans,
	lifting,
	projectJudge,
	QueueAutopick,
	reserveHold,
} from "../autopick";
import type { TaskRecord } from "../board";
import { BoardRoutes, ElsewhereLinks, SignalTasks } from "../board";
import { ChangelogRoutes } from "../changelog";
import { loadConfig } from "../config";
import {
	ConversationRoutes,
	type ConversationState,
	JournalEvents,
	NoopConversations,
	SERVER_TOLD,
} from "../conversations";
import { CredRoutes, type ReapedCred } from "../creds";
import { fail } from "../exit";
import type { AgentPick } from "../models";
import { needs, taskNumberReference, waitsOnYou } from "../plans";
import {
	AgentChainStore,
	AgentQueueLedgerStore,
	AgentQueueRoutes,
	AgentQueueSettingsStore,
	QUEUE_SWEEP,
	QueueRunner,
} from "../queue";
import { Replicator } from "../replica";
import {
	type KeptRun,
	RigCommands,
	type RigPresets,
	RigRoutes,
	RigRuns,
	type RunTree,
} from "../rigs";
import {
	GitRunCheckouts,
	type OpenCheck,
	ShellStepProcesses,
	ShipChecks,
	ShipCommands,
	ShipComposer,
	ShipEngine,
	ShipFixes,
	ShipPlanRoutes,
	ShipRunRoutes,
} from "../ship";
import { BudgetRoutes } from "../stats";
import type { Details, FinishedTask } from "../tasks";
import { settleTaken, startDispatched, TaskRoutes } from "../tasks";
import { LocalMediaStore, UploadRoutes } from "../uploads";
import { LOCAL_WORKER, Machine, OsSensors } from "../workers";
import { WorkflowRoutes, WorkflowStore } from "../workflows";
import { Automations } from "./automations";
import { BusyRunWatch } from "./busy-run-watch";
import { ConflictWatch } from "./conflict-watch";
import { heldFor } from "./held";
import { isLocal } from "./host-gate";
import { MergeRoutes } from "./merge-routes";
import type { DevContext, Project, Served } from "./project-types";
import { ProjectWatch, SETTLE } from "./project-watch";
import { QuotaHandoffWatch } from "./quota-handoff-watch";
import { ShipFixFollowUp } from "./ship-fix-follow-up";

const wallClock = new SystemWallClock();

/**
 * Everything one project's page talks to: its records, its stream of
 * changes and its conversations, kept from the first request for it until
 * the server stops.
 */
export async function serveProject(
	project: Project,
	context: DevContext,
): Promise<Served> {
	const { service, format, storage, log, journal } = project;
	// Durable eval loops are gone; clearing what an older splates left behind
	// changes nothing when there is none, so no records format moves.
	await storage
		.collection("eval-loops")
		.clear()
		.catch((error: unknown) => log.error(String(error)));
	const watch = await ProjectWatch.start(project, context);
	const media = new LocalMediaStore(project.fs, `${project.dir}/media`, {
		maxUploadBytes: project.config.maxUploadBytes,
		capacity: project.config.mediaCapacity,
		retentionMs: project.config.mediaRetentionMs,
	});
	project.tasks.setMedia(media, project.fs);
	const conversations = context.conversationsFor(project);
	conversations?.setMedia(media);
	const listed = conversations ?? new NoopConversations();
	const slug = () => context.everywhere.slug(project.service.git.root);
	const conflicts = new ConflictWatch(project);
	await conflicts.start();
	// A task `splates add --agent` handed to an agent starts it, whether or
	// not a page listens, so its records are watched all along. One run at
	// a time, so none starts a task the run before it is starting.
	let handOffs: Resource | null = null;
	let queueRunner: QueueRunner | null = null;
	const agentSettings = new AgentQueueSettingsStore(
		storage.document("agent-queue.json"),
	);
	let unwatchRoom: (() => void) | null = null;
	let starting = Promise.resolve();
	const automations = new Automations(
		project,
		slug,
		async (name, payload) => {
			await context.raiseSignal?.(
				`${await slug()}/${name}`,
				"splates",
				payload,
			);
		},
		() => context.clockShelf?.(),
		() => context.url,
	);
	// Tasks that close on a signal subscribe to it, so a probe on it keeps
	// running, and end as merged when it fires.
	const signalTasks = new SignalTasks({
		tasks: project.tasks,
		raises: async () => (await context.signalTasks?.raises()) ?? {},
		subscribed: async (name) => context.signalTasks?.subscribed(name),
		unsubscribed: async (name) => context.signalTasks?.unsubscribed?.(name),
		log,
	});
	const replicator = context.replicas.of(project);
	let events: Resource | null = null;
	if (conversations !== null) {
		const machine = context.machine ?? new Machine(new OsSensors(project.fs));
		queueRunner = QueueRunner.watch({
			queued: () => project.tasks.stored(),
			settle: async () => {
				// A task whose worktree already finished leaves the board even if its
				// merge or remove process was interrupted before board cleanup ran.
				await settleTaken(project.tasks, service);
				// A blocker in another project that merged there lets its task go on.
				if (context.boards !== undefined) {
					await new ElsewhereLinks(project.tasks).settle(context.boards);
				}
			},
			tasks: async () => (await service.list()).map(({ task }) => task),
			picker: new QueueAutopick(project, conversations, { slug }),
			start: ({ task, queued, pick, prompt, held }) =>
				startQueuedTask(project, context.url, {
					task,
					number: queued.id,
					pick,
					prompt,
					held,
				}),
			held: heldFor(conversations, service, log),
			paused: () => context.paused(),
			...(context.slots === undefined
				? {}
				: {
						slots: {
							reason: () => context.slots?.reason() ?? null,
							report: (waiting: number) =>
								context.slots?.report(service.git.root, waiting),
						},
					}),
			reserve: async (queued) => {
				const { quotaReserve } = await agentSettings.read();
				const now = new Date(wallClock.now());
				const context = await contextOf(project, conversations, now);
				return reserveHold({
					reserve: quotaReserve,
					named: queued.assignee,
					rules: context.rules,
					runnable: context.runnable,
					limits: context.limits,
					now,
				});
			},
			log,
		});
		queueRunner.events.on("error", () => watch.tick());
		watch.setQueueError(() => queueRunner?.error() ?? null);
		const unwatch = context.onWorkerRoom(() => void queueRunner?.sweep());
		const stopRuns = BusyRunWatch.begin(project, conversations, machine);
		const stopQuotaHandoff = QuotaHandoffWatch.beginForProject(
			project,
			conversations,
			context.exhaustedPlans ?? new ExhaustedPlans(),
			slug,
		);
		unwatchRoom = () => {
			unwatch();
			stopRuns();
			stopQuotaHandoff();
		};
		events = await JournalEvents.follow({ journal, conversations, log });
		await automations.start(conversations, journal);
		conversations.url = context.url;
		conversations.lift = lifting(project, conversations, { slug });
		conversations.setJudge((who) => projectJudge(project, slug, who));
		const startAll = (): void => {
			starting = starting
				.then(() => startDispatched({ service, conversations, log }))
				.catch((error: unknown) => log.error(String(error)));
		};
		const handOff = (): void => {
			// A task gone moves the queue on.
			void signalTasks.sweep().then(() => queueRunner?.sweep());
			startAll();
		};
		const timer = new SystemTimer();
		const settled = new Debouncer(timer, SETTLE);
		// Again with the queue's sweep, for a task handed out while its
		// change went unseen or its start did not take.
		const sweeping = timer.setInterval(startAll, QUEUE_SWEEP);
		handOffs = sweeping;
		try {
			const watching = storage.watch("tasks");
			watching.events.on("changed", () => settled.call(handOff));
			handOffs = {
				dispose: () => {
					sweeping.dispose();
					watching.dispose();
					settled.cancel();
				},
			};
		} catch (error) {
			log.error(
				`splates server cannot watch ${service.git.root}'s tasks, so it starts a task handed to an agent only as it starts: ${String(error)}`,
			);
		}
		handOff();
	}

	const shipCommands = new ShipCommands(
		// Read from the main tree each time, so a ship command that lands on
		// the base shows without a restart; the start-up list stands when the
		// file cannot be read.
		async () => {
			try {
				return (await loadConfig(service.git.root)).ships ?? [];
			} catch (error) {
				log.error(
					`splates server could not reread ships from ${service.git.root}: ${String(error)}`,
				);
				return project.config.ships ?? [];
			}
		},
		project.ps,
		service.git.root,
	);
	const rigCommands = new RigCommands(
		// Read from the main tree each time, as the ship commands are.
		async () => {
			try {
				return (await loadConfig(service.git.root)).rigs ?? [];
			} catch {
				return project.config.rigs ?? [];
			}
		},
		project.ps,
		service.git.root,
	);
	const rigTrees = async (): Promise<RunTree[]> => [
		{ name: "main", path: service.git.root },
		...(await service.list())
			.filter((each) => each.exists)
			.map(({ task, path }) => ({ name: task, path })),
	];
	const rigRuns = new RigRuns({
		listing: () => rigRoutes.listing(),
		trees: rigTrees,
		// On the worker, whose stop ends everything a run started, and which
		// keeps a run going while this server restarts.
		launcher: context.shipLauncher ?? launcherOf(launchHere),
		kept: storage.document<KeptRun[]>("rig-runs.json"),
		slots: context.rigSlots,
		onSlotClaimed: context.onRigSlotClaimed,
		ps: project.ps,
		base: context.portsBase ?? null,
		get serverUrl() {
			return context.url;
		},
	});
	const resumedRigs = rigRuns
		.resume()
		.catch((error: unknown) =>
			log.error(
				`splates server could not take back the rig runs: ${String(error)}`,
			),
		);
	if (conversations !== null) {
		conversations.setAttachedRigPids(async () => {
			await resumedRigs;
			return (await conversations.list()).flatMap(({ state }) => {
				const pid = state.rig ? rigRuns.processOf(state.rig) : null;
				return pid === null ? [] : [pid];
			});
		});
	}
	const releaseRig = conversations?.events.on("rig-released", (rig) => {
		void resumedRigs
			.then(async () => {
				const others = await conversations.list();
				if (
					others.some(
						({ state }) =>
							state.rig?.id === rig.id && state.rig.startedAt === rig.startedAt,
					)
				) {
					return;
				}
				const run = rigRuns.list().find((each) => each.id === rig.id);
				if (
					run?.startedAt === rig.startedAt &&
					run.state !== "exited" &&
					run.state !== "stopping"
				) {
					rigRuns.stop(run.id);
				}
			})
			.catch((error: unknown) =>
				log.error(`could not release rig ${rig.id}: ${String(error)}`),
			);
	});
	const rigRoutes = new RigRoutes({
		commands: rigCommands,
		trees: rigTrees,
		presets: storage.document<RigPresets>("rig-presets.json"),
		runs: rigRuns,
		fs: project.fs,
		root: service.git.root,
	});
	const workflowStore =
		project.workflows ??
		new WorkflowStore(storage, {
			fs: project.fs,
			root: service.git.root,
			headCommit: () => project.git.head(service.git.root).catch(() => null),
		});
	const workflowRoutes = new WorkflowRoutes({
		workflows: workflowStore,
		announce: (event) => watch.announce("workflow", event),
		wakeConversation: async (conversationId, prompt) => {
			if (conversations === null) {
				return false;
			}
			const conversation = await conversations
				.find(conversationId)
				.catch(() => null);
			if (conversation === null || conversation.state.archived) {
				return false;
			}
			// Wake paused or idle conversations so the agent continues immediately.
			if (conversation.state.status === "running") {
				return false;
			}
			void conversation
				.prompt(prompt, [], undefined, { told: SERVER_TOLD })
				.catch((error: unknown) =>
					log.error(
						`waking conversation ${conversationId} for workflow step: ${String(error)}`,
					),
				);
			return true;
		},
	});
	let workflowWatch: Resource | null = null;
	try {
		const workflowTimer = new SystemTimer();
		const workflowSettle = new Debouncer(workflowTimer, SETTLE);
		const watchingWorkflows = storage.watch("workflows", { recursive: true });
		watchingWorkflows.events.on("changed", () => {
			workflowSettle.call(() => watch.announce("workflow", { kind: "sync" }));
		});
		workflowWatch = {
			dispose: () => {
				watchingWorkflows.dispose();
				workflowSettle.cancel();
			},
		};
	} catch (error) {
		log.error(
			`splates server cannot watch ${service.git.root}'s workflows: ${String(error)}`,
		);
	}
	const shipComposer = new ShipComposer(shipCommands);
	const shipEngine = new ShipEngine({
		storage,
		processes: new ShellStepProcesses(
			project.ps,
			service.git.root,
			context.shipLauncher,
			() => context.url,
		),
		// Each run's steps run on the commit it started on, in a checkout of
		// its own, so what lands on the base meanwhile ships with the next run.
		checkouts: new GitRunCheckouts(
			service.git,
			project.ps,
			project.fs,
			project.config.worktreeRoot,
			project.config.postCheckout,
		),
		clock: new SystemWallClock(),
		ids: new UuidProvider(),
		log,
	});
	// A page holds the project's stream already, so a run's changes ride on it.
	const runWatch = shipEngine.listen((id, state) =>
		watch.announce("ship", { id, state }),
	);
	// A ship a restart cut short carries on now, not once the page asks.
	void shipEngine
		.resume()
		.catch((error: unknown) =>
			log.error(`splates server could not resume its ships: ${String(error)}`),
		);

	const shipFixes = new ShipFixes(
		shipEngine,
		{
			add: async (subject, text) =>
				(await project.tasks.add(subject, null, { text })).id,
			start: async (task) => {
				if (conversations === null) {
					throw new Error("conversations are off");
				}
				const response = await new AutopickRoutes(
					project,
					conversations,
					watch,
					slug,
				).startAutopick(
					new Request("http://localhost/start", {
						method: "POST",
						body: JSON.stringify({ todo: task }),
					}),
				);
				const { id } = (await response.json()) as { id: string };
				const conversation = (await conversations.list()).find(
					(each) => each.state.id === id,
				);
				if (conversation === undefined) {
					throw new Error(`the conversation for task #${task} was not created`);
				}
				// A turn that ends with the task still on the board and untaken
				// means the agent gave up without saying so: ask it once to merge
				// or remove with a reason, then let the ship try the step itself.
				void new ShipFixFollowUp({
					untaken: async (id) =>
						(await project.tasks.stored()).some(
							(each) => each.id === id && each.takenBy === null,
						),
					abandoned: (id, note) => shipFixes.abandoned(id, note),
				})
					.run(conversation, task)
					.catch((error: unknown) => log.error(String(error)));
			},
			ended: async (task) => {
				if ((await project.tasks.stored()).some((each) => each.id === task)) {
					return null;
				}
				const finished = (await service.finished.list()).find((each) =>
					each.took.some((taken) => taken.id === task),
				);
				return finished?.ended ?? "removed";
			},
			landed: async (task) =>
				(await service.finished.list()).find(
					(each) =>
						each.ended === "merged" &&
						each.took.some((taken) => taken.id === task),
				)?.commit ?? null,
			takenBy: async (task) =>
				(await project.tasks.stored()).find((each) => each.id === task)
					?.takenBy ?? null,
		},
		log,
	);
	const openCheck = (each: TaskRecord, merged: FinishedTask[]): OpenCheck => ({
		id: each.id,
		subject: each.subject,
		takenBy: each.takenBy,
		change:
			each.stagingCheck?.commit ??
			merged.find((done) => done.task === each.from)?.commit ??
			null,
		deferredAt:
			each.deferred === undefined ? null : Date.parse(each.deferred.at),
	});
	const mergedTasks = async () =>
		(await service.finished.list()).filter((each) => each.ended === "merged");
	const shipChecks = new ShipChecks(
		shipEngine,
		{
			open: async (target) => {
				const merged = await mergedTasks();
				return (await project.tasks.stored())
					.filter((each) => each.stagingCheck?.target === target)
					.map((each) => openCheck(each, merged));
			},
			carries: (commit, change) => service.git.isAncestor(change, commit),
			take: async (task, ship) => {
				await project.tasks.takeForShip(task, ship);
			},
			start: async (task, run, prompt) => {
				if (conversations === null) {
					throw new Error("conversations are off");
				}
				const response = await new AutopickRoutes(
					project,
					conversations,
					watch,
					slug,
				).startAutopick(
					new Request("http://localhost/start", {
						method: "POST",
						// The run keeps showing the conversation once its check has left the board.
						body: JSON.stringify({ todo: task, ship: run }),
					}),
				);
				const { id } = (await response.json()) as { id: string };
				const conversation = (await conversations.list()).find(
					(each) => each.state.id === id,
				);
				if (conversation === undefined) {
					throw new Error(`the conversation for task #${task} was not created`);
				}
				await conversation.prompt(
					`${taskNumberReference(task)}\n\n${prompt}`,
					[],
				);
			},
			ended: async (task) => {
				const finished = (await service.finished.list()).find((each) =>
					each.took.some((taken) => taken.id === task),
				);
				// One taken off the board by hand, or as moot, no longer asks to be checked.
				return finished?.reason === "blocked" || finished?.reason === "redo"
					? "failed"
					: "passed";
			},
			find: async (task) => {
				const found = (await project.tasks.stored()).find(
					(each) => each.id === task,
				);
				return found === undefined
					? null
					: openCheck(found, await mergedTasks());
			},
		},
		() => wallClock.now(),
		log,
	);
	// A supervised run sends a step to an agent as soon as it fails.
	const superviseWatch = shipEngine.listen((_, state) =>
		shipFixes.changed(state),
	);
	// A fix that merged while the server was down retries its step now.
	void shipEngine.resume().then(() => shipFixes.settle());
	let fixWatch: Resource | null = null;
	try {
		const watching = storage.watch("tasks");
		watching.events.on("changed", () => void shipFixes.settle());
		fixWatch = watching;
	} catch (error) {
		log.error(
			`splates server cannot watch ${service.git.root}'s tasks, so a ship retries a fixed step only as it starts: ${String(error)}`,
		);
	}

	const raiseCredSignal = async (
		name: string,
		payload: unknown,
	): Promise<void> => {
		await context.raiseSignal?.(`${await slug()}/${name}`, "creds", payload);
	};
	const notifyCredsCleared = async (
		reaped: readonly ReapedCred[],
	): Promise<void> => {
		if (reaped.length === 0) {
			return;
		}
		for (const each of reaped) {
			await journal
				.record(
					"creds clear",
					null,
					async () => {},
					() => ({ name: each.name, scope: each.scope, reason: each.reason }),
				)
				.catch((error: unknown) => log.error(String(error)));
			await raiseCredSignal(`cred.cleared/${each.name}`, {
				name: each.name,
				scope: each.scope,
				reason: each.reason,
			}).catch((error: unknown) => log.error(String(error)));
		}
		watch.tick();
	};
	const credTimer = new SystemTimer();
	let reapingCreds = Promise.resolve();
	const sweepCreds = (reasonOverride?: "startup_sweep"): void => {
		reapingCreds = reapingCreds
			.then(async () => {
				const active = new Set((await service.list()).map(({ task }) => task));
				const reaped = await project.creds.reapExpired(active, {
					reasonOverride,
				});
				await notifyCredsCleared(reaped);
			})
			.catch((error: unknown) =>
				log.error(
					`splates server could not reap expired creds: ${String(error)}`,
				),
			);
	};
	// Reap expired creds before serving requests; announce signals after
	// serveProject returns so raising a signal cannot re-enter project startup.
	const startupReaped = await project.creds
		.reapExpired(new Set((await service.list()).map(({ task }) => task)), {
			reasonOverride: "startup_sweep",
		})
		.catch((error: unknown) => {
			log.error(
				`splates server could not reap expired creds: ${String(error)}`,
			);
			return [];
		});
	if (startupReaped.length > 0) {
		reapingCreds = Promise.resolve().then(() =>
			notifyCredsCleared(startupReaped),
		);
	}
	const credSweep = credTimer.setInterval(
		() => sweepCreds(),
		Duration.secs(30),
	);
	const finishedAbort = new AbortController();
	let sweepingFinished = Promise.resolve();
	const runFinishedSweep = (): void => {
		sweepingFinished = sweepingFinished
			.then(async () => {
				const result = await service.finished.sweep({
					signal: finishedAbort.signal,
				});
				if (
					result.migratedMedia > 0 ||
					result.archivedPlans > 0 ||
					result.prunedMedia > 0 ||
					result.compacted
				) {
					log.info(
						`finished retention: migrated ${result.migratedMedia} media folders, archived ${result.archivedPlans} plans, pruned ${result.prunedMedia} local media folders${result.compacted ? ", compacted database" : ""}`,
					);
				}
				const pruned = await media.prune();
				if (pruned.prunedStaging > 0 || pruned.prunedFiles > 0) {
					log.info(
						`media retention: pruned ${pruned.prunedFiles} local files (${(pruned.freedBytes / 1024 / 1024).toFixed(1)} MB) and ${pruned.prunedStaging} stale staged uploads`,
					);
				}
			})
			.catch((error: unknown) => {
				if (!finishedAbort.signal.aborted) {
					log.error(
						`splates server could not sweep finished records: ${String(error)}`,
					);
				}
			});
	};
	runFinishedSweep();
	const finishedSweep = credTimer.setInterval(
		() => runFinishedSweep(),
		Duration.mins(6 * 60),
	);

	const talks = new ConversationRoutes(
		project,
		conversations,
		context.everywhere,
		null,
		rigRuns,
		media,
	);
	const taskRoutes = new TaskRoutes(
		project,
		listed,
		watch,
		notifyCredsCleared,
		media,
	);
	const uploadRoutes = new UploadRoutes(media);
	return {
		...taskRoutes,
		...uploadRoutes,
		...new MergeRoutes(
			project,
			undefined,
			conversations,
			context.diagrams ?? null,
			notifyCredsCleared,
		),
		...new BoardRoutes(project, talks, watch, {
			boards: context.boards,
			root: service.git.root,
			media,
		}),
		quotaReserveHolds: async () =>
			Response.json(Object.fromEntries(queueRunner?.holds().entries() ?? [])),
		...new AgentQueueRoutes(
			project,
			listed,
			agentSettings,
			new AgentQueueLedgerStore(storage.document("agent-queue-counts.json")),
			new AgentChainStore(storage.document("agent-queue-chains.json")),
			() => new Set(queueRunner?.holds().keys() ?? []),
		),
		...new CredRoutes(project, watch, raiseCredSignal),
		...new BudgetRoutes(project),
		...automations.routes,
		...new ChangelogRoutes(project.fs, service.git.root),
		...new ShipPlanRoutes(shipCommands),
		...new ShipRunRoutes(shipEngine, shipComposer, shipFixes, shipChecks),
		listWorkflows: workflowRoutes.listWorkflows,
		getWorkflow: workflowRoutes.getWorkflow,
		listWorkflowVersions: workflowRoutes.listWorkflowVersions,
		diffWorkflowVersions: workflowRoutes.diffWorkflowVersions,
		listWorkflowNotes: workflowRoutes.listWorkflowNotes,
		addWorkflowNote: workflowRoutes.addWorkflowNote,
		listWorkflowRuns: workflowRoutes.listWorkflowRuns,
		listRuns: workflowRoutes.listRuns,
		startRun: workflowRoutes.startRun,
		getRun: workflowRoutes.getRun,
		completeRunStep: workflowRoutes.completeRunStep,
		promoteRun: workflowRoutes.promoteRun,
		rigs: rigRoutes.rigs,
		rigStart: rigRoutes.start,
		rigStop: rigRoutes.stop,
		rigRestart: rigRoutes.restart,
		rigLog: rigRoutes.log,
		rigLogo: rigRoutes.logo,
		rigPresets: rigRoutes.presets,
		sendToAgent: async (subject: string, text: string) => {
			if (conversations === null) {
				throw new Error("conversations are off");
			}
			const task = (await project.tasks.add(subject, null, { text })).id;
			const started = async () => {
				const response = await new AutopickRoutes(
					project,
					conversations,
					watch,
					slug,
				).startAutopick(
					new Request("http://localhost/start", {
						method: "POST",
						body: JSON.stringify({ todo: task }),
					}),
				);
				const { id } = (await response.json()) as { id: string };
				const conversation = (await conversations.list()).find(
					(each) => each.state.id === id,
				);
				if (conversation === undefined) {
					throw new Error(`the conversation for task #${task} was not created`);
				}
				await conversation.prompt(taskNumberReference(task), []);
			};
			void started().catch((error: unknown) =>
				log.error(`The task #${task} did not start: ${String(error)}`),
			);
			return task;
		},
		startShipTask: async (task: string, ship: string) => {
			if (conversations === null) {
				throw new Error("conversations are off");
			}
			if (
				(await conversations.list()).some(
					(each) => each.state.task === task && !each.state.archived,
				)
			) {
				return;
			}
			const response = await new AutopickRoutes(
				project,
				conversations,
				watch,
				slug,
			).startAutopick(
				new Request("http://localhost/start", {
					method: "POST",
					body: JSON.stringify({ task, ship }),
				}),
			);
			const state = (await response.json()) as { id: string };
			const conversation = (await conversations.list()).find(
				(each) => each.state.id === state.id,
			);
			if (conversation === undefined) {
				throw new Error("ship conversation was not created");
			}
			void conversation
				.prompt(
					`[SPLATES TASK ${task}]\n\nThis task belongs to a ship. Follow SPLATES.md; fix what breaks and merge, never bump further.`,
					[],
				)
				.catch((error: unknown) => log.error(String(error)));
		},
		...new AutopickRoutes(project, conversations, watch, slug),
		...talks,
		retryQueued: async (request) => {
			const raw = new URL(request.url).pathname.split("/")[3] ?? "";
			const id = Number(raw);
			if (!Number.isInteger(id) || id <= 0) {
				fail("usage", `'${raw}' is not a task id`, { number: raw });
			}
			await queueRunner?.retry(id);
			return new Response(null, { status: 204 });
		},
		root: service.git.root,
		journal,
		format,
		conversations,
		replica: async () =>
			replicator?.status() ?? (await Replicator.recorded(storage)),
		kept: async (name) =>
			(await project.creds.credentials.get(name)) !== undefined,
		refresh: watch.changed,
		signalFunctions: () => project.config.signals ?? {},
		expireSignal: (name, why) => automations.expireSignal(name, why),
		retireFamilies: (known) => automations.retireFamilies(known),
		signalRaised: async (name, by, payload) => {
			const fired = await automations.signalRaised(name, by, payload);
			await signalTasks.sweep();
			return fired;
		},
		probeFailed: async (name, reason) => {
			await signalTasks.stall(name, reason);
			watch.tick();
		},
		probeStarted: async (name) => {
			await signalTasks.unstall(name);
			watch.tick();
		},
		signalAutomations: async (name) =>
			(await automations.on(name)) + (await signalTasks.on(name)),
		signalAutomationList: async () => [
			...(await automations.onSignals()),
			...(await signalTasks.list()).map((each) => ({
				id: `task-${each.id}`,
				name: `#${each.id} ${each.subject}`,
				signal: each.signal,
				paused: false,
				task: each.id,
				...(each.stalled === undefined ? {} : { stalled: each.stalled }),
			})),
		],
		snapshot: async (request) =>
			Response.json({
				...(await watch.current()),
				local: isLocal(request.headers.get("host") ?? ""),
				platform: project.ps.platform,
			}),
		current: () => watch.current(),
		waiting: async () => {
			const { tasks, todos } = await watch.current();
			return waitingOn(
				tasks,
				((await conversations?.list()) ?? []).map(({ state }) => state),
				todos,
			);
		},
		shipStates: () => shipEngine.list(),
		needing: async () => {
			const { tasks, todos } = await watch.current();
			return {
				rows: needs({
					tasks,
					todos,
					conversations: ((await conversations?.list()) ?? []).map(
						({ state }) => state,
					),
				}),
				lanes: await project.tasks.laneNames(),
			};
		},
		lanes: () => project.tasks.laneNames(),
		portOwners: async () => ({
			worktrees: (await service.list())
				.filter((each) => each.exists)
				.map(({ task, path }) => ({ task, path, worker: LOCAL_WORKER })),
			agents: [
				...rigRuns.owners().map((each) => ({
					...each,
					worker: LOCAL_WORKER,
				})),
				...((await conversations?.list()) ?? []).flatMap(
					({ state, pid, handle }) =>
						state.task !== null && pid !== null
							? [
									{
										task: state.task,
										pid,
										worker: handle?.worker ?? LOCAL_WORKER,
									},
								]
							: [],
				),
			],
		}),
		rigProxyTargets: () => rigRuns.proxyTargets(),
		events: async () => watch.events(),
		listen: (heard) => {
			const board = watch.listen(() => heard.board());
			const unlisten = talks.listen(heard);
			return {
				dispose: () => {
					board.dispose();
					unlisten();
				},
			};
		},
		transcriber: () => context.transcriberFor(project, () => watch.tick()),
		detachWork: async () => {
			const rigs = await rigRuns.detach();
			const ships = await shipEngine.detachAsync();
			return rigs || ships;
		},
		async disposeAsync() {
			finishedAbort.abort();
			finishedSweep.dispose();
			await sweepingFinished;
			releaseRig?.();
			rigRuns.dispose();
			credSweep.dispose();
			await reapingCreds;
			await conflicts.disposeAsync();
			runWatch.dispose();
			superviseWatch.dispose();
			fixWatch?.dispose();
			await shipEngine.disposeAsync();
			watch.dispose();
			workflowWatch?.dispose();
			handOffs?.dispose();
			queueRunner?.dispose();
			unwatchRoom?.();
			automations.dispose();
			events?.dispose();
			// A run mid-start has launched an agent it has yet to record, which a
			// server starting next would launch again.
			await starting;
			await talks.disposeAsync();
		},
	};
}

/**
 * Adds the task the queue starts for queued task `number`, as `splates add
 * --task --agent` would, run as this splates so it is the same one:
 * `splates server` then starts its agent, holding a worker's slot. Throws
 * with what `add` said on a refusal.
 */
async function startQueuedTask(
	{ ps, service }: Project,
	url: string | null,
	{
		task,
		number,
		pick,
		prompt,
		held,
	}: {
		task: string;
		number: number;
		pick: AgentPick;
		prompt: string;
		held?: string;
	},
): Promise<void> {
	const { exitCode, stderr } = await ps.spawnCapture(
		[
			...ps.self,
			"add",
			task,
			"--task",
			String(number),
			"--agent",
			pick.agent,
			...(pick.model === undefined ? [] : ["--model", pick.model]),
			...(pick.effort === undefined ? [] : ["--effort", pick.effort]),
			"--prompt",
			prompt,
			...(held === undefined ? [] : ["--held", held]),
		],
		{
			cwd: service.git.root,
			env: url === null ? {} : { SPLATES_DEV: url },
			// Whatever agent started this server, the task is the queue's.
			unset: ["SPLATES_STARTED_BY", "SPLATES_CONVERSATION"],
		},
	);
	if (exitCode !== 0) {
		throw new Error(stderr.trim() || `splates add exited ${exitCode}`);
	}
}

export type {
	DevContext,
	DevMachine,
	Handler,
	Project,
	ProjectHeard,
	Served,
} from "./project-types";

/**
 * How many agents wait on the person, counted as the page's waiting line
 * counts them: only conversations, and questions only while unanswered.
 */
export function waitingOn(
	tasks: Details[],
	conversations: ConversationState[],
	todos?: readonly TaskRecord[],
): number {
	return needs({ tasks, conversations, todos }).filter(waitsOnYou).length;
}

/**
 * How many tasks wait on the person where no conversation is known, as for a
 * project not opened, whose conversations are not loaded.
 */
export function waitingTasks(tasks: Details[]): number {
	return needs({ tasks, conversations: [] }).filter(
		({ need }) => need.kind === "waiting",
	).length;
}
