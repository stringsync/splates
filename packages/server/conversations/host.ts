import type { Events } from "core/events";
import type { IdProvider } from "core/id";
import type { Logger } from "core/log";
import type { Fs, Lock } from "core/system";
import type { Timer, WallClock } from "core/time";
import type { Agent, Launch, Launcher, Watch } from "../agents";
import type {
	ArtifactLimits,
	ArtifactRoom,
	Artifacts,
	InlineMediaScanOptions,
} from "../artifacts";
import type { JudgeFor } from "../autopick";
import type { DecisionRecorder } from "../decisions";
import type { Reach } from "../projects";
import type { Outcomes } from "../stats";
import type { Storage } from "../storage";
import type { LocalMediaStore } from "../uploads";
import type { Grant, WorkerMachine } from "../workers";
import type { ConversationLog } from "./conversation-log";
import type {
	AutopickSet,
	ConversationState,
	LiftReason,
	Message,
	QueueSpot,
} from "./state";

/**
 * What a conversation's parts, its connection, its turns and its background
 * commands, share of it: its state and log, and the few things they do to
 * the whole. `Conversation` implements it.
 */
export interface ConversationHost {
	readonly state: ConversationState;
	/** The files its agent kept as its outputs, read and changed here. */
	readonly artifacts: Artifacts;
	/**
	 * The person set the model or effort since the last turn ended, which
	 * Autopick leaves alone for the turn under way; a turn's end clears it.
	 */
	personChose: boolean;
	readonly log: ConversationLog;
	readonly events: Events<ConversationEvents>;
	/** What runs it; null when its agent is no longer known. */
	get agent(): Agent | null;
	/** Where it runs; null for a log too old to say. */
	readonly cwd: string | null;
	/** Under way while the agent starts or comes back, for a prompt to wait on. */
	readonly opening: Promise<void> | null;
	/** Whether the conversation is stopping off a removed worktree once the turn ends. */
	readonly leavingWorktree: boolean;
	now(): string;
	set(next: Partial<ConversationState>): void;
	changed(): void;
	/** A turn ended, with `error` for one that failed. */
	ended(error: string | null): void;
	/** Ends the agent's process, with `error` for one that failed. */
	close(error: string | null): Promise<void>;
	/** Brings a stopped conversation back: a new process, the same session or a new one. */
	resume(): Promise<void>;
	/** Back on the list, stopped until the next prompt. */
	unarchive(): Promise<void>;
	/** Marks it `unread` or not. */
	flag(unread: boolean): void;
	/** Captures validated local media referenced in the latest agent reply. */
	captureMedia(opts?: InlineMediaScanOptions): Promise<void>;
	/** Consumes a one-shot planning hint settled at start, or returns null when none is pending. */
	takeOpeningHint(): string | null;
	/** Sets `settings`, by id, as Autopick moves it up to `pick`. */
	lift(
		settings: Record<string, string>,
		pick: AutopickSet,
		why?: LiftReason,
	): Promise<void>;
}

/**
 * Autopick's second look at `said`, what the person says next in
 * `conversation`, before its agent reads it: it may move the conversation
 * up with `lift`.
 */
export type Lift = (
	conversation: ConversationHost,
	said: readonly Message[],
) => Promise<void>;

export type ConversationEvents = {
	changed: undefined;
	chosen: string;
	"rig-released": NonNullable<ConversationState["rig"]>;
	"signal-unsubscribed": string;
};

/** What every conversation in a repo is made with. */
export interface ConversationDeps {
	/** Run processes whose lifetime is managed by conversation attachments. */
	attachedRigPids?: () => Promise<number[]>;
	fs: Fs;
	/** Kimi Code's home (`~/.kimi-code`), whose session logs supply its tokens. */
	kimiHome?: string;
	/** Antigravity's home (`~/.gemini/antigravity-cli`), whose transcripts name its backgrounded commands' tasks. */
	antigravityHome?: string;
	/**
	 * Where every conversation of the repo is kept: its log as `<id>.jsonl`,
	 * the files the person sent in it as the collection `<id>`.
	 */
	storage: Storage;
	/**
	 * Where those sit on this machine, for an agent to open: its artifacts,
	 * which are not on storage yet, among them.
	 */
	dir: string;
	/** What names the files artifacts are kept in. */
	ids: IdProvider;
	/** How many bytes of artifacts it may keep (`artifacts.ts`). */
	artifacts: ArtifactLimits;
	/** What makes room for an add across the project; none refuses one past it. */
	room?: ArtifactRoom;
	/** Local disk store for heavy media (videos and files over 16 MB); null keeps everything in storage. */
	readonly media?: LocalMediaStore | null;
	timer: Timer;
	clock: WallClock;
	/** What starts each agent, and takes one back after a restart. */
	launcher: Launcher;
	/** What an agent's process is given in its env beyond splates's own, such as the API key its CLI reads. */
	env?: (agent: Agent) => Promise<Record<string, string>>;
	/**
	 * Where each agent waits for a place on a worker before it starts, and
	 * starts there: one another agent started for a free one, one the person
	 * started for any worker up. With none, every one starts at once on
	 * `launcher`.
	 */
	placer?: ConversationPlacer;
	/** Where the agent runs, which its background commands' output is read from. */
	machine: WorkerMachine;
	/**
	 * Hold it while an agent's process starts, until it is done
	 * opening its session, so agents start one at a time.
	 */
	// Agents launched through `bunx` at once race in its install, and most die.
	starting: Lock;
	/** Where `splates server` answers, for the agent's CLI to tell it things. */
	url: string | null;
	/** What watches the agent's commands; null to leave them be. */
	watch: Watch | null;
	/** The main tree, where a conversation carries on once its worktree is gone. */
	root: string | null;
	/** The splates projects on this machine, for `#slug`. */
	projects: ProjectRoster;
	/** What looks again at what the person says in a conversation Autopick started; null for nothing. */
	lift?: Lift | null;
	/** Decision model for checking outgoing Plan and Question cards; null skips the check. */
	judge?: JudgeFor | null;
	/** Permanent prior-art index where answered question and plan cards are recorded; null skips recording. */
	decisions?: DecisionRecorder | null;
	/** Outcome log where post-merge Decided card overrules are appended; null skips recording. */
	outcomes?: Pick<Outcomes, "recordOverrule"> | null;
	/** Whether `path` is already owned by project storage and needs no copy. */
	ownsMedia?: (path: string) => boolean;
	/** Whether `task` has an active merge under way (rebase, checks, gate, or landing). */
	isMerging?: (task: string) => Promise<boolean>;
	/** Where background worker or watch failures are recorded; none by default. */
	log?: Logger;
}

/** A project's way into the machine's queue for places on workers (`Scheduler`). */
export interface ConversationPlacer {
	/**
	 * A place for the agent of conversation `id`, once its turn comes;
	 * aborting `signal` takes it out of the queue, rejecting.
	 */
	take(request: PlaceRequest, signal: AbortSignal): Promise<Placement>;
	/**
	 * Counts an agent already running on `worker` against its worker, and
	 * reaches it there; throws for a worker this server no longer knows.
	 */
	hold(request: PlaceRequest, worker: string): Hold;
	/** Where the agent of conversation `id` waits; null for one not waiting. */
	spot(id: string): QueueSpot | null;
	/** How many agents hold a slot now, and the limit; absent with no limit. */
	slots?(): { active: number; limit: number };
	/**
	 * `changed` as the queue or the places held change; `drain` with a
	 * worker's id once it starts draining.
	 */
	readonly events: Events<{ changed: undefined; drain: string }>;
}

/**
 * What asks for a place: conversation `id`'s agent, of `task`, by the
 * agent's id, which a worker must hold the key of. An automatic one, which
 * splates started on its own, waits while starts are paused; one the person
 * started goes on any worker up.
 */
export interface PlaceRequest {
	id: string;
	task: string | null;
	agent: string;
	automatic: boolean;
	/**
	 * Waits while the slot limit is reached: a queued or automatic agent's
	 * first start. The person's own, a reconnect, or one taken up again
	 * after it freed its slot go past it.
	 */
	capped?: boolean;
}

/** A place on a worker, and how to start an agent there. */
export interface Placement extends Grant {
	launch: Launch;
}

/** A place on a worker an agent already runs on, and how to take it back. */
export interface Hold extends Grant {
	/**
	 * Takes back the process `handle` names on the worker, as
	 * `Launcher.resume` does, once that worker joins.
	 */
	resume: Launcher["resume"];
}

/** The splates projects on this machine, as `Projects` lists them. */
export interface ProjectRoster {
	/** Each project, flagged `gone` when its repository is no longer there. */
	list(): Promise<(ProjectRef & { gone: boolean })[]>;
	/** What the project at `from` may do in the one at `to`. */
	reach(from: string, to: string): Promise<Reach>;
}

/** A splates project a prompt can name as `#slug`. */
export interface ProjectRef {
	slug: string;
	/** Its main tree's root. */
	root: string;
}

/**
 * `changed`, `ended` (a turn ended, however it did, or the agent failed to
 * start) and `removed` each carry a conversation's id.
 */
export type ConversationsEvents = {
	settings: undefined;
	changed: string;
	ended: string;
	removed: string;
	"rig-released": NonNullable<ConversationState["rig"]>;
	"signal-unsubscribed": string;
};
