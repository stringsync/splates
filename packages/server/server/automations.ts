import type { Resource } from "core/disposable";
import { UuidProvider } from "core/id";
import { SystemWallClock, type WallClock } from "core/time";
import { startAutopick } from "../autopick";
import { type Conversations, SERVER_TOLD } from "../conversations";
import {
	type Automation,
	AutomationRoutes,
	type ClockShelf,
	type FireDeps,
	type Fired,
	fire,
	fireTaskEvent,
	fromHooks,
	type Hook,
	HookStore,
	migrateSchedules,
	RunStore,
	Scheduler,
	TASK_EVENTS,
	type TaskEvent,
	type TaskEventDeps,
	type TaskEventName,
	TaskSignals,
} from "../hooks";
import { type AgentPick, pickSettings } from "../models";
import { eventReference, scheduleReference, signalReference } from "../plans";
import type { Journal } from "../records";
import { dotted } from "../signals";
import { AgentCheckouts } from "./agent-checkouts";
import { AutomationCheckouts } from "./automation-checkouts";
import type { Project } from "./project";

const ids = new UuidProvider();

const wallClock = new SystemWallClock();

/**
 * One project's automations as `splates server` runs them: each on a task
 * event as the journal takes it, and each on a schedule as it comes due,
 * with the routes the Subscriptions tab reads and changes them through.
 */
export class Automations implements Resource {
	readonly routes: AutomationRoutes;
	readonly #project: Project;
	readonly #raise:
		| ((name: string, payload: unknown) => Promise<void>)
		| undefined;
	readonly #clocks: (() => ClockShelf | undefined) | undefined;
	readonly #serverUrl: (() => string | null) | undefined;
	readonly #clock: WallClock;
	readonly #slug: () => Promise<string>;
	readonly #store: HookStore;
	readonly #runs: RunStore;
	#signals: TaskSignals | null = null;
	#scheduler: Scheduler | null = null;
	#signalDeps: FireDeps | null = null;
	#taskDeps: TaskEventDeps | null = null;
	#watching: Resource | null = null;
	#agentCheckouts: AgentCheckouts | null = null;
	/**
	 * Where each run works: a detached checkout of trunk's tip, never the
	 * main tree, so what a hook does to tracked files cannot keep trunk from
	 * fast-forwarding.
	 */
	readonly #checkouts: AutomationCheckouts;

	constructor(
		project: Project,
		/** The project's slug, the prefix of its signals. */
		slug: () => Promise<string>,
		/** Raises `<project>.<name>` as a signal with `payload`. */
		raise?: (name: string, payload: unknown) => Promise<void>,
		/** Where clock schedules are kept, which saved every and cron automations move onto at start. */
		clocks?: () => ClockShelf | undefined,
		/** The running server's local URL, passed to shell hooks as `SPLATES_DEV`. */
		serverUrl?: () => string | null,
		/** Clock for timestamps and expiration checks; defaults to the system wall clock. */
		clock: WallClock = wallClock,
	) {
		this.#raise = raise;
		this.#clocks = clocks;
		this.#serverUrl = serverUrl;
		this.#clock = clock;
		this.#slug = slug;
		this.#project = project;
		this.#store = new HookStore(
			project.storage,
			() => project.config.signals ?? {},
		);
		this.#runs = new RunStore(project.storage);
		const { config, service, ps } = project;
		this.#checkouts = new AutomationCheckouts(
			service.git,
			ps,
			config.worktreeRoot,
			config.postCheckout,
			{ branch: config.trunk, remote: config.remote },
		);
		this.routes = new AutomationRoutes(
			this.#store,
			this.#runs,
			this.all,
			() => this.#scheduler?.look() ?? Promise.resolve(),
		);
	}

	/** Every automation: the person's, and the shell hooks the project checks in run after them. */
	readonly all = async (): Promise<Automation[]> => [
		...(await this.#store.read()),
		...fromHooks(
			Object.fromEntries(
				Object.entries(this.#project.config.on).map(([event, command]) => [
					event as TaskEventName,
					[{ kind: "run", command } satisfies Hook],
				]),
			),
			"config",
		),
	];

	/**
	 * Fires each automation of the person's, not paused, on signal `name`,
	 * once, with who raised it and the payload.
	 */
	async signalRaised(
		name: string,
		by: string,
		payload: unknown,
	): Promise<number> {
		const deps = this.#signalDeps;
		if (deps === null) {
			return 0;
		}
		const event = await this.#taskEventOf(name, by, payload);
		if (event !== null && this.#taskDeps !== null) {
			await fireTaskEvent(event, await this.all(), this.#taskDeps);
		}
		await this.expireOverdue();
		const matching = await this.#onSignal(name);
		for (const automation of matching) {
			await fire(automation, { signal: name, by, payload }, deps);
			// A one-time clock or one-shot signal hook fires once: its subscription is then over.
			if (
				(isOneTimeClock(name) || automation.once === true) &&
				automation.source === undefined
			) {
				await this.#store
					.finish(automation.id, new Date(this.#clock.now()).toISOString())
					.catch((error: unknown) => this.#project.log.error(String(error)));
			}
		}
		return matching.length;
	}

	/** Finishes any signal automation whose `expiresAt` has passed; how many finished. */
	async expireOverdue(): Promise<number> {
		const now = this.#clock.now();
		const nowIso = new Date(now).toISOString();
		let expired = 0;
		for (const automation of await this.#store.read()) {
			if (
				automation.source === undefined &&
				automation.finishedAt === undefined &&
				"signal" in automation.trigger &&
				automation.expiresAt !== undefined &&
				Date.parse(automation.expiresAt) <= now
			) {
				await this.#store
					.finish(automation.id, nowIso)
					.catch((error: unknown) => this.#project.log.error(String(error)));
				expired += 1;
			}
		}
		return expired;
	}

	/**
	 * The task event signal `name` is, when splates raised it for this
	 * project, as `Automations` raises each one; null for any other signal.
	 */
	async #taskEventOf(
		name: string,
		by: string,
		payload: unknown,
	): Promise<TaskEvent | null> {
		const slug = await this.#slug();
		const event = TASK_EVENTS.find(
			(each) => name === dotted(`${slug}/${each}`),
		);
		if (by !== "splates" || event === undefined) {
			return null;
		}
		const { numbers, task } = (payload ?? {}) as Partial<TaskEvent>;
		return {
			name: event,
			from: "",
			at: new Date(wallClock.now()).toISOString(),
			numbers: Array.isArray(numbers) ? numbers : [],
			task: typeof task === "string" ? task : null,
		};
	}

	/**
	 * Pauses the automations set on signal `name`, with a notice of `why`,
	 * when the signal is removed; one already finished stays finished.
	 */
	async expireSignal(name: string, why = "signal expired"): Promise<void> {
		for (const automation of await this.#store.read()) {
			if (
				"signal" in automation.trigger &&
				automation.trigger.signal === name &&
				automation.finishedAt === undefined
			) {
				await this.#store.pause(automation.id, true, `Source removed: ${why}`);
			}
		}
	}

	/**
	 * Pauses, with a notice, each automation on a call of a signal function
	 * that is not in `known`, as when the project stops declaring it; one
	 * already paused or finished is left alone.
	 */
	async retireFamilies(known: Record<string, unknown>): Promise<void> {
		for (const automation of await this.#store.read()) {
			if (
				automation.family !== undefined &&
				!(automation.family in known) &&
				automation.paused !== true &&
				automation.finishedAt === undefined
			) {
				await this.#store.pause(
					automation.id,
					true,
					"Source removed: this family is no longer declared",
				);
			}
		}
	}

	/** How many automations, not paused, are set on signal `name`. */
	async on(name: string): Promise<number> {
		return (await this.#onSignal(name)).length;
	}

	/** Every automation set on a signal, paused or not. */
	async onSignals(): Promise<
		{
			id: string;
			name: string | null;
			signal: string;
			paused: boolean;
			finished: boolean;
			notice?: string;
		}[]
	> {
		const now = this.#clock.now();
		const found = [];
		for (const {
			id,
			name,
			trigger,
			paused,
			notice,
			finishedAt,
			expiresAt,
		} of await this.all()) {
			if ("signal" in trigger) {
				const expired = expiresAt !== undefined && Date.parse(expiresAt) <= now;
				found.push({
					id,
					name: name ?? null,
					signal: trigger.signal,
					paused: paused === true,
					finished: finishedAt !== undefined || expired,
					...(notice === undefined ? {} : { notice }),
				});
			}
		}
		return found;
	}

	async #onSignal(name: string) {
		const now = this.#clock.now();
		return (await this.all()).filter(
			({ trigger, paused, finishedAt, expiresAt }) =>
				paused !== true &&
				finishedAt === undefined &&
				(expiresAt === undefined || Date.parse(expiresAt) > now) &&
				"signal" in trigger &&
				trigger.signal === name,
		);
	}

	/** Starts running them, catching up on what came while the server was down. */
	async start(conversations: Conversations, journal: Journal): Promise<void> {
		const { storage, tasks, log } = this.#project;
		const agentCheckouts = new AgentCheckouts(
			this.#checkouts,
			{
				events: conversations.events,
				live: async (id) => {
					const found = (await conversations.list()).find(
						(each) => each.id === id,
					);
					return found !== undefined && !found.state.archived;
				},
			},
			(error) =>
				log.error(`removing an automation's checkout: ${String(error)}`),
		);
		await agentCheckouts.start();
		this.#agentCheckouts = agentCheckouts;
		const fireDeps = this.#fireDeps(conversations, agentCheckouts);
		this.#signalDeps = fireDeps;
		this.#taskDeps = {
			...fireDeps,
			task: async (id) => {
				const task = (await tasks.stored()).find((each) => each.id === id);
				return task === undefined
					? null
					: { stage: task.stage, lane: task.lane };
			},
		};
		this.#signals = await TaskSignals.follow({
			journal,
			log,
			raise: async (event) => {
				// Task numbers and the started task's name; the same words as the event hooks hear.
				await this.#raise?.(event.name, {
					numbers: event.numbers,
					task: event.task,
				});
			},
		});
		const shelf = this.#clocks?.();
		if (shelf !== undefined) {
			await migrateSchedules(this.#store, this.#runs, shelf).catch(
				(error: unknown) =>
					log.error(`moving schedules to clocks: ${String(error)}`),
			);
		}
		this.#scheduler = await Scheduler.start({
			...fireDeps,
			automations: this.all,
			clock: this.#clock,
			sweep: async () => {
				await this.expireOverdue();
			},
		});
		// Asked to run from the command line, as `splates hook run`.
		try {
			const watching = storage.watch("");
			watching.events.on("changed", (changed) => {
				if (changed.endsWith("hooks.json")) {
					void this.#scheduler?.look();
				}
			});
			this.#watching = watching;
		} catch (error) {
			log.error(
				`splates server cannot watch the project's records, so a run asked for from the command line waits for its schedule: ${String(error)}`,
			);
		}
	}

	dispose(): void {
		this.#watching?.dispose();
		this.#agentCheckouts?.dispose();
		this.#signals?.dispose();
		this.#scheduler?.dispose();
	}

	/**
	 * How a hook runs here: a shell command in a checkout of its own, removed
	 * once it exits, or an agent started in one kept while its conversation is.
	 */
	#fireDeps(
		conversations: Conversations,
		agentCheckouts: AgentCheckouts,
	): FireDeps {
		const { ps, log } = this.#project;
		const begin = async (
			pick: AgentPick | null,
			prompt: string,
			{
				automation,
				automationName,
				words,
			}: {
				automation?: string;
				automationName?: string;
				/** What Autopick judges, for no `pick`: the hook's own prompt. */
				words?: string;
			},
		): Promise<void> => {
			const opts = {
				task: null,
				// Named for the conversation, so archiving it removes its checkout.
				cwd: (id: string) => agentCheckouts.ready(id),
				assigned: true,
				automatic: true,
				...(automation === undefined ? {} : { automation }),
			};
			const conversation =
				pick === null
					? await startAutopick({
							project: this.#project,
							conversations,
							slug: this.#slug,
							target: { words: words ?? prompt },
							start: (agent, { model, settings, picking }) =>
								conversations.start(agent, {
									...opts,
									model,
									settings,
									picking,
								}),
						})
					: await conversations.start(pick.agent, {
							...opts,
							model: pick.model,
							settings: pickSettings(
								pick.effort,
								(await conversations.settings())[pick.agent] ?? [],
							),
						});
			// Named after the automation by default; renaming it later still wins.
			if (automationName !== undefined && automationName.trim() !== "") {
				await conversation.rename(automationName);
			}
			void conversation
				.prompt(prompt, [], undefined, { told: SERVER_TOLD })
				.catch((error: unknown) =>
					log.error(`a hook's agent could not start: ${String(error)}`),
				);
		};
		return {
			runs: this.#runs,
			now: () => new Date(this.#clock.now()).toISOString(),
			log,
			actions: {
				run: async (command, fired, id, name) => {
					const url = this.#serverUrl?.() ?? null;
					const { exitCode, stderr } = await this.#checkouts.within(
						`run-${ids.next()}`,
						(cwd) =>
							ps.spawnCapture(["sh", "-c", command], {
								cwd,
								env: {
									...envOf(fired),
									SPLATES_HOOK: hookIdentity(id, name),
									...(url === null ? {} : { SPLATES_DEV: url }),
								},
								// A shell hook runs for the server, never under a conversation or rig it may have inherited.
								unset: ["SPLATES_CONVERSATION", "SPLATES_RIG"],
								...("signal" in fired
									? { stdin: JSON.stringify(fired.payload ?? null) }
									: {}),
							}),
					);
					if (exitCode !== 0) {
						throw new Error(
							stderr.trim() || `\`${command}\` exited ${exitCode}`,
						);
					}
				},
				agent: (hook, fired, id, name) =>
					begin(
						hook.agent === undefined ? null : { ...hook, agent: hook.agent },
						`${referenceOf(fired)}\n\n${hook.prompt}`,
						{
							automation: id,
							automationName: name,
							words: hook.prompt,
						},
					),
			},
		};
	}
}

/** What a shell hook is told of what set it off. */
function envOf(fired: Fired): Record<string, string> {
	if ("signal" in fired) {
		return {
			SPLATES_EVENT: "signal",
			SPLATES_SIGNAL: fired.signal,
			SPLATES_PAYLOAD: JSON.stringify(fired.payload ?? null),
			SPLATES_TASKS: "",
			SPLATES_TASK: "",
		};
	}
	if (!("event" in fired)) {
		return { SPLATES_EVENT: "schedule", SPLATES_TASKS: "", SPLATES_TASK: "" };
	}
	return {
		SPLATES_EVENT: fired.event.name,
		SPLATES_TASKS: fired.event.numbers.join(","),
		SPLATES_TASK: fired.event.task ?? "",
	};
}

/** The directive an agent hook's conversation opens with. */
function referenceOf(fired: Fired): string {
	return "signal" in fired
		? signalReference(fired.signal, fired.by, fired.payload)
		: "event" in fired
			? eventReference(fired.event.name, fired.event.numbers, fired.event.task)
			: scheduleReference(fired.schedule);
}

/** What `SPLATES_HOOK` names a shell hook as: its given name when set, else its id. */
function hookIdentity(id: string, name?: string): string {
	return name?.trim() || id;
}

/** Whether `signal` is a one-time clock, `clock.in(...)` or `clock.at(...)`, which fires once. */
function isOneTimeClock(signal: string): boolean {
	return /^(?:[^/]+\/)?clock\.(?:in|at)\(/.test(signal);
}
