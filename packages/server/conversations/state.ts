import { Duration } from "core/time";
import type { Flag } from "../agents";
import type { Artifact } from "../artifacts";
import type { OpenCodeUsage } from "../models";
import { stretches } from "../plans/browser";
import type { Event } from "../records";
import type { SignalProbe, SignalWait } from "../signals/types";
import type { EvalRun } from "./conversation-evals";

/** What a session has used before its agent says anything of it. */
export function unused(): Usage {
	return {
		context: null,
		input: 0,
		cached: 0,
		output: 0,
		cost: null,
		limits: [],
	};
}

/** Why a conversation's agent let go of its slot. */
export type SlotFreeReason =
	| "merged"
	| "removed"
	| "done"
	| "blocked"
	| "archived"
	| "stopped"
	| "disconnected"
	| "idle";

/**
 * A conversation's agent taking or freeing a slot under the machine's soft
 * limit, with how many held one and the limit just after.
 */
export type SlotEvent =
	| {
			kind: "slot-acquired";
			active: number;
			limit: number;
			/** Taken by the person carrying on after it had freed its slot. */
			reengaged: boolean;
			at: string;
	  }
	| {
			kind: "slot-freed";
			reason: SlotFreeReason;
			active: number;
			limit: number;
			at: string;
	  };

/** A conversation the person took up again after it freed its slot. */
interface Reengaged {
	at: string;
	/** Its slot took the machine past its limit. */
	over: boolean;
}

/** Keeps `event` on `state`, setting or clearing whether it was re-engaged. */
export function applySlot(state: ConversationState, event: SlotEvent): void {
	state.slots = [...(state.slots ?? []), event];
	if (event.kind === "slot-freed") {
		delete state.reengaged;
	} else if (event.reengaged) {
		state.reengaged = { at: event.at, over: event.active > event.limit };
	}
}

/** Where a queued task waits to start, as the page shows it. */
export interface QueueSpot {
	/** From 1, the next to start. */
	position: number;
	/** How many wait in all, on every project. */
	of: number;
	/** When it joined the queue. */
	since: string;
	/** Why it waits: "starting", "paused", "could not start: …" or a blocker wait. */
	reason: string;
}

/** Everything the page shows of one conversation. */
export interface ConversationState {
	id: string;
	agent: string;
	/** The task whose worktree it runs in; null for the main tree or a scratch conversation. */
	task: string | null;
	/** Runs projectless in its own scratch workspace; absent for a project's conversation. */
	scratch?: true;
	/**
	 * The task it runs in, or last ran in once that task merged or went; null
	 * until it runs in one.
	 */
	lastTask: string | null;
	/**
	 * The branch `lastTask` was cut from, `task/<caller>` for a part, kept once
	 * it merges so the page still nests it under its caller; null for none.
	 */
	lastBase: string | null;
	/**
	 * The conversation whose agent added `lastTask`, kept once it merges so
	 * the page still nests it under that one; null for none.
	 */
	lastCaller: string | null;
	/**
	 * Whether an agent queued `lastTask` on its own, kept once it merges so the
	 * page still shows the robot badge; absent for none.
	 */
	lastAutoQueued?: true;
	/** What the agent calls it, once it says. */
	title: string | null;
	/** What the person renamed it to, over the agent's title. */
	name: string | null;
	status: Status;
	/** Why it failed, for `failed`. */
	error: string | null;
	/** An automatic reconnect is scheduled after a lost connection; absent otherwise. */
	reconnecting?: true;
	/**
	 * When splates stopped its agent for sitting idle `IDLE_STOP`; null otherwise,
	 * and again once it starts.
	 */
	stoppedIdle: string | null;
	/** Where its agent waits to start; null once it has, or wants none. */
	queue: QueueSpot | null;
	messages: Message[];
	/** What splates did at its agent's word, oldest first, shown among its messages. */
	events: Event[];
	ask: Ask | null;
	/** What the session lets the person pick: its mode, model, effort. */
	settings: Setting[];
	/** The skills and commands a message can start with, as the agent last said. */
	commands: Command[];
	createdAt: string;
	/** Put away: stopped, kept off the list, shown with the archived ones. */
	archived: boolean;
	/** When it was archived; null when not archived, or for a log too old to say. */
	archivedAt: string | null;
	/**
	 * The conversation whose archiving put this one away with it, which
	 * unarchiving that one brings back; null when it was archived alone, or
	 * is not archived.
	 */
	archivedWith: string | null;
	/**
	 * Armed when a plan approval opts into archiving after merge: archives the
	 * conversation once the task lands cleanly without mid-build interruptions.
	 */
	archiveAfterMerge?: true;
	/** Kept atop the list, archived or not, until unpinned. */
	pinned: boolean;
	/** The attached run instance. Older conversation snapshots omit this field. */
	rig?: { id: string; startedAt: number; label: string } | null;
	/**
	 * Where the person nested it in the list, over where its task would:
	 * under the conversation `id`, or at the top for a null `id`. Null until
	 * they do, while it nests by its task.
	 */
	parent: { id: string | null } | null;
	/**
	 * The lane orchestrator that handed it its task with `splates add --agent`:
	 * it answers to the person, as any conversation does, and that one only
	 * hears when it stops, and may wake, stop or remove it. Set when it
	 * starts, and kept once the task is gone.
	 */
	startedBy: string | null;
	/**
	 * The `version:` of the project's splates skill as it started, which the
	 * Stats page tells adherence apart by; null when it had none, or for a log
	 * written before it was kept.
	 */
	skill: string | null;
	/**
	 * Started on the agent and model a queued task or `splates add --agent`
	 * assigned, rather than ones the person picked, so a new conversation does not start
	 * where this one left its settings.
	 */
	assigned: boolean;
	/**
	 * Autopick is still deciding its agent: it shows the agent the rules
	 * fall back on with no judge until the pick lands, and opens none before.
	 */
	picking: boolean;
	/**
	 * What Autopick set it to, and from what lineup, once it has; null for one
	 * it did not start, or before it decided.
	 */
	autoPick: AutopickMark | null;
	/**
	 * Started by the server's queue or a hook, so its agent waits while
	 * starts are paused; the person's own conversations never do.
	 */
	// Read from `capped` in logs written before it was renamed.
	automatic: boolean;
	/**
	 * The queued task it is held for, out of the line for a place until the
	 * queue starts that task and gives it its worktree; null otherwise.
	 */
	heldForTask: number | null;
	/**
	 * The queued task the person started this live conversation on while it
	 * waits or is blocked; handed the task when the queue starts it; null otherwise.
	 */
	queuedTask: number | null;
	/**
	 * The agent ended a turn the person has not seen yet: set as each turn
	 * ends, and cleared once the page shows it.
	 */
	unread: boolean;
	/**
	 * How many of its messages, those not queued, the person had seen when it
	 * was last marked read: an unread one opens at the one after.
	 */
	seen: number;
	/**
	 * How many of its messages, those not queued, the person has read, by
	 * their reaching the foot of the page's view: it opens at the one after.
	 * Null for one the page has yet to report on, which opens at the foot, or
	 * at `seen` when unread.
	 */
	read: number | null;
	/**
	 * When the person last had it open, to the few minutes the log keeps it
	 * to, so a restart still knows how long they have been away; null until
	 * the page first reports a visit.
	 */
	visited: string | null;
	/** What its task is for, as the page told the person each time they came back to it. */
	reminders: Reminder[];
	/**
	 * Where the last checkpoint asked stands, kept in the log so a restart
	 * still shows it; null when none was, or once the work went on past it.
	 */
	checkpoint: Checkpoint | null;
	/**
	 * Whether the checkpoint asked is the person's pause, which Power leaves
	 * alone and nothing resumes: forgotten once it ends.
	 */
	pausing: boolean;
	/**
	 * Why a worker budget hard stop asked the checkpoint, like `daily limit
	 * $5.00 reached`, kept in the log so a restart leaves it for the budget
	 * to carry on once it allows again; null for any other checkpoint, and
	 * once the work went on past it.
	 */
	budgetStop: string | null;
	/** What a message said now would do, so the page places it as the server will. */
	taking: Taking;
	usage: Usage;
	/** The commands the agent left in the background, oldest first. */
	background: Background[];
	/**
	 * Its agent starts a turn of its own when a command it left in the
	 * background ends, as Claude does; absent for one that never comes back
	 * for them, as Codex, or until its first turn ends and says so.
	 */
	wakes?: true;
	/** The signals its agent waits on or waited on, in the order it began each. */
	signals: SignalWait[];
	/** When its agent took and freed a slot under the machine's limit, oldest first; absent for none. */
	slots?: SlotEvent[];
	/**
	 * The person took it up again after it freed its slot, and whether that
	 * pushed the slots over the limit; cleared once it frees its slot again.
	 * Absent while it was not.
	 */
	reengaged?: Reengaged;
	/** The signal probes its agent started, in the order it started each. */
	probes: SignalProbe[];
	/** The evals its agent ran with `bin/evals run`, in the order each started. */
	evals?: EvalRun[];
	/**
	 * Its agent ran a live eval (`bin/evals run`), kept on summaries where
	 * `evals` is omitted so lists can mark it as an eval conversation. Absent
	 * for any other.
	 */
	hasEvals?: true;
	/** The files its agent kept as its outputs, in the order first added, removed ones too. */
	artifacts: Artifact[];
	/**
	 * Set when this is only a summary, as a listing sends every conversation:
	 * read `GET /api/conversations/<id>` for its tool calls, thoughts and
	 * commands.
	 */
	summary?: true;
	/**
	 * Monotonic revision stamped per conversation instance and carried on
	 * summaries, so the page can verify in O(1) whether a cached full copy
	 * still matches the server's latest state (including fields omitted from
	 * summaries, and invalidating cleanly across server restarts).
	 */
	revision?: string;
	/**
	 * The person's automation that started it, by its id, as an agent hook
	 * on a task event or a schedule, run by hand or not, so the page lists it
	 * among the automations. Absent for any other.
	 */
	automation?: string;
	/**
	 * The ship, by its id, whose adoption task it runs, so the page marks it
	 * with a ship. Absent for any other.
	 */
	ship?: string;
	/**
	 * The replacement conversation that took over after an automatic
	 * handoff; absent when this conversation was not handed off to one.
	 */
	handedOffTo?: string;
	/**
	 * Plain-English reason why this conversation was automatically handed off
	 * to `handedOffTo`; absent when not handed off or logged before reasons
	 * were kept.
	 */
	handedOffReason?: string;
	/**
	 * The origin conversation and reason when this conversation started as an
	 * automatic handoff; absent otherwise.
	 */
	handedOffFrom?: AutoHandoffFrom;
	/**
	 * Plan keys already exhausted earlier in an automatic quota handoff chain,
	 * used to prevent crash-looping back onto spent plans; absent otherwise.
	 */
	handoffChain?: string[];
}

/** Provenance on a conversation started by an automatic handoff. */
export interface AutoHandoffFrom {
	/** The origin conversation that handed off to this one. */
	id: string;
	/** Plain-English reason why the automatic handoff happened. */
	reason: string;
	/** The origin conversation's agent id, when known. */
	agent?: string;
	/** When the handoff happened, as an ISO timestamp. */
	at?: string;
}

/**
 * Where the agent is: `stopped` and `failed` have no process, and the next
 * prompt resumes the session in a new one.
 */
/** What Autopick set a conversation to, and why, as its log keeps it. */
/**
 * Why Autopick moved a conversation after it started: the judge read what
 * the person said as needing more, the first answer asked back, or the
 * person switched Autopick on and it looked afresh.
 */
export type LiftReason = "judged" | "asked-back" | "switched";

export interface AutopickSet {
	/** The id of the lineup its cell sent it to; null before it took one, as for a conversation switched on that it has yet to look at. */
	lineup?: string | null;
	/** On picks before lineups, the index of the rule it took. */
	rule?: number | null;
	/** The kind and depth it was taken for; null when the judge was unsure. */
	kind: string | null;
	depth: string | null;
	/** How settled the behavior was; absent on older picks. */
	clarity?: string | null;
	agent: string;
	/** By the roster's id; null for the agent's own. */
	model: string | null;
	effort: string | null;
}

/** A conversation's Autopick, and whether the person has moved off it since. */
interface AutopickMark extends AutopickSet {
	/** The person set the model or effort since, or switched it off, which then stands. */
	overridden: boolean;
	/**
	 * The person switched it on: the next message they say is judged with
	 * all they said before, and the conversation moves to the rules' pick
	 * for it, down as well as up, on the agent it runs.
	 */
	rejudge?: true;
	/** The person chose the model, when starting or since: Autopick moves its effort, never the model. */
	keepModel?: true;
}

/**
 * What Autopick holds for `state` once the person switches it `on` or off:
 * on, to judge their next message afresh, keeping what it picked before, if
 * anything, or, already on, as it is, the model kept when `keepModel`; off, what it picked, overridden, or nothing for a conversation it
 * never picked for.
 */
export function switched(
	state: Pick<ConversationState, "autoPick" | "agent">,
	on: boolean,
	keepModel = false,
): AutopickMark | null {
	const { autoPick } = state;
	if (!on) {
		return autoPick === null ? null : { ...autoPick, overridden: true };
	}
	if (autoPick !== null && !autoPick.overridden) {
		return keepModel && !autoPick.keepModel
			? { ...autoPick, keepModel: true }
			: autoPick;
	}
	return {
		...(autoPick ?? {
			lineup: null,
			kind: null,
			depth: null,
			model: null,
			effort: null,
		}),
		agent: state.agent,
		overridden: false,
		rejudge: true,
		...(keepModel ? { keepModel: true as const } : {}),
	};
}

/** What Autopick holds once it moved `before` to `pick`: a model the person kept, still kept. */
export function lifted(
	before: AutopickMark | null,
	pick: AutopickSet,
): AutopickMark {
	return {
		...pick,
		overridden: false,
		...(before?.keepModel ? { keepModel: true as const } : {}),
	};
}

export type Status = "starting" | "idle" | "running" | "stopped" | "failed";

/**
 * What a message said to a conversation would do: `start` a turn of its own,
 * `steer` into the running turn, or `queue` for the turn's end.
 */
export type Taking = "start" | "steer" | "queue";

/** How long an agent sits idle before splates stops its process. */
export const IDLE_STOP = Duration.mins(30);

/**
 * The `told` of a message `splates server` said itself, as to the agent of a
 * running lane's task: compare a message's `told` to it to name the server
 * rather than another conversation.
 */
export const SERVER_TOLD = "splates";

/**
 * Where a checkpoint stands: asked of the agent, done once its turn ends,
 * failed with the turn, or unanswered after `CHECKPOINT_WAIT`.
 */
export type Checkpoint = "asked" | "done" | "failed" | "unanswered";

/**
 * What follows a checkpoint once every agent is done: `splates server` restarts
 * and tells each to carry on, or shuts down, and its next start does.
 */
export type After = "resume" | "shutdown";

/** One turn's worth of words, the person's or the agent's. */
export interface Message {
	role: "user" | "agent";
	parts: Part[];
	/** The agent's plan, as last sent; null when it sent none. */
	plan: Step[] | null;
	/** When it began and last moved; null in a log too old to say. */
	at: string | null;
	until: string | null;
	/**
	 * Said while the agent worked, to an agent that cannot take it mid-turn:
	 * it goes out when the turn ends.
	 */
	queued?: true;
	/** When a queued prompt reached the agent; absent for prompts sent immediately or old logs. */
	sentAt?: string;
	/** When the person stopped the agent's turn, for one they stopped. */
	stopped?: string;
	/** When the connection to the agent was lost mid-turn, for one it cut short. */
	interrupted?: string;
	/** Said while the agent worked, and taken into the turn it was running. */
	steered?: true;
	/**
	 * The conversation that said it with `splates tell`, or `SERVER_TOLD`
	 * for `splates server`, for one the person did not say.
	 */
	told?: string;
	/** Said into the mic rather than typed. */
	dictated?: true;
	/** The id the page gave it as it sent it, so it knows its own copy when it comes back. */
	id?: string;
	// Set only by the page, on its own copy, never by the server.
	/**
	 * Set while it is on its way: when the page sent it, as epoch ms, which
	 * the line under it counts its timeout from.
	 */
	sending?: number;
}

/** One piece of what someone in a conversation said or did. */
export type Part =
	/**
	 * `at` is when the agent began saying it, where the server knows;
	 * `message` is the agent's id for its latest message here, if it gave one;
	 * `ended` says a command the agent waited on in the background finished
	 * after it, so what it says next starts new words.
	 */
	| {
			type: "text";
			text: string;
			at?: string | null;
			message?: string | null;
			ended?: boolean;
	  }
	/** `at` is when the agent began it; null in a log too old to say. */
	| {
			type: "thought";
			text: string;
			at: string | null;
			message?: string | null;
	  }
	| ({ type: "image" } & Image)
	| ({ type: "file" } & Attached)
	| Tool
	| Compaction;

/** An image the person sent, kept beside the conversation's log as `name`. */
export interface Image {
	name: string;
	mimeType: string;
	/**
	 * Preview URL to display while the image uploads.
	 */
	url?: string;
}

/**
 * A file the person sent, other than an image the agent sees, kept beside
 * the conversation's log as `name`; the agent is sent a link to it.
 */
export interface Attached extends Image {
	/** What the person called it. */
	title: string;
}

/** A file the person sent, as the page sends it, before it is kept. */
/** Where the person said something on the page: its phone layout or its wide one. */
export type Device = "phone" | "desktop";

export const DEVICES: readonly Device[] = ["phone", "desktop"];

/** The header a prompt from the page names its `Device` in. */
export const FROM_HEADER = "splates-from";

export type Upload =
	| {
			/** What the person called it. */
			title: string;
			mimeType: string;
			bytes: Uint8Array;
	  }
	| {
			/** What the person called it. */
			title: string;
			mimeType: string;
			/** Pre-staged file on disk from `/api/uploads`, moved without buffering in RAM. */
			stagedPath: string;
			sha256: string;
			size: number;
			/** Removes the staging directory once moved or discarded. */
			dispose?: () => Promise<void>;
	  };

/** What the person sent with their words, as their message holds it. */
export type Sent = Extract<Part, { type: "image" | "file" }>;

/** A tool call the agent made, as much of it as the page shows. */
export interface Tool {
	type: "tool";
	id: string;
	title: string;
	status: "pending" | "in_progress" | "completed" | "failed";
	/** What ACP says it does: read, edit, execute, search, think, and so on. */
	kind: string | null;
	/** The command it runs, for one that runs one. */
	command: string | null;
	/** What it searches for or fetches, as its input names it: a pattern, a query or a URL. */
	target: string | null;
	/** The end of what it printed, at most `TOOL_CHARS`. */
	output: string;
	/** The reported process exit code; absent until reported, or in older state. */
	exitCode?: number;
	/** The changes it made to files. */
	edits: Edit[];
	/** The files it touched. */
	paths: string[];
	/** The subagent's tool call it was made under, if one made it. */
	parent: string | null;
	/**
	 * For a call that starts a subagent, as Claude's Agent tool: its type and
	 * the model it was asked to run on, each null when the call names none.
	 */
	subagent?: { type: string | null; model: string | null };
	/** When it began and finished; null in a log too old to say, or until it has. */
	at: string | null;
	until: string | null;
	/** What a command did to git that it should not have. */
	flags: Flag[];
	/** How the person answered the agent asking to make it; null when it never asked. */
	decision: Decision | null;
	/**
	 * For a call that left its command running in the background, as Claude's
	 * Bash with `run_in_background`, how that command went: kept once it ends,
	 * as the thread's line for it says.
	 */
	background?: Backgrounded;
}

/** How a command a tool call left in the background went. */
interface Backgrounded {
	/** The agent's id for it, as the conversation's `Background` names it. */
	id: string;
	state: BackgroundState;
	/** What it exited with, once the agent says; null until then, or when it never does. */
	exitCode: number | null;
	/** When it ended; null until it has, or in a log too old to say. */
	until: string | null;
}

/**
 * The agent folding its context into a summary, as Claude does at its
 * window's limit or on `/compact`: what came before it is only remembered as
 * that summary from then on.
 */
export interface Compaction {
	type: "compaction";
	id: string;
	status: "in_progress" | "completed" | "failed";
	/** Whether the agent compacted on its own, at its limit, or was told to; null until it says. */
	trigger: "automatic" | "manual" | null;
	/** Tokens in context before and after; null until the agent says. */
	before: number | null;
	after: number | null;
	/** What the agent kept of the thread above the line; null until it says, or when it does not. */
	summary: string | null;
	/** When it began and finished; null in a log too old to say, or until it has. */
	at: string | null;
	until: string | null;
}

/**
 * A command the agent left running in the background, as Claude's Bash with
 * `run_in_background`, kept once it ends until the agent's process does.
 */
export interface Background {
	/** The agent's id for it, which stopping it names. */
	id: string;
	/** What the agent said it is for. */
	name: string;
	/** The command it runs, from the tool call that started it; null when unknown. */
	command: string | null;
	/**
	 * The subagent whose call started it, by that subagent's tool call; null
	 * for one the agent started itself, or when the call is unknown.
	 */
	subagent: { id: string; title: string } | null;
	state: BackgroundState;
	/** The file the agent writes what it prints to; null until it says. */
	output: string | null;
	/** False for one that cannot be stopped from here; absent when it can. */
	canStop?: false;
	/**
	 * The process splates found the agent left running, which no agent
	 * reported; absent for one the agent reported.
	 */
	pid?: number;
}

export type BackgroundState = "running" | "completed" | "failed" | "stopped";

/**
 * The commands still running that the agent will come back for once they
 * end, so the conversation waits on them. A process splates found, or one
 * left by an agent that never comes back for them, is only left running.
 */
export function awaited(
	state: Pick<ConversationState, "background" | "wakes">,
): Background[] {
	return state.wakes === true
		? state.background.filter(
				(each) => each.state === "running" && each.pid === undefined,
			)
		: [];
}

/** The commands still running that the agent will not come back for. */
export function leftRunning(
	state: Pick<ConversationState, "background" | "wakes">,
): Background[] {
	const waits = new Set(awaited(state));
	return state.background.filter(
		(each) => each.state === "running" && !waits.has(each),
	);
}

/** What a task is for, as its record said it when the person came back to its conversation. */
export interface ReminderCard {
	task: string;
	/** The one line that says what the task does. */
	line: string;
	/** Its Before, as markdown; "" when it has none. */
	before: string;
	/** The rest of its After, as markdown; "" when the line is all of it. */
	after: string;
}

/** A card put in the thread as the person came back to the conversation. */
export interface Reminder extends ReminderCard {
	at: string;
	/** When the person last had the conversation open. */
	since: string;
}

/** How the person answered an agent asking permission for a tool call. */
export interface Decision {
	/** When permission was requested; absent in older logs. */
	askedAt?: string;
	/** The option they picked; null for an ask dismissed, as by stopping the turn. */
	option: { name: string; kind: string } | null;
	at: string;
}

/** A change to one file: `old` is null for a file the edit created. */
export interface Edit {
	path: string;
	old: string | null;
	new: string;
}

/** A step of the agent's plan for the turn. */
export interface Step {
	text: string;
	status: "pending" | "in_progress" | "completed";
}

/** A field of a question an agent asks, answered with one of `choices` or in words. */
export interface Field {
	key: string;
	title: string;
	description: string | null;
	/** Absent for a field answered in words. */
	choices:
		| { value: string; title: string; description: string | null }[]
		| null;
}

/** What the agent is waiting on the person for, since `at`. */
export type Ask = Asked & { at: string };

/** What the agent asks, before it is stamped with when. */
export type Asked =
	| {
			type: "permission";
			id: string;
			title: string;
			options: { id: string; name: string; kind: string }[];
	  }
	| { type: "question"; id: string; message: string; fields: Field[] };

/** How an `Ask` was answered. */
export type Answer =
	| { type: "permission"; option: string }
	| { type: "question"; values: Record<string, string> }
	| { type: "dismiss" };

/** A choice the agent offers for the session, like its model. */
export interface Setting {
	id: string;
	name: string;
	/**
	 * A pick among its options, or an on/off toggle, like fast mode, whose
	 * options are `on` and `off`.
	 */
	type: "select" | "boolean";
	/** What it sets, as ACP names it: mode, model, thought_level, or its own. */
	category: string | null;
	current: string;
	options: { value: string; name: string; description: string | null }[];
}

/** A command the agent runs when a message starts with `/` and its name. */
export interface Command {
	name: string;
	description: string;
	/** What to write after its name, for one that takes input. */
	hint: string | null;
}

/** What a session has used, as far as its agent says. */
export interface Usage {
	/** OpenCode draft ACP observations, separate from legacy accounting. */
	opencode?: OpenCodeUsage;
	/** Tokens in the context window, of the most it holds; null until said. */
	context: { used: number; size: number } | null;
	/** Tokens read over every turn the agent counted, those from cache among them. */
	input: number;
	/** Of `input`, those read from cache. */
	cached: number;
	/** Tokens written over every turn the agent counted. */
	output: number;
	/**
	 * What the session cost, over every process it ran in; null for an agent
	 * that never says, as Codex does not.
	 */
	cost: {
		amount: number;
		currency: string;
		/**
		 * What the agent last said it had cost: Claude counts from naught in
		 * each new process, so a figure below it starts a new count.
		 */
		said: number;
	} | null;
	/** The plan's windows of use, as the agent last said; none from Codex. */
	limits: Limit[];
}

/**
 * One window of the plan's use, as Claude says with each reply: the account's,
 * not the session's, so every conversation with the agent shares it.
 */
export interface Limit {
	/** As Claude names it: `five_hour`, `seven_day`, `seven_day_opus`. */
	window: string;
	/** How much of it is used, from 0 to 1. */
	used: number;
	/** When it starts over, as an ISO timestamp; null when the agent does not say. */
	resets: string | null;
	/** When the agent said so; null in logs written before it was kept. */
	at: string | null;
}

/** A conversation as it starts, before its agent has said anything. */
export function blank(
	id: string,
	agent: string,
	task: string | null,
	createdAt: string,
	base: string | null = null,
	caller: string | null = null,
	assigned = false,
	startedBy: string | null = null,
	scratch = false,
): ConversationState {
	return {
		id,
		agent,
		task,
		...(scratch ? { scratch: true as const } : {}),
		lastTask: task,
		lastBase: task === null ? null : base,
		lastCaller: task === null ? null : caller,
		title: null,
		name: null,
		status: "starting",
		error: null,
		stoppedIdle: null,
		queue: null,
		messages: [],
		events: [],
		ask: null,
		settings: [],
		commands: [],
		createdAt,
		archived: false,
		archivedAt: null,
		archivedWith: null,
		pinned: false,
		rig: null,
		parent: null,
		startedBy,
		skill: null,
		assigned,
		picking: false,
		autoPick: null,
		automatic: false,
		heldForTask: null,
		queuedTask: null,
		unread: false,
		seen: 0,
		read: null,
		visited: null,
		reminders: [],
		checkpoint: null,
		pausing: false,
		budgetStop: null,
		taking: "start",
		usage: {
			...unused(),
			...(agent === "opencode"
				? { opencode: { turns: [], costAt: null, retry: null } }
				: {}),
		},
		background: [],
		signals: [],
		probes: [],
		evals: [],
		artifacts: [],
	};
}

/**
 * `state` as a listing sends it: a summary, since the
 * page shows little of one until it is opened, and its events and messages
 * are most of what every conversation weighs. ⌘K searches the rest on the
 * server (see `saidIn`).
 */
export function listed(state: ConversationState): ConversationState {
	return {
		...state,
		// An archived one's composer menus, read whole once it is opened, weigh
		// more than the rest of an archive together.
		...(state.archived ? { settings: [], commands: [] } : {}),
		// Only the open thread reads events, from the conversation read whole;
		// a merge's failed tests made them half of what a listing weighed.
		events: [],
		evals: [],
		// The thread alone shows when it took and freed slots.
		...(state.slots === undefined ? {} : { slots: [] }),
		...(state.hasEvals === true || (state.evals?.length ?? 0) > 0
			? { hasEvals: true as const }
			: {}),
		messages: state.messages.flatMap((message, at, all) =>
			summarized(message, at === all.length - 1, all[at + 1]?.role === "user"),
		),
		summary: true,
	};
}

/**
 * What a summary keeps of `message`, for the rows that read a closed
 * conversation: each user message's words, which tell a question answered
 * and its copy sent; the agent's last words, which end on its report or card;
 * and those before a reply when they ask cards, which the reply may answer.
 */
function summarized(
	message: Message,
	last: boolean,
	replied: boolean,
): Message[] {
	if (message.role === "user") {
		return [
			{
				...message,
				parts: message.parts.filter((part) => part.type === "text"),
			},
		];
	}
	if (!last && !replied) {
		return [];
	}
	const words = message.parts.findLast(
		(part) => part.type === "text" && part.text.trim() !== "",
	);
	if (
		!last &&
		(words?.type !== "text" ||
			!stretches(words.text).some((each) => each.type === "questions"))
	) {
		return [];
	}
	return [{ ...message, parts: words === undefined ? [] : [words] }];
}

/**
 * Moves `state` onto `agent`, as Auto's pick does before any session opens,
 * keeping the usage only OpenCode tracks for OpenCode.
 */
export function runOn(state: ConversationState, agent: string): void {
	state.agent = agent;
	if (agent === "opencode") {
		state.usage.opencode ??= { turns: [], costAt: null, retry: null };
	} else {
		delete state.usage.opencode;
	}
}

/**
 * Who added the task a conversation moves to, as it keeps it: kept from
 * before for none, and none for the task it was moved away from in the list,
 * whose caller it was cut loose from.
 */
export function callerAfter(
	state: Pick<ConversationState, "lastCaller" | "lastTask" | "parent">,
	task: string | null,
	caller: string | null,
): string | null {
	if (task === null) {
		return state.lastCaller;
	}
	return state.parent !== null && task === state.lastTask ? null : caller;
}
