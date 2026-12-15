import type * as acp from "@agentclientprotocol/sdk";
import type { Resource } from "core/disposable";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { UuidProvider } from "core/id";
import { Duration } from "core/time";
import type { Agent, AgentProcess, ProcessHandle } from "../agents";
import { AgentConnection, endBackground, fold } from "../agents";
import {
	Artifacts,
	applyArtifact,
	type InlineMediaScanOptions,
} from "../artifacts";
import { extractConversationReplyDecisions } from "../decisions";
import { fail } from "../exit";
import { finishObservation } from "../models";
import {
	conversationHandOffReference,
	handOffReference,
	hasTerminalOutcome,
	need,
	overruleMatches,
	overruleOf,
	RECONNECT,
	stretches,
	taskReference,
	worktreeRemovedReference,
} from "../plans";
import type { SignalProbe, SignalRaise, SignalWait } from "../signals/types";
import type { Grant } from "../workers";
import { formatWorkflowCatalog, WorkflowLoader } from "../workflows";
import { answerWords } from "./answered";
import { put } from "./archive";
import { choose } from "./choice";
import { ConversationBackground } from "./conversation-background";
import { ConversationEvals } from "./conversation-evals";
import {
	type ConversationAttachment,
	ConversationFiles,
} from "./conversation-files";
import { ConversationLog, type Entry, type Live } from "./conversation-log";
import { ConversationMedia } from "./conversation-media";
import { ConversationSignals, type SignalAsk } from "./conversation-signals";
import { ConversationTurns, type PromptOptions } from "./conversation-turns";
import type {
	ConversationDeps,
	ConversationEvents,
	ConversationHost,
	Hold,
	Placement,
} from "./host";
import { LeftRunning } from "./left-running";
import { sent } from "./messages";
import { NoopHold } from "./noop-hold";
import { refuseStalePlanDecision } from "./plan-decision";
import { isQuotaError } from "./quota-exhausted";
import { AWAY, VISIT_KEPT } from "./reminder";
import {
	type Answer,
	type Ask,
	type Attached,
	type AutoHandoffFrom,
	type AutopickSet,
	applySlot,
	awaited,
	blank,
	type ConversationState,
	callerAfter,
	type Device,
	IDLE_STOP,
	type LiftReason,
	type Limit,
	lifted,
	type QueueSpot,
	type ReminderCard,
	runOn,
	SERVER_TOLD,
	type SlotEvent,
	type SlotFreeReason,
	switched,
	type Upload,
} from "./state";

/**
 * How many times in a row a conversation reconnects by itself before it
 * leaves the Reconnect button to the person.
 */
const RECONNECTS = 3;

/** How long it waits to reconnect, times the tries so far. */
const RECONNECT_WAIT = Duration.secs(2);

/**
 * How long to wait after leaving a worktree mid-turn before sweeping processes
 * left inside it, so the `splates merge` or `splates remove` that told us can
 * exit cleanly first.
 */
const LEAVE_SWEEP_WAIT = Duration.secs(2);

/** Fresh per-instance token generator for monotonic conversation revisions. */
const revisionIds = new UuidProvider();

/**
 * One conversation with one agent. Live, it holds the agent's process; read
 * back from its log, it is what was said, and resumes on the next prompt.
 */
export class Conversation
	implements Eventful<ConversationEvents>, Resource, ConversationHost
{
	private readonly dispatcher = new Dispatcher<ConversationEvents>();
	readonly events = this.dispatcher.events;

	private readonly files: ConversationFiles;
	private readonly media: ConversationMedia;
	/** The files its agent kept as its outputs, read and changed here. */
	readonly artifacts: Artifacts;
	private readonly connection: AgentConnection;
	private readonly turns: ConversationTurns;
	private readonly background: ConversationBackground;
	private readonly evals: ConversationEvals;
	/** The signals its agent waits on. */
	private readonly signals: ConversationSignals;
	/** What the agent left running past a turn, from its process tree. */
	private readonly leftRunning: LeftRunning;
	/** Under way while the agent starts or comes back, for a prompt to wait on. */
	opening: Promise<void> | null = null;
	/** One-shot planning hint settled by Autopick, consumed by the first prompt sent to the agent. */
	private pendingHint: string | null = null;
	/** Non-zero while `close` flushes and tears down the process, preventing `ended` races. */
	private closing = 0;
	/** Stops the agent once it has sat idle `IDLE_STOP`; null while it works. */
	private resting: Resource | null = null;
	/** When the page last said it shows this, closer than the log keeps it; null since a restart. */
	private lastVisit: string | null = null;
	/** The worktree left mid-turn: stop once the turn ends and sweep any leftover processes. */
	private leftWorktreeDir: string | null = null;
	/** Whether the task left this turn landed via merge, ready to archive once the turn ends. */
	private landedForArchive = false;
	/** Whether the task left this turn was deferred as blocked, ready to archive once the turn ends. */
	private deferredForArchive = false;
	/** Whether `finishArchiveAfterMerge` is already archiving this conversation. */
	private archivingAfterMerge = false;
	/** Sweeps leftover processes in a deleted worktree after leaving it mid-turn. */
	private sweeping: Resource | null = null;
	/** Says `[SPLATES RECONNECT]` once its wait is up; null while none is due. */
	private reconnecting: Resource | null = null;
	/** How many times in a row it has reconnected by itself. */
	private reconnects = 0;
	/** Let go of its process for a restart: nothing here ends it now. */
	private detached = false;
	/**
	 * Read back with what was said while it started still unheard, the
	 * server having gone down first: `sayUnsaid` starts it again to say it.
	 */
	private unsaid = false;
	/** The place its agent holds on a worker; null while it has none. */
	private grant: Grant | null = null;
	/** Takes its agent out of the queue for a place; null while it waits in none. */
	private placing: AbortController | null = null;
	/**
	 * Why its slot is to be freed once its agent stops, as a merge or a Done
	 * card says; null to tell from how it stops.
	 */
	private freeing: SlotFreeReason | "shutdown" | null = null;
	/** The person spoke to it while stopped, so its next slot re-engages it. */
	private reengaging = false;
	/**
	 * Lets a held one go, to open its agent, or not, once stopped; null
	 * while it is not held.
	 */
	private latch: ((go: boolean) => void) | null = null;
	/** The person set the model or effort since the last turn ended. */
	personChose = false;
	/**
	 * What its next prompt is to follow, for an agent taken off a worker
	 * while idle: its new session knows nothing of the task. Null for none.
	 */
	private carry: string | null = null;
	/**
	 * The question its agent was asking when a drain freed its place, kept
	 * on the page for the person to answer (`free`); null for none.
	 */
	private kept: Ask | null = null;
	/** Stops hearing of workers that start draining; null with no placer. */
	private readonly unlistenDrain: (() => void) | null;
	/** Earlier tasks this conversation moved off while they stayed open, oldest first. */
	private previousTasks: string[];
	/** Per-instance prefix and counter so revisions never collide across restarts. */
	private readonly revisionToken = revisionIds.next().slice(0, 8);
	private revisionSeq = 0;

	private constructor(
		readonly state: ConversationState,
		readonly log: ConversationLog,
		private readonly deps: ConversationDeps,
		/** What to run to resume it; null when its agent is no longer known. */
		private ran: Agent | null,
		/** Where it runs; null for a log too old to say. */
		private dir: string | null,
		{
			session = null,
			loading = false,
			picks = {},
			model = null,
			sessionCwd = dir,
			previousTasks = [],
			live = false,
		}: From = {},
	) {
		this.previousTasks = [...previousTasks];
		this.files = new ConversationFiles(deps.storage, state.id, {
			projects: deps.projects,
			home: deps.root,
			media: () => deps.media ?? null,
			fs: deps.fs,
		});
		this.media = new ConversationMedia(this, deps);
		this.artifacts = new Artifacts(deps.storage, state.id, {
			ids: deps.ids,
			limits: deps.artifacts,
			room: deps.room,
			now: () => this.now(),
			held: () => this.state.artifacts,
			record: async (change) => {
				this.log.write({ kind: "artifact", change });
				await this.log.flush();
				applyArtifact(this.state.artifacts, change);
				this.changed();
			},
		});
		this.connection = new AgentConnection(this, deps, {
			session,
			loading,
			picks,
			model,
			sessionCwd,
		});
		this.turns = new ConversationTurns(this, deps, this.connection, this.files);
		this.background = new ConversationBackground(this, deps, this.connection);
		this.evals = new ConversationEvals(this, deps, (text) =>
			this.prompt(text, [], undefined, { told: SERVER_TOLD }),
		);
		if (!live) {
			void this.evals.load().catch(() => {});
		}
		this.signals = new ConversationSignals(this, deps, (text) =>
			this.prompt(text, [], undefined, { told: SERVER_TOLD }),
		);
		this.signals.arm();
		this.leftRunning = new LeftRunning(this, deps, this.connection);
		this.unlistenDrain =
			deps.placer?.events.on("drain", (worker) => {
				if (this.grant?.worker === worker) {
					void (this.grant.replaces() ? this.moveOff() : this.free());
				}
			}) ?? null;
		this.bumpRevision();
	}

	/**
	 * A conversation as its log at `key` left it: stopped, whatever it was
	 * doing, unless its agent still runs on a worker, which the launcher
	 * takes back, and the conversation carries on where the log leaves off.
	 */
	static async read(
		key: string,
		agents: Agent[],
		deps: ConversationDeps,
	): Promise<Conversation | null> {
		const log = new ConversationLog(deps.storage.log<Entry>(key), deps.timer);
		const replayed = await log.replay();
		if (replayed === null) {
			return null;
		}
		const { state, session, cwd, picks, model, sessionCwd, previousTasks } =
			replayed;
		const agent = agents.find((each) => each.id === state.agent) ?? null;
		let taken: { process: AgentProcess; live: Live; hold: Hold } | null = null;
		if (replayed.live !== null) {
			const { live } = replayed;
			if (agent !== null) {
				taken = Conversation.takeBack(state, live, deps);
			}
			if (taken === null) {
				await log.stopped(replayed);
			}
		}
		const reattaching = taken !== null && agent !== null;
		const conversation = new Conversation(state, log, deps, agent, cwd, {
			session,
			picks,
			model,
			sessionCwd,
			previousTasks,
			live: reattaching,
		});
		// A turn cut short as it was read back carries on by itself, as one
		// whose process is lost while the server runs does.
		if (replayed.cut === true) {
			conversation.reconnect();
		}
		conversation.unsaid = replayed.unsaid === true && taken === null;
		// Its agent went with the last run, which kept no word of its slot.
		if (!reattaching && state.slots?.at(-1)?.kind === "slot-acquired") {
			conversation.slot({ kind: "slot-freed", reason: "stopped" });
		}
		if (taken !== null && agent !== null) {
			conversation.grant = taken.hold;
			void conversation.evals.follow().catch(() => {});
			conversation.connection.reattach(agent, taken.process, taken.live);
		}
		return conversation;
	}

	/**
	 * The agent `live` names, taken back on the worker it runs on, holding
	 * its place there; null when nothing here runs it any more, stopped as
	 * any dead process is.
	 */
	private static takeBack(
		state: ConversationState,
		live: Live,
		deps: ConversationDeps,
	): { process: AgentProcess; live: Live; hold: Hold } | null {
		let hold: Hold = new NoopHold(deps.launcher);
		try {
			hold =
				deps.placer?.hold(
					{
						id: state.id,
						task: state.task,
						agent: state.agent,
						automatic: spawned(state),
					},
					live.handle.worker,
				) ?? hold;
			const process = hold.resume(live.handle, live.held);
			return { process, live, hold };
		} catch {
			hold.dispose();
			return null;
		}
	}

	/** Starts `agent` in `cwd` and opens a session with it. */
	static async start(
		{
			settings = {},
			model,
			picking,
			...opening
		}: Opening & {
			/** Values to set, by setting id, once the session offers them. */
			settings?: Record<string, string>;
			/**
			 * The model to pick, by its value or name in the session's model
			 * setting, over what `settings` says. An unavailable choice fails.
			 */
			model?: string;
			/**
			 * What Autopick decides, once it has, to open on in place of
			 * `agent`, `settings` and `model`, which it shows meanwhile.
			 */
			picking?: Promise<Picked>;
		},
		deps: ConversationDeps,
	): Promise<Conversation> {
		const conversation = Conversation.begin(opening, deps, {
			picks: settings,
			model: model ?? null,
		});
		if (opening.scratch !== true) {
			const catalogHint = await loadWorkflowCatalogHint(deps, opening.cwd);
			if (catalogHint !== "") {
				conversation.addOpeningHint(catalogHint);
			}
		}
		if (picking !== undefined) {
			conversation.state.picking = true;
			conversation.opening = conversation.pick(picking, opening.cwd, {
				model,
				settings,
			});
			return conversation;
		}
		if (model !== undefined) {
			conversation.log.write({ kind: "model-request", model });
		}
		conversation.request(settings);
		if (opening.heldForTask === undefined) {
			conversation.opening = conversation.wake(opening.agent, opening.cwd, {
				first: true,
			});
		} else {
			conversation.hold();
		}
		return conversation;
	}

	/**
	 * Brings in `session`, one `agent` holds outside splates, such as from its
	 * CLI: loads it in `cwd`, writing what the agent replays of it to a new
	 * log, from which it resumes like any other.
	 */
	static async bring(
		{
			session,
			title,
			...opening
		}: Opening & {
			session: string;
			/** What the agent listed it as, until the replay says otherwise. */
			title: string | null;
		},
		deps: ConversationDeps,
	): Promise<Conversation> {
		const conversation = Conversation.begin(opening, deps, {
			session,
			loading: true,
		});
		conversation.log.write({ kind: "session", session });
		if (title !== null) {
			const update: acp.SessionUpdate = {
				sessionUpdate: "session_info_update",
				title,
			};
			conversation.log.write({ kind: "update", update });
			fold(conversation.state, update);
		}
		conversation.opening = conversation.wake(opening.agent, opening.cwd);
		return conversation;
	}

	/** A new conversation with `agent` in `cwd`, its log begun, not yet opened. */
	private static begin(
		{
			id,
			agent,
			task,
			base = null,
			caller = null,
			cwd,
			scratch = false,
			assigned = false,
			startedBy = null,
			automatic = false,
			skill = null,
			heldForTask,
			queuedTask,
			title = null,
			automation,
			ship,
			handedOffFrom,
			handoffChain,
		}: Opening,
		deps: ConversationDeps,
		from: From,
	): Conversation {
		const log = new ConversationLog(
			deps.storage.log<Entry>(`${id}.jsonl`),
			deps.timer,
		);
		const createdAt = new Date(deps.clock.now()).toISOString();
		const state = blank(
			id,
			agent.id,
			task,
			createdAt,
			base,
			caller,
			assigned,
			startedBy,
			scratch,
		);
		state.skill = skill;
		state.automatic = automatic;
		state.heldForTask = heldForTask ?? null;
		state.queuedTask = queuedTask ?? null;
		state.title = title;
		if (automation !== undefined) {
			state.automation = automation;
		}
		if (ship !== undefined) {
			state.ship = ship;
		}
		if (handedOffFrom !== undefined) {
			state.handedOffFrom = { ...handedOffFrom };
		}
		if (handoffChain !== undefined && handoffChain.length > 0) {
			state.handoffChain = [...handoffChain];
		}
		const conversation = new Conversation(state, log, deps, agent, cwd, from);
		log.write({
			kind: "start",
			id,
			agent: agent.id,
			task,
			cwd,
			...(scratch ? { scratch: true as const } : {}),
			base,
			caller,
			createdAt,
			...(assigned ? { assigned } : {}),
			...(startedBy === null ? {} : { startedBy }),
			...(automatic ? { automatic } : {}),
			...(skill === null ? {} : { skill }),
			...(heldForTask === undefined ? {} : { heldForTask }),
			...(queuedTask === undefined ? {} : { queuedTask }),
			...(automation === undefined ? {} : { automation }),
			...(ship === undefined ? {} : { ship }),
			...(handedOffFrom === undefined
				? {}
				: { handedOffFrom: { ...handedOffFrom } }),
			...(handoffChain !== undefined && handoffChain.length > 0
				? { handoffChain: [...handoffChain] }
				: {}),
		});
		if (title !== null) {
			const update: acp.SessionUpdate = {
				sessionUpdate: "session_info_update",
				title,
			};
			log.write({ kind: "update", update });
		}
		return conversation;
	}

	get id(): string {
		return this.state.id;
	}

	/** What runs it; null when its agent is no longer known. */
	get agent(): Agent | null {
		return this.ran;
	}

	/** Whether the agent takes images, as it said connecting; null while not connected. */
	get sees(): boolean | null {
		return this.connection.connected ? this.connection.sees : null;
	}

	/** The agent's pid while it runs, for the commands it left running. */
	get pid(): number | null {
		return this.connection.pid;
	}

	/**
	 * The handle for reattaching after a server restart, or null when
	 * this process cannot survive a restart.
	 */
	get handle(): ProcessHandle | null {
		return this.connection.handle;
	}

	/** The agent's session, once it has opened one. */
	get sessionId(): string | null {
		return this.connection.sessionId;
	}

	/** Where it runs; null for a log too old to say. */
	get cwd(): string | null {
		return this.dir;
	}

	/**
	 * When it was archived, or when it started for a log too old to say; null
	 * while it is not archived.
	 */
	get archivedSince(): string | null {
		return this.state.archived
			? (this.state.archivedAt ?? this.state.createdAt)
			: null;
	}

	/** Whether a checkpoint has ended and nothing has been said since. */
	get stoppedByCheckpoint(): boolean {
		return this.turns.stoppedByCheckpoint;
	}

	now(): string {
		return new Date(this.deps.clock.now()).toISOString();
	}

	/** Says `text` to the agent, with `files` (see `ConversationTurns`). */
	async prompt(
		text: string,
		files: Upload[] = [],
		from?: Device,
		opts: PromptOptions = {},
	): Promise<void> {
		if (
			opts.told === undefined &&
			(this.state.status === "stopped" || this.state.status === "failed")
		) {
			this.reengaging = true;
		}
		// Only the person's own message (typed or sent by the page) decides a
		// plan, so only theirs is checked against the latest one.
		if (opts.person === true && opts.told === undefined) {
			refuseStalePlanDecision(text, this.state);
			this.captureReplyDecisions(text);
		}
		// Any new user message cancels open waits silently so orphaned probes stop
		// right away; server-sent directives and `splates tell` leave them alone.
		if (
			opts.told === undefined &&
			!isServerDirective(text) &&
			(text.trim() !== "" || files.length > 0)
		) {
			this.cancelWaitingSignals();
		}
		if (opts.person === true && opts.told === undefined) {
			if (opts.archiveAfterMerge === true) {
				const wasArmed = this.state.archiveAfterMerge === true;
				this.landedForArchive = false;
				if (!wasArmed) {
					this.setArchiveAfterMerge(true);
				}
				try {
					await this.say(text, files, from, opts);
					return;
				} catch (error) {
					if (!wasArmed) {
						this.setArchiveAfterMerge(false);
					}
					throw error;
				}
			}
		}
		return this.say(text, files, from, opts);
	}

	/** Records any question, plan, or overrule decisions in `text` into the permanent prior-art index. */
	private captureReplyDecisions(text: string): void {
		const recorder = this.deps.decisions;
		const isOverrule = overruleOf(text) !== null;
		const project = this.deps.root ?? this.cwd ?? "general";
		const at = this.now();

		if (isOverrule) {
			for (let i = this.state.messages.length - 1; i >= 0; i -= 1) {
				const message = this.state.messages[i];
				if (message?.role !== "agent") {
					continue;
				}
				const agentText = message.parts
					.map((part) => (part.type === "text" ? part.text : ""))
					.join("\n")
					.trim();
				if (agentText === "") {
					continue;
				}
				const matchedCards = stretches(agentText).flatMap((part) =>
					part.type === "decided" && overruleMatches(part.decided, text)
						? [part.decided]
						: [],
				);
				if (matchedCards.length === 0) {
					continue;
				}
				if (recorder !== null && recorder !== undefined) {
					try {
						const extracted = extractConversationReplyDecisions({
							conversationId: this.id,
							project,
							task: this.state.task,
							at,
							agentText,
							userText: text,
							messageIndex: this.state.messages.length,
						});
						if (extracted.length > 0) {
							recorder.record(extracted);
						}
					} catch (error) {
						this.deps.log?.error(
							`could not record decisions for ${this.id}: ${messageOf(error)}`,
						);
					}
				}
				if (this.deps.outcomes !== null && this.deps.outcomes !== undefined) {
					for (const card of matchedCards) {
						const cardKey = `${i}:${card.title.toLowerCase()}`;
						void this.deps.outcomes
							.recordOverrule({
								project,
								conversation: this.id,
								cardKey,
								at,
							})
							.catch((error) => {
								this.deps.log?.error(
									`could not record decision overrule for ${this.id}: ${messageOf(error)}`,
								);
							});
					}
				}
				return;
			}
			return;
		}

		if (recorder === null || recorder === undefined) {
			return;
		}
		const previous = this.state.messages.findLast(
			(message) => message.role === "agent",
		);
		if (previous === undefined) {
			return;
		}
		const agentText = previous.parts
			.map((part) => (part.type === "text" ? part.text : ""))
			.join("\n")
			.trim();
		if (agentText === "") {
			return;
		}
		try {
			const extracted = extractConversationReplyDecisions({
				conversationId: this.id,
				project,
				task: this.state.task,
				at,
				agentText,
				userText: text,
				messageIndex: this.state.messages.length,
			});
			if (extracted.length > 0) {
				recorder.record(extracted);
			}
		} catch (error) {
			this.deps.log?.error(
				`could not record decisions for ${this.id}: ${messageOf(error)}`,
			);
		}
	}

	private say(
		text: string,
		files: Upload[],
		from: Device | undefined,
		opts: PromptOptions,
	): Promise<void> {
		// What the person says takes the place of a reconnect still due.
		this.clearReconnect();
		// And of a question kept from a session they no longer talk to.
		this.unkeep();
		const carry = this.carry;
		if (carry !== null) {
			this.carry = null;
			return this.turns
				.prompt(carry)
				.then(() => this.turns.prompt(text, files, from, opts));
		}
		return this.turns.prompt(text, files, from, opts);
	}

	/** Takes back the `index`th queued message, answering with its words and files. */
	unqueue(index: number): { text: string; files: Attached[] } {
		return this.turns.unqueue(index);
	}

	/** Sends what is queued now, stopping the running turn first. */
	sendNow(): Promise<void> {
		return this.turns.sendNow();
	}

	/** Stops the agent's turn for the person, and stays open for the next. */
	cancel(): Promise<void> {
		return this.turns.cancel();
	}

	/**
	 * Asks the agent to bring its `SPLATES.md` up to date and stop (see
	 * `ConversationTurns`), for `budget`, a worker budget hard stop's reason,
	 * when that is what asks.
	 */
	checkpoint(merging: boolean, budget: string | null = null): Promise<void> {
		return this.turns.checkpoint(merging, { budget });
	}

	/**
	 * Checkpoints the agent for the person, as `checkpoint` does, and leaves
	 * it stopped there: nothing resumes a pause, and Power leaves it alone.
	 */
	pause(merging: boolean): Promise<void> {
		return this.turns.checkpoint(merging, { pause: true });
	}

	/** Forgets the checkpoint, done or not, so the next starts afresh. */
	dismissCheckpoint(): void {
		this.turns.dismissCheckpoint();
	}

	/** Settles once the checkpoint asked is no longer under way. */
	answered(): Promise<void> {
		return this.turns.answered();
	}

	/**
	 * Settles the agent's pending ask, if `id` is still the one it is on.
	 * One kept from an agent a drain freed carries it on instead, the
	 * answer said as the person's words after its task (`free`).
	 */
	answer(id: string, answer: Answer): void {
		const kept = this.kept;
		if (kept === null || kept.id !== id) {
			this.connection.answer(id, answer);
			return;
		}
		this.unkeep();
		const words = answerWords(kept, answer);
		if (words !== null) {
			void this.prompt(words).catch(() => {});
		}
	}

	/** The file `name` the person sent, or null when they sent none by that name. */
	attachment(name: string): Promise<ConversationAttachment | null> {
		return this.files.attachment(name, this.state.messages);
	}

	/** Keeps the plan's windows in `limits`, asked of the agent's maker. */
	hear(limits: Limit[]): void {
		if (limits.length === 0) {
			return;
		}
		this.log.write({ kind: "limits", limits });
		this.state.usage = {
			...this.state.usage,
			limits: [...limits],
		};
		this.changed();
	}

	/** Begins the agent's wait on a signal, as `splates signal wait` asks. */
	waitOnSignal(ask: SignalAsk): SignalWait {
		return this.signals.begin(ask, this.deps.ids.next());
	}

	/** A raise of signal `name`: ends each wait on it and wakes the agent; how many it ended. */
	deliverSignal(name: string, raise: SignalRaise): number {
		return this.signals.deliver(name, raise);
	}

	/** Ends wait `id` at the person's word. */
	stopSignal(id: string): SignalWait {
		return this.signals.stop(id);
	}

	/**
	 * Silently cancels every open signal wait without waking the agent,
	 * notifying listeners for each cancelled signal name so orphaned probes stop.
	 */
	cancelWaitingSignals(): string[] {
		const names = this.signals.cancelWaiting();
		for (const name of names) {
			this.dispatcher.dispatch("signal-unsubscribed", name);
		}
		return names;
	}

	/** How many of its waits still subscribe to signal `name`. */
	signalSubscriptions(name: string): number {
		return this.signals.subscriptions(name);
	}

	/** Ends all waits on a removed source and wakes the agent with its reason. */
	removeSignal(name: string, reason: string): number {
		return this.signals.remove(name, reason);
	}

	/** Ends waits on a source that timed out. */
	expireSignal(name: string): number {
		return this.signals.expire(name);
	}

	/** Shows a probe this conversation started on its card. */
	showProbe(probe: SignalProbe): void {
		this.signals.showProbe(probe);
	}

	/** Stops background command `id`, leaving the agent's turn as it is. */
	stopBackground(id: string): Promise<void> {
		return this.background.stop(id);
	}

	/** Cancels running eval `name` at the person's word, telling the agent. */
	cancelEval(name: string): Promise<void> {
		return this.evals.cancel(name);
	}

	/** What background command `id` has printed, then more as it prints it. */
	backgroundOutput(id: string): ReadableStream<Uint8Array> {
		return this.background.output(id);
	}

	/**
	 * Sets the session's setting `id` to `value`, one the agent offers: at once
	 * while the agent runs, or, while it is stopped, when it next resumes.
	 */
	async choose(id: string, value: string): Promise<void> {
		await this.opening;
		await choose(this, this.connection, id, value);
		this.dispatcher.dispatch("chosen", id);
	}

	/** Keeps what Autopick set it to, as it started. */
	autopicked(pick: AutopickSet): void {
		this.log.write({ kind: "auto-pick", pick, at: this.now() });
		this.set({ autoPick: { ...pick, overridden: false } });
	}

	/** Consumes a one-shot planning hint settled at start, or returns null when none is pending. */
	takeOpeningHint(): string | null {
		const hint = this.pendingHint;
		this.pendingHint = null;
		return hint;
	}

	/** Whether the conversation is stopping off a removed worktree once the current turn ends. */
	get leavingWorktree(): boolean {
		return this.leftWorktreeDir !== null;
	}

	/** Appends a one-shot note delivered with the next prompt to the agent. */
	private addOpeningHint(hint: string): void {
		this.pendingHint =
			this.pendingHint === null ? hint : `${this.pendingHint}\n\n${hint}`;
	}

	/**
	 * Switches Autopick `on` for its model and effort, to judge what the
	 * person says next, or off, leaving them as they are.
	 */
	switchAutopick(on: boolean, keepModel = false): void {
		const autoPick = switched(this.state, on, keepModel);
		if (autoPick === this.state.autoPick) {
			return;
		}
		this.log.write({
			kind: "auto-pick-switch",
			on,
			...(on && keepModel ? { keepModel: true as const } : {}),
			at: this.now(),
		});
		this.set({ autoPick });
	}

	async lift(
		settings: Record<string, string>,
		pick: AutopickSet,
		why?: LiftReason,
	): Promise<void> {
		for (const [id, value] of Object.entries(settings)) {
			await choose(this, this.connection, id, value, true);
		}
		this.log.write({
			kind: "auto-pick",
			pick,
			lifted: true,
			...(why === undefined ? {} : { why }),
			at: this.now(),
		});
		this.set({ autoPick: lifted(this.state.autoPick, pick) });
	}

	/**
	 * Brings a stopped conversation back: a new process, the same session, or
	 * a new one when its agent died before opening one.
	 */
	async resume(): Promise<void> {
		if (this.state.archived) {
			fail("usage", `conversation ${this.id} is archived: unarchive it first`, {
				conversation: this.id,
			});
		}
		if (this.agent === null || this.dir === null) {
			fail(
				"usage",
				`conversation ${this.id} cannot resume: its log predates resuming`,
				{ conversation: this.id },
			);
		}
		// Its task landed or went without the agent's `splates` reaching this
		// server to move it, so it carries on in the main tree.
		if (!(await this.there(this.dir))) {
			if (this.deps.root === null) {
				fail(
					"not_found",
					`conversation ${this.id} cannot resume: ${this.dir} is gone`,
					{ conversation: this.id },
				);
			}
			this.move(null, this.deps.root);
		}
		// A start that failed may still be settling: the next one is new.
		await this.opening;
		this.opening ??= this.wake(this.agent, this.dir);
		await this.opening;
	}

	/** Earlier tasks this conversation moved off while they stayed open, oldest first. */
	suspendedTasks(): readonly string[] {
		return this.previousTasks;
	}

	/**
	 * Follows the agent into a task's worktree, or back to the main tree.
	 * A running session stays where it opened; a resumed one opens in the new.
	 */
	move(
		task: string | null,
		cwd: string,
		base: string | null = null,
		caller: string | null = null,
		{
			merged = false,
			blocked = false,
			returned = false,
		}: { merged?: boolean; blocked?: boolean; returned?: boolean } = {},
	): void {
		// A running session keeps the directory it opened in, which a merge
		// deletes under it. Stop once its turn (or an awaited background
		// command's wakeup turn) ends, or right away when idle with nothing
		// awaited, so the next prompt resumes in the new directory.
		const oldDir = this.dir;
		const oldTask = this.state.task;
		const leftTask = task === null && this.state.task !== null;
		const leaving =
			(task === null || returned) && oldDir !== null && oldDir !== cwd;
		const stopNow =
			leaving &&
			this.state.status === "idle" &&
			awaited(this.state).length === 0;
		const waitForTurn =
			leaving &&
			(this.state.status === "running" ||
				(this.state.status === "idle" && awaited(this.state).length > 0));
		const archiveForMerge =
			merged && leftTask && this.state.archiveAfterMerge === true;
		const archiveForBlock = blocked && leftTask;
		const waitToArchive =
			waitForTurn ||
			this.state.status !== "idle" ||
			awaited(this.state).length > 0;
		// Its slot goes as it stops for leaving its task, saying how it left.
		if (leftTask && (stopNow || waitForTurn)) {
			this.freeing = merged ? "merged" : blocked ? "blocked" : "removed";
		}
		this.leftWorktreeDir = waitForTurn ? oldDir : null;
		this.landedForArchive = archiveForMerge && waitToArchive;
		this.deferredForArchive = archiveForBlock && waitToArchive;
		if (
			((!merged && leftTask) || returned) &&
			this.state.archiveAfterMerge === true
		) {
			this.landedForArchive = false;
			this.setArchiveAfterMerge(false);
		}
		if (task === null) {
			this.previousTasks = [];
		} else if (returned) {
			this.previousTasks = this.previousTasks.filter((each) => each !== task);
		} else if (oldTask !== null && oldTask !== task) {
			this.previousTasks = [
				...this.previousTasks.filter(
					(each) => each !== oldTask && each !== task,
				),
				oldTask,
			];
		} else {
			this.previousTasks = this.previousTasks.filter((each) => each !== task);
		}
		this.dir = cwd;
		this.log.write({
			kind: "task",
			task,
			cwd,
			base,
			caller,
			...(returned ? { returned: true } : {}),
		});
		this.set({
			task,
			lastTask: task ?? this.state.lastTask,
			lastBase: task === null ? this.state.lastBase : base,
			lastCaller: callerAfter(this.state, task, caller),
		});
		if (task !== oldTask) {
			for (const name of this.signals.waitingNames()) {
				this.dispatcher.dispatch("signal-unsubscribed", name);
			}
		}
		if (leaving) {
			if (stopNow) {
				const archiveNow =
					archiveForBlock || (archiveForMerge && this.cleanAfterMerge());
				if (archiveForMerge && !archiveNow) {
					this.setArchiveAfterMerge(false);
				}
				void (archiveNow ? this.finishArchiveAfterMerge() : this.stop()).then(
					() => this.deps.machine.stopUnder(oldDir).catch(() => {}),
				);
			} else if (waitForTurn) {
				this.sweepLeftWorktree(oldDir);
			} else {
				const agentPid = this.connection.pid;
				const exclude = agentPid === null ? [] : [agentPid];
				void this.deps.machine.stopUnder(oldDir, exclude).catch(() => {});
			}
		} else if (
			(archiveForBlock || archiveForMerge) &&
			this.state.status === "idle" &&
			awaited(this.state).length === 0
		) {
			if (archiveForBlock || this.cleanAfterMerge()) {
				void this.finishArchiveAfterMerge();
			} else if (archiveForMerge) {
				this.setArchiveAfterMerge(false);
			}
		}
	}

	/**
	 * Sweeps processes left in `dir` after a short wait so the `splates merge`
	 * or `splates remove` that moved us off it exits cleanly first, leaving the
	 * agent itself alive to finish its reply.
	 */
	private sweepLeftWorktree(dir: string): void {
		this.sweeping?.dispose();
		this.sweeping = this.deps.timer.setTimeout(() => {
			this.sweeping = null;
			const agentPid = this.connection.pid;
			const exclude = agentPid === null ? [] : [agentPid];
			void this.deps.machine.stopUnder(dir, exclude).catch(() => {});
		}, LEAVE_SWEEP_WAIT);
	}

	/**
	 * Notes whether an agent queued the task it is in on its own, so the
	 * robot badge outlives the task's record.
	 */
	markAutoQueued(autoQueued: boolean): void {
		if ((this.state.lastAutoQueued === true) === autoQueued) {
			return;
		}
		this.log.write({ kind: "auto-queued", autoQueued });
		this.set({ lastAutoQueued: autoQueued ? true : undefined });
	}

	/**
	 * Holds it for its queued task, out of the line for a place, until
	 * `release` gives it the task: what is said to it meanwhile waits for
	 * its agent, as while any agent starts. A stopped one, as a held one
	 * reads back after a restart, is held again; one held already, or under
	 * way, is left as it is.
	 */
	hold(): void {
		const { agent, dir } = this;
		if (
			this.latch !== null ||
			this.opening !== null ||
			this.state.heldForTask === null ||
			this.state.archived ||
			agent === null ||
			dir === null
		) {
			return;
		}
		const { promise, resolve } = Promise.withResolvers<boolean>();
		this.latch = resolve;
		this.set({ status: "starting", error: null });
		this.opening = (async () => {
			try {
				// In the dir it was released into, its task's worktree.
				if ((await promise) && this.dir !== null) {
					await this.wake(agent, this.dir, { first: true });
				}
			} finally {
				this.opening = null;
			}
		})();
	}

	/** Whether it is held for its queued task now (`hold`). */
	get held(): boolean {
		return this.latch !== null;
	}

	/**
	 * Gives a held one its task, the queue having started it in `cwd`: it
	 * follows the task there and takes its place in the line for a place.
	 */
	release(
		task: string,
		cwd: string,
		base: string | null = null,
		caller: string | null = null,
	): void {
		this.move(task, cwd, base, caller);
		if (this.state.heldForTask !== null) {
			this.log.write({ kind: "held-for-task", heldForTask: null });
		}
		if (this.state.queuedTask !== null) {
			this.log.write({ kind: "queued-task", queuedTask: null });
		}
		this.set({ heldForTask: null, queuedTask: null, queue: null });
		this.letGo(true);
	}

	/** Keeps where a held one stands in the queue of tasks, as the queue says it. */
	waitsAt(spot: QueueSpot): void {
		if (this.latch !== null) {
			this.queued(spot);
		}
	}

	/** Lets a held one go, to open its agent or to stop. */
	private letGo(go: boolean): void {
		const latch = this.latch;
		this.latch = null;
		latch?.(go);
	}

	/** Stops the agent; the next prompt resumes where it left off. */
	async stop({ idle = false }: { idle?: boolean } = {}): Promise<void> {
		await this.halt(false, idle);
	}

	/**
	 * Stops it as the server goes down; call it once per conversation. What
	 * was said to a still-starting one is kept for the next run to say.
	 */
	async shutDown(): Promise<void> {
		// Its agent may carry on on its worker, taken back with its slot.
		this.freeing = "shutdown";
		await this.halt(this.state.status === "starting" && this.latch === null);
	}

	/**
	 * Starts it again when it was read back with what was said while it
	 * started still unheard (`shutDown`), saying it once the session opens;
	 * one read back any other way waits for the person.
	 */
	sayUnsaid(): void {
		if (!this.unsaid) {
			return;
		}
		this.unsaid = false;
		void this.turns.sayUnsaid().catch(() => {});
	}

	/** Stops the agent, leaving what it was told `unsaid` for the next run or not. */
	private async halt(unsaid: boolean, idle = false): Promise<void> {
		this.clearReconnect();
		this.unkeep();
		await this.close(null, { unsaid, idle });
	}

	/** Keeps `picks`, to set once the session opens, through a restart before it does. */
	private request(picks: Record<string, string>): void {
		if (Object.keys(picks).length > 0) {
			this.log.write({ kind: "picks-request", picks });
		}
	}

	/**
	 * Moves its agent to a new worker once the one it ran on is gone, as a
	 * forced remove or a drain does, so the task carries on from its last
	 * checkpoint. One in no task stays stopped.
	 */
	async requeue(): Promise<void> {
		const { status, task, checkpoint } = this.state;
		const busy =
			status === "running" ||
			status === "starting" ||
			checkpoint === "asked" ||
			// Its process ended first, cut short, as a worker hanging up ends it.
			this.reconnecting !== null;
		// In a new session, since the old one stays on the old worker, told
		// `[SPLATES TASK <task>]` to claim its task from the checkpoint it last
		// pushed: one at work carries on at once, one idle hears it before the
		// person's next words.
		const carry = task === null ? null : taskReference(task);
		// Said before the person can say anything once it has stopped.
		this.carry = busy ? null : carry;
		// Freed already, with the worker.
		if (this.grant !== null) {
			this.grant = null;
			this.slot({ kind: "slot-freed", reason: "disconnected" });
		}
		await this.close(null);
		this.clearReconnect();
		this.connection.forgetSession();
		if (busy && carry !== null) {
			await this.turns.prompt(carry);
		}
	}

	/**
	 * Starts its agent again in a new session on its task, for one stuck or
	 * dead there: the old session ends, and the new one is told to claim the
	 * task, with what the old one said last kept for it to read.
	 */
	async restart(): Promise<void> {
		const task = this.onTask("restart");
		const transcript = await this.files.keepTranscript(this.state.messages);
		await this.stop();
		this.connection.forgetSession();
		await this.prompt(handOffReference(task, transcript), [], undefined, {
			told: SERVER_TOLD,
		});
	}

	/** Keeps what was said so far for another agent to read, answering where it opens. */
	keepTranscript(): Promise<string> {
		return this.files.keepTranscript(this.state.messages);
	}

	/**
	 * Hands this conversation off to another agent: stops
	 * its agent, moves it off its task when on one, records `to` when handed off
	 * to a known continuation, and archives it so it is not restarted by mistake.
	 * Answers the prompt that tells the next agent where to pick up.
	 */
	async handOff({
		to,
		reason,
	}: {
		to?: string;
		reason?: string;
	} = {}): Promise<string> {
		const { task, archived } = this.state;
		if (archived) {
			fail(
				"usage",
				`conversation ${this.id} is archived: cannot hand off an archived conversation`,
				{ conversation: this.id },
			);
		}
		const { root } = this.deps;
		if (task !== null && root === null) {
			fail("usage", `conversation ${this.id} has no main tree to move to`, {
				conversation: this.id,
			});
		}
		await this.stop();
		if (task !== null && root !== null) {
			this.move(null, root);
		}
		if (to !== undefined) {
			this.log.write({
				kind: "handed-off",
				to,
				...(reason === undefined ? {} : { reason }),
			});
			this.set({
				handedOffTo: to,
				...(reason === undefined ? {} : { handedOffReason: reason }),
			});
		}
		await this.archive();
		return conversationHandOffReference(this.id, task);
	}

	/** Its task, for `doing` that needs one; refused when it is in none. */
	private onTask(doing: string): string {
		const { task, archived } = this.state;
		if (task === null || archived) {
			fail(
				"usage",
				`conversation ${this.id} is in no task: only one on a task can ${doing}`,
				{ conversation: this.id },
			);
		}
		return task;
	}

	/**
	 * Lets go of the place of an agent asking the person something on a
	 * worker that drains, rather than keep the worker up until they answer,
	 * which may be hours: ends it, its worktree left as it stands, and keeps
	 * its question on the page. The answer, or whatever the person says
	 * instead, places it again in a new session, told `[SPLATES TASK <task>]`
	 * first, as `requeue` does for an idle one. One in no task has nothing
	 * to carry on from, so it keeps its place until answered.
	 */
	private async free(): Promise<void> {
		const { task, ask } = this.state;
		if (task === null || ask === null || this.grant === null) {
			return;
		}
		this.kept = ask;
		this.carry = taskReference(task);
		await this.close(null);
		this.connection.forgetSession();
		this.set({ ask });
	}

	/**
	 * Moves its agent off a worker being replaced, at its next pause, so the
	 * worker can update without waiting on the person: one asking does as
	 * `free` says; one idle, waiting on nothing in the background, ends and
	 * frees its place, and the person's next words place it again in a new
	 * session told `[SPLATES TASK <task>]` first, as `requeue` does for an
	 * idle one. One at work moves once its turn ends. One in no task has
	 * nothing to carry on from, so it keeps its place until it ends.
	 */
	private async moveOff(): Promise<void> {
		if (this.state.ask !== null) {
			await this.free();
			return;
		}
		const { task, status } = this.state;
		if (
			task === null ||
			status !== "idle" ||
			awaited(this.state).length > 0 ||
			this.grant === null ||
			(await this.merging())
		) {
			return;
		}
		this.carry = taskReference(task);
		await this.close(null);
		this.connection.forgetSession();
	}

	/** Lets go of the question kept by `free`, its session gone. */
	private unkeep(): void {
		if (this.kept === null) {
			return;
		}
		this.kept = null;
		this.set({ ask: null });
	}

	/**
	 * Lets go of the agent's process without ending it, for a server
	 * started again to take back from the worker: its log, flushed, says
	 * where it stopped. Answers whether there was one to let go of; a
	 * conversation with none, or one nothing could take back, stops as ever.
	 */
	async detach(): Promise<boolean> {
		if (this.detached) {
			return true;
		}
		if (!this.connection.connected || this.connection.handle === null) {
			return false;
		}
		this.detached = true;
		this.resting?.dispose();
		this.resting = null;
		await this.connection.detach();
		await this.log.flush();
		return true;
	}

	/**
	 * Stops it and puts it away, off the list of conversations; `with`, the
	 * conversation whose archiving takes it along, which brings it back.
	 * Its artifacts keep only what their panel shows.
	 */
	async archive(withConversation?: string): Promise<void> {
		this.freeing ??= "archived";
		await this.stop();
		// What it left running in its task's worktree, reparented away from it.
		if (this.state.task !== null && this.dir !== null) {
			const protectedPids = await this.deps.attachedRigPids?.();
			await this.deps.machine
				.stopUnder(this.dir, protectedPids)
				.catch(() => {});
		}
		await put(this, { archived: true, with: withConversation });
		this.attachRig(null);
		for (const name of this.signals.waitingNames()) {
			this.dispatcher.dispatch("signal-unsubscribed", name);
		}
		await this.artifacts.archive();
	}

	/** Names it `name` over the agent's title; blank goes back to the title. */
	async rename(name: string): Promise<void> {
		const named = name.trim() || null;
		this.log.write({ kind: "rename", name: named });
		await this.log.flush();
		this.set({ name: named });
	}

	/** Back on the list, stopped until the next prompt. */
	async unarchive(): Promise<void> {
		await put(this, { archived: false });
	}

	/** Attaches a specific run, releasing the former run when replaced or cleared. */
	attachRig(rig: NonNullable<ConversationState["rig"]> | null): void {
		const previous = this.state.rig;
		if (previous?.id === rig?.id && previous?.startedAt === rig?.startedAt) {
			return;
		}
		this.log.write({ kind: "rig", rig });
		this.set({ rig });
		if (previous) {
			this.dispatcher.dispatch("rig-released", previous);
		}
	}

	/** Keeps it atop the list, or lets it go back among the rest. */
	async pin(pinned: boolean): Promise<void> {
		if (this.state.pinned === pinned) {
			return;
		}
		this.log.write({ kind: "pin", pinned });
		await this.log.flush();
		this.set({ pinned });
	}

	/**
	 * Nests it in the list under the conversation `id`, or at the top for
	 * null, over where its task would, cutting it loose from the conversation
	 * that started it or added its task: that one no longer tells it, hears
	 * from it, or archives it along. Never for a subagent, which stays with
	 * the one it answers to.
	 */
	async reparent(id: string | null): Promise<void> {
		if (this.state.parent !== null && this.state.parent.id === id) {
			return;
		}
		const parent = { id };
		this.log.write({ kind: "parent", parent });
		await this.log.flush();
		this.set({ parent, startedBy: null, lastCaller: null });
	}

	/** Settles once everything said so far is in its log, for a reader of the file. */
	async saved(): Promise<void> {
		await this.log.flush();
	}

	/** Marks it seen, or unseen again for the person to come back to. */
	async markUnread(unread: boolean): Promise<void> {
		this.flag(unread);
		await this.log.flush();
	}

	/**
	 * Keeps that the person has read `read` of its messages, never fewer than
	 * before nor more than went out.
	 */
	async markRead(read: number): Promise<void> {
		const count = Math.min(
			Math.max(Math.floor(read), this.state.read ?? 0),
			sent(this.state.messages),
		);
		if (count === this.state.read) {
			return;
		}
		this.log.write({ kind: "read", read: count });
		this.set({ read: count });
		await this.log.flush();
	}

	/**
	 * Records that the person has this conversation open, showing a reminder
	 * after a long absence. Call each minute while the conversation is visible.
	 */
	async visit(card: ReminderCard | null): Promise<void> {
		// The log and the page hear of a visit only every `VISIT_KEPT`, so a
		// conversation left open writes little and redraws nothing.
		const now = this.deps.clock.now();
		const at = new Date(now).toISOString();
		const last = this.lastVisit ?? this.state.visited;
		this.lastVisit = at;
		const previous = this.state.reminders.at(-1);
		const repeated =
			previous !== undefined &&
			previous.line === card?.line &&
			!this.state.messages.some(
				(message) => (message.until ?? message.at ?? "") >= previous.at,
			);
		if (
			last !== null &&
			card !== null &&
			!repeated &&
			now - Date.parse(last) >= AWAY.ms
		) {
			const reminder = { ...card, at, since: last };
			this.log.write({ kind: "reminder", reminder });
			this.set({ reminders: [...this.state.reminders, reminder] });
		}
		const kept = this.state.visited;
		if (kept === null || now - Date.parse(kept) >= VISIT_KEPT.ms) {
			this.log.write({ kind: "visit", at });
			this.set({ visited: at });
		}
		await this.log.flush();
	}

	/** Stops it and deletes its log and files, for good. */
	async delete(): Promise<void> {
		await this.stop();
		await this.log.remove();
		await this.files.remove();
		// Its artifacts too, kept under its id beside its log.
		await this.deps.storage.remove(this.id);
	}

	dispose(): void {
		this.evals.dispose();
		this.signals.dispose();
		this.leftRunning.dispose();
		this.resting?.dispose();
		this.reconnecting?.dispose();
		this.sweeping?.dispose();
		this.sweeping = null;
		this.unlistenDrain?.();
		void this.stop();
	}

	/** Marks it `unread` or not, keeping how much was seen when it was read. */
	flag(unread: boolean): void {
		if (this.state.unread === unread) {
			return;
		}
		this.log.write({ kind: "unread", unread });
		this.set(unread ? { unread } : { unread, seen: sent(this.state.messages) });
	}

	/** Captures validated local media referenced in the latest agent reply. */
	captureMedia(opts?: InlineMediaScanOptions): Promise<void> {
		return this.media.capture(opts);
	}

	/** Back to idle once a turn ends, then on to what was queued meanwhile. */
	ended(error: string | null): void {
		if (this.closing > 0) {
			return;
		}
		if (error === null) {
			this.reconnects = 0;
		}
		this.turns.ended(error);
	}

	/**
	 * Ends the agent's process, with `error` for one that failed, and keeps
	 * that it stopped, and whether what it was told is left `unsaid`, for the
	 * next run to say.
	 */
	async close(
		error: string | null,
		{ unsaid = false, idle = false }: { unsaid?: boolean; idle?: boolean } = {},
	): Promise<void> {
		if (this.detached) {
			return;
		}
		this.closing += 1;
		try {
			await this.closeOnce(error, { unsaid, idle });
		} finally {
			this.closing -= 1;
		}
	}

	private async closeOnce(
		error: string | null,
		{ unsaid = false, idle = false }: { unsaid?: boolean; idle?: boolean } = {},
	): Promise<void> {
		this.placing?.abort();
		this.freeSlot(idle ? "idle" : error !== null ? "disconnected" : "stopped");
		this.letGo(false);
		this.sweeping?.dispose();
		this.sweeping = null;
		const left = this.leftWorktreeDir;
		this.leftWorktreeDir = null;
		if (this.state.status === "stopped" || this.state.status === "failed") {
			await this.log.flush();
			if (left !== null) {
				void this.deps.machine.stopUnder(left).catch(() => {});
			}
			return;
		}
		this.connection.close();
		const cut = this.turns.interrupt();
		if (this.state.checkpoint === "asked") {
			this.turns.mark("failed");
		}
		this.log.write({
			kind: "end",
			error,
			...(unsaid ? { unsaid: true as const } : {}),
		});
		await this.log.flush();
		endBackground(this.state, this.now());
		const willReconnect = cut && error !== null && this.canReconnect(error);
		if (!willReconnect && this.landedForArchive) {
			this.setArchiveAfterMerge(false);
		}
		if (!willReconnect && this.deferredForArchive) {
			this.deferredForArchive = false;
		}
		this.set({
			status: error === null ? "stopped" : "failed",
			error,
			ask: null,
			background: [],
			// Only a stop the idle wait made, and that nothing failed, says so.
			stoppedIdle: idle && error === null ? this.now() : null,
		});
		if (left !== null) {
			void this.deps.machine.stopUnder(left).catch(() => {});
		}
		// Lost rather than stopped: the person stopping it, or the server
		// shutting down, ends it with no error. Exhausted quota hands off
		// rather than reconnecting the same spent agent.
		if (cut && error !== null && !isQuotaError(error)) {
			this.reconnect();
		}
	}

	/** Whether `reconnect()` can schedule an automatic reconnect after a cut turn. */
	private canReconnect(error: string | null = this.state.error): boolean {
		return (
			!this.state.archived &&
			this.state.checkpoint === null &&
			this.reconnecting === null &&
			this.reconnects < RECONNECTS &&
			this.agent !== null &&
			(error === null || !isQuotaError(error))
		);
	}

	/** Cancels any scheduled automatic reconnect and clears its state flag. */
	private clearReconnect(): void {
		this.reconnecting?.dispose();
		this.reconnecting = null;
		if (this.state.reconnecting) {
			delete this.state.reconnecting;
			this.changed();
		}
	}

	/**
	 * Carries on with the turn a lost connection cut short, as the page's
	 * Reconnect button would, once `RECONNECT_WAIT` is up: a worker that comes
	 * back without the agent's process loses it just as it reconnects. After
	 * `RECONNECTS` tries in a row with no turn ending between them, the
	 * button is left to the person.
	 */
	private reconnect(): void {
		const due = () =>
			!this.state.archived &&
			this.state.checkpoint === null &&
			(this.state.status === "stopped" || this.state.status === "failed") &&
			this.state.messages.at(-1)?.interrupted !== undefined;
		if (
			this.reconnecting !== null ||
			this.reconnects >= RECONNECTS ||
			this.agent === null ||
			!due()
		) {
			return;
		}
		this.reconnects += 1;
		this.reconnecting = this.deps.timer.setTimeout(() => {
			this.clearReconnect();
			if (due()) {
				void this.turns.prompt(RECONNECT).catch(() => {});
			}
		}, RECONNECT_WAIT.multiply(this.reconnects));
		this.set({ reconnecting: true });
	}

	/** Arms or clears archiving once the pending merge lands cleanly. */
	setArchiveAfterMerge(armed: boolean): void {
		if (!armed) {
			this.landedForArchive = false;
		}
		if ((this.state.archiveAfterMerge === true) === armed) {
			return;
		}
		this.log.write({ kind: "archive-after-merge", armed });
		if (armed) {
			this.set({ archiveAfterMerge: true });
		} else {
			delete this.state.archiveAfterMerge;
			this.changed();
		}
	}

	/** Whether the finished reply ended cleanly with no errors, interruption, or waiting cards. */
	private cleanAfterMerge(): boolean {
		return (
			this.state.error === null &&
			this.state.messages.at(-1)?.interrupted === undefined &&
			need(null, this.state).kind !== "waiting"
		);
	}

	/** Archives once the merged task's turn finishes, preventing duplicate runs. */
	private async finishArchiveAfterMerge(): Promise<void> {
		if (this.archivingAfterMerge || this.state.archived) {
			return;
		}
		this.archivingAfterMerge = true;
		try {
			await this.archive();
		} finally {
			this.archivingAfterMerge = false;
		}
	}

	set(next: Partial<ConversationState>): void {
		// Kept, so a log whose process died mid-turn reads back as cut short.
		const wasStatus = this.state.status;
		const leaving = this.leftWorktreeDir !== null;
		const running = next.status === "running";
		if (
			next.status !== undefined &&
			running !== (this.state.status === "running")
		) {
			const at = this.now();
			this.log.write({ kind: "turn", running });
			if (!running) {
				finishObservation(this.state, at);
				void this.captureMedia();
			}
			void (running ? this.leftRunning.started() : this.leftRunning.ended());
		}
		Object.assign(this.state, next);
		this.changed();
		const hasQueued = this.state.messages.some((each) => each.queued);
		if (
			wasStatus === "running" &&
			next.status === "idle" &&
			this.leftWorktreeDir !== null
		) {
			const left = this.leftWorktreeDir;
			this.leftWorktreeDir = null;
			this.sweeping?.dispose();
			this.sweeping = null;
			const blocked = this.deferredForArchive;
			this.deferredForArchive = false;
			const armed =
				this.landedForArchive && this.state.archiveAfterMerge === true;
			const archive =
				(blocked && !hasQueued && this.state.error === null) ||
				(armed && this.cleanAfterMerge());
			this.landedForArchive = false;
			if (armed && !archive) {
				this.setArchiveAfterMerge(false);
			}
			void (archive ? this.finishArchiveAfterMerge() : this.stop()).then(() => {
				void this.deps.machine.stopUnder(left).catch(() => {});
				if (
					!archive &&
					!this.turns.isHeld &&
					this.state.messages.some((each) => each.queued)
				) {
					void this.turns.sayUnsaid().catch(() => {});
				}
			});
		} else if (
			(this.deferredForArchive ||
				(this.state.archiveAfterMerge === true && this.landedForArchive)) &&
			!this.archivingAfterMerge &&
			wasStatus !== "starting" &&
			!hasQueued &&
			this.state.status === "idle" &&
			awaited(this.state).length === 0
		) {
			const blocked = this.deferredForArchive;
			this.deferredForArchive = false;
			const armed =
				this.landedForArchive && this.state.archiveAfterMerge === true;
			this.landedForArchive = false;
			if (
				(blocked && this.state.error === null) ||
				(armed && this.cleanAfterMerge())
			) {
				void this.finishArchiveAfterMerge();
			} else if (armed) {
				this.setArchiveAfterMerge(false);
			}
		}
		if (wasStatus === "running" && next.status === "idle") {
			const last = this.state.messages.at(-1);
			if (
				this.state.error === null &&
				last?.role === "agent" &&
				hasTerminalOutcome(last.parts)
			) {
				this.attachRig(null);
				this.cancelWaitingSignals();
			}
		}
		if (wasStatus === "running" && next.status === "idle" && !leaving) {
			this.endOnOutcome(hasQueued);
		}
		// An agent that asks on a worker already draining lets its place go too,
		// and one whose turn ends on a worker being replaced moves off it.
		if (next.ask != null && this.grant?.drains() === true) {
			void this.free();
		} else if (
			(next.status === "idle" || next.background !== undefined) &&
			this.grant?.replaces() === true
		) {
			void this.moveOff();
		}
	}

	/**
	 * Stops an agent whose turn ended cleanly on a Done or Blocked card, with
	 * nothing more to say or wait on, freeing its slot now rather than after
	 * `IDLE_STOP`; the next prompt resumes the same session.
	 */
	private endOnOutcome(hasQueued: boolean): void {
		if (
			this.grant === null ||
			hasQueued ||
			this.state.error !== null ||
			this.state.ask != null ||
			this.state.checkpoint !== null ||
			this.deferredForArchive ||
			this.landedForArchive ||
			awaited(this.state).length > 0 ||
			this.hasRunningMergeCommand()
		) {
			return;
		}
		const outcome = outcomeOf(this.state);
		if (outcome === null) {
			return;
		}
		this.freeing ??= outcome;
		void this.stop();
	}

	/**
	 * Lets go of its slot, if it holds one, keeping why: what a merge or a
	 * card said, else `otherwise`.
	 */
	private freeSlot(otherwise: SlotFreeReason): void {
		const reason = this.freeing ?? otherwise;
		this.freeing = null;
		const grant = this.grant;
		if (grant === null) {
			return;
		}
		this.grant = null;
		grant.dispose();
		if (reason !== "shutdown") {
			this.slot({ kind: "slot-freed", reason });
		}
	}

	/** Keeps a slot event in its log and state, with the slots as they stand. */
	private slot(
		event:
			| { kind: "slot-acquired"; reengaged: boolean }
			| { kind: "slot-freed"; reason: SlotFreeReason },
	): void {
		const slots = this.deps.placer?.slots?.();
		if (slots === undefined) {
			return;
		}
		const full = { ...event, ...slots, at: this.now() } as SlotEvent;
		this.log.write({ kind: "slot", event: full });
		applySlot(this.state, full);
		this.changed();
	}

	changed(): void {
		this.state.taking = this.turns.taking();
		this.bumpRevision();
		this.rest();
		this.dispatcher.dispatch("changed");
	}

	private bumpRevision(): void {
		this.state.revision = `${this.revisionToken}:${++this.revisionSeq}`;
	}

	private hasRunningMergeCommand(): boolean {
		return this.state.background.some(
			(each) => each.state === "running" && isMergeCommand(each.command),
		);
	}

	/** Whether this conversation currently has an active merge under way. */
	private async merging(): Promise<boolean> {
		if (this.hasRunningMergeCommand()) {
			return true;
		}
		const { task } = this.state;
		if (task === null || this.deps.isMerging === undefined) {
			return false;
		}
		return this.deps.isMerging(task).catch(() => false);
	}

	/**
	 * Stops an agent left idle `IDLE_STOP`, waiting on no command in the background,
	 * no active merge, no question open and no checkpoint, so its process exits
	 * and takes what it started along, MCP servers and browsers included. The
	 * next prompt resumes the same session.
	 */
	private rest(): void {
		const idle = (): boolean => {
			const { status, ask, checkpoint } = this.state;
			return (
				status === "idle" &&
				// What the agent will not come back for, such as a dev server it
				// left, does not hold it up: it ends with the agent's process.
				// An active background merge does hold it up.
				awaited(this.state).length === 0 &&
				!this.hasRunningMergeCommand() &&
				ask === null &&
				checkpoint === null
			);
		};
		if (!idle()) {
			this.resting?.dispose();
			this.resting = null;
			return;
		}
		this.resting ??= this.deps.timer.setTimeout(() => {
			this.resting = null;
			if (!idle()) {
				return;
			}
			if (this.state.task !== null && this.deps.isMerging !== undefined) {
				void this.merging().then((active) => {
					if (active) {
						this.rest();
						return;
					}
					if (idle()) {
						void this.stop({ idle: true });
					}
				});
				return;
			}
			void this.stop({ idle: true });
		}, IDLE_STOP);
	}

	/** Whether `dir` is still there. */
	private there(dir: string): Promise<boolean> {
		return this.deps.fs.exists(dir);
	}

	/**
	 * Opens on what Autopick decides once it has, or, when the pick fails,
	 * on what the conversation started on; opens nothing when it was stopped
	 * meanwhile. The model is asked for only now, so a log read back mid-pick
	 * asks for none the pick may not keep.
	 */
	private async pick(
		picking: Promise<Picked>,
		cwd: string,
		started: Omit<Picked, "agent">,
	): Promise<void> {
		const picked = await picking.catch(() => null);
		const { agent, model, settings, hint } = picked ?? {
			...started,
			agent: this.ran as Agent,
		};
		if (hint !== undefined && hint !== "") {
			this.addOpeningHint(hint);
		}
		if (agent.id !== this.state.agent) {
			this.ran = agent;
			runOn(this.state, agent.id);
			this.log.write({ kind: "agent", agent: agent.id });
		}
		if (model !== undefined) {
			this.log.write({ kind: "model-request", model });
		}
		this.request(settings);
		this.connection.openOn(model ?? null, settings);
		this.state.picking = false;
		this.changed();
		if (this.state.status !== "starting") {
			this.opening = null;
			return;
		}
		await this.wake(agent, cwd, { first: true });
	}

	/**
	 * Opens the agent in `cwd` once it has a place, clearing `opening` once it
	 * has, failed to, or was stopped while it waited for one.
	 */
	private async wake(
		agent: Agent,
		cwd: string,
		{ first = false }: { first?: boolean } = {},
	): Promise<void> {
		try {
			if (this.state.scratch === true) {
				await this.deps.machine.scratch(agent.id, cwd);
			}
			// A session created in a worktree that has since been removed stays
			// pinned to that deleted folder in harnesses that ignore cwd on
			// resume, so start fresh in the main tree with a saved transcript.
			const sessionCwd = this.connection.sessionDirectory;
			if (
				this.connection.sessionId !== null &&
				sessionCwd !== null &&
				sessionCwd !== cwd &&
				!(await this.there(sessionCwd))
			) {
				const prior = this.state.messages.filter((each) => !each.queued);
				if (prior.length > 0) {
					const transcript = await this.files.keepTranscript(prior);
					this.addOpeningHint(worktreeRemovedReference(transcript));
				}
				this.connection.forgetSession();
			}
			const placement = await this.place(first);
			if (placement === null) {
				return;
			}
			// Followed beside the launch, never holding it up.
			void this.evals.follow().catch(() => {});
			await this.connection.open(agent, cwd, placement?.launch);
		} catch (error) {
			const message = messageOf(error);
			this.deps.log?.error(
				`conversation ${this.id} failed to start: ${message}`,
			);
			await this.close(message);
		} finally {
			this.opening = null;
		}
	}

	/**
	 * Waits in the queue for a worker for its agent, keeping where it waits
	 * in its state: its placement on the worker it was placed on, undefined
	 * with no queue, or null once a stop takes it out of line. An automatic
	 * one also waits while starts are paused; the person's own wait only
	 * while no worker they can run on is up.
	 */
	private async place(first: boolean): Promise<Placement | undefined | null> {
		const { placer } = this.deps;
		if (placer === undefined) {
			return undefined;
		}
		this.freeSlot("stopped");
		const { id, task, agent } = this.state;
		const placing = new AbortController();
		this.placing = placing;
		this.set({ status: "starting", error: null });
		const unlisten = placer.events.on("changed", () =>
			this.queued(placer.spot(id)),
		);
		try {
			const automatic = spawned(this.state);
			// Only a first start splates made waits on the slot limit; the
			// person's own, a reconnect and one taken up again go past it.
			const capped = first && automatic && this.state.slots === undefined;
			const placement = await placer.take(
				{ id, task, agent, automatic, ...(capped ? { capped } : {}) },
				placing.signal,
			);
			this.grant = placement;
			const reengaged =
				this.reengaging && this.state.slots?.at(-1)?.kind === "slot-freed";
			this.reengaging = false;
			this.slot({ kind: "slot-acquired", reengaged });
			placement.lost.addEventListener(
				"abort",
				() => {
					if (this.grant === placement) {
						void this.requeue().catch(() => {});
					}
				},
				{ once: true },
			);
			return placement;
		} catch (error) {
			if (placing.signal.aborted) {
				return null;
			}
			throw error;
		} finally {
			unlisten();
			if (this.placing === placing) {
				this.placing = null;
			}
			this.queued(null);
		}
	}

	/** Keeps where its agent waits for a place, saying so only when that changed. */
	private queued(spot: QueueSpot | null): void {
		const was = this.state.queue;
		if (
			was === spot ||
			(was !== null &&
				spot !== null &&
				was.position === spot.position &&
				was.of === spot.of &&
				was.reason === spot.reason)
		) {
			return;
		}
		this.set({ queue: spot });
	}
}

const MERGE_COMMAND =
	/(?:^|[;&|(\n])\s*(?:[A-Z_][A-Z0-9_]*=(?:"(?:\\.|[^"\\])*"|'[^']*'|\S*)\s+)*(?:(?:nohup|exec)\s+|timeout\s+\S+\s+)*(?:(?:bunx|npx)\s+)?(?:\S*\/)?splates(?:@\S+)?\s+merge(?=\s|$|[;&|)\n])/;

function isMergeCommand(command: string | null): boolean {
	return command !== null && MERGE_COMMAND.test(command);
}

const DONE_CARD = /^#{2,3}\s+✅\s+Done\b/m;
const BLOCKED_CARD = /^#{2,3}\s+⏸\uFE0F?\s+Blocked\b/m;
const SERVER_DIRECTIVE =
	/^\s*\[SPLATES (?:SIGNAL|RESUME|CHECKPOINT|RECONNECT|CARD CHECK|EVAL CANCELLED)\b/;

/** Whether `text` starts with a server-originated directive rather than a user message. */
function isServerDirective(text: string): boolean {
	return SERVER_DIRECTIVE.test(text);
}

/** The outcome card its agent's last words end on: Done or Blocked; null for neither. */
function outcomeOf(state: ConversationState): "done" | "blocked" | null {
	const last = state.messages.at(-1);
	if (last?.role !== "agent") {
		return null;
	}
	const text = last.parts
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("");
	if (DONE_CARD.test(text)) {
		return "done";
	}
	if (BLOCKED_CARD.test(text)) {
		return "blocked";
	}
	return null;
}

/**
 * Whether splates started it, from the queue or a hook, rather than the
 * person; an older one a lane's orchestrator started counts too.
 */
function spawned(state: ConversationState): boolean {
	return state.automatic || state.startedBy !== null;
}

/** What a conversation is opened with, started afresh or brought in. */
interface Opening {
	id: string;
	agent: Agent;
	task: string | null;
	/** The branch `task` was cut from. */
	base?: string | null;
	/** The conversation whose agent added `task`. */
	caller?: string | null;
	cwd: string;
	/** Runs projectless in its own scratch workspace. */
	scratch?: boolean;
	/** Started on what a queued task or `splates add --agent` assigned. */
	assigned?: boolean;
	/** The lane orchestrator that handed it its task, which hears when it stops. */
	startedBy?: string | null;
	/** Whether the server's queue or a hook starts it, so it waits while starts are paused. */
	automatic?: boolean;
	/** The project's splates skill version as it starts; null when it has none. */
	skill?: string | null;
	/** The queued task it is held for until the queue starts it (`hold`). */
	heldForTask?: number;
	/** The queued task the person opened a live talk on while it waits. */
	queuedTask?: number;
	/** What to call it until its agent names it. */
	title?: string | null;
	/** The automation that starts it, by its id. */
	automation?: string;
	/** The ship whose adoption task it runs, by its id. */
	ship?: string;
	/** Origin conversation and reason when started by an automatic handoff. */
	handedOffFrom?: AutoHandoffFrom;
	/** Exhausted plan keys already tried in this quota handoff chain. */
	handoffChain?: string[];
}

/** What Autopick decided for a conversation to open on, its agent as `A` names it. */
export interface Picked<A = Agent> {
	agent: A;
	/** The model to pick, as `Conversation.start` takes it; none for the agent's default. */
	model?: string;
	/** Values to set, by setting id, once the session offers them. */
	settings: Record<string, string>;
	/** Optional one-line planning hint derived from Jev classification for the first prompt. */
	hint?: string;
}

/** What a conversation starts from, beyond its state: what its log or its caller said. */
interface From {
	/** The directory the agent's session opened in. */
	sessionCwd?: string | null;
	/** The agent's session, for one read back or brought in. */
	session?: string | null;
	/** Whether the first open loads `session`, replaying it, rather than resuming it. */
	loading?: boolean;
	/** Settings to set, by id, once the session offers them. */
	picks?: Record<string, string>;
	/** The model to pick once the session offers it. */
	model?: string | null;
	/** Earlier tasks this conversation moved off while they stayed open, oldest first. */
	previousTasks?: string[];
	/** Whether the conversation is reattaching to a process still running on a worker. */
	live?: boolean;
}

/** Loads the compact workflow catalog hint from `cwd`, falling back to `deps.root`. */
async function loadWorkflowCatalogHint(
	deps: ConversationDeps,
	cwd: string,
): Promise<string> {
	const entries = await new WorkflowLoader({ fs: deps.fs, root: cwd })
		.catalog()
		.catch(() => []);
	if (entries.length > 0) {
		return formatWorkflowCatalog(entries);
	}
	if (deps.root !== null && deps.root !== cwd) {
		const fallback = await new WorkflowLoader({
			fs: deps.fs,
			root: deps.root,
		})
			.catalog()
			.catch(() => []);
		return formatWorkflowCatalog(fallback);
	}
	return "";
}
