import type { IdProvider } from "core/id";
import type { Logger } from "core/log";
import type { Fs, Lock } from "core/system";
import type { Timer, WallClock } from "core/time";
import type { Agent, Launch, Launcher, Watch } from "../agents";
import type { ArtifactLimits } from "../artifacts";
import type { JudgeFor } from "../autopick";
import type { Health } from "../autopick/health";
import type { DecisionRecorder } from "../decisions";
import type { Limits, Offered } from "../models";
import type { Prices } from "../prices";
import type { Spend } from "../spend";
import type { Adherence, Outcomes } from "../stats";
import type { Storage } from "../storage";
import type { LocalMediaStore } from "../uploads";
import type { WorkerMachine } from "../workers";
import type { ConversationPlacer, ProjectRoster } from "./host";
import type { Limit } from "./state";
export interface ConversationsOptions {
	/** The ledger each finished turn's dollars are added to, priced at `prices`; none keeps no ledger. */
	spend?: { ledger: Spend; prices: Prices };
	fs?: Fs;
	/** Kimi Code's home (`~/.kimi-code`), whose session logs supply its tokens. */
	kimiHome?: string;
	/** Antigravity's home (`~/.gemini/antigravity-cli`), whose transcripts name its backgrounded commands' tasks. */
	antigravityHome?: string;
	/** Where the conversations are kept; the files in `dir`, on `fs`, by default. */
	storage?: Storage;
	/** How many bytes of artifacts each may keep; `ARTIFACT_LIMITS` by default. */
	artifacts?: ArtifactLimits;
	ids?: IdProvider;
	/** What starts agents, when nothing takes one back after a restart; this process by default. */
	launch?: Launch;
	/** What starts agents and takes them back after a restart, over `launch`: a worker. */
	launcher?: Launcher;
	/** What an agent's process is given in its env beyond splates's own, such as the API key its CLI reads. */
	env?: (agent: Agent) => Promise<Record<string, string>>;
	/**
	 * Where each agent waits for a place on a worker, which it then starts
	 * on: one another agent started for a free one, one the person started
	 * for any worker up. With none, every one starts at once on `launcher`.
	 */
	placer?: ConversationPlacer;
	/**
	 * Where agents run, which their background output is read from; this
	 * machine by default.
	 */
	machine?: WorkerMachine;
	/**
	 * Held while each agent starts, shared by every project's conversations
	 * so no two start at once; one of their own by default.
	 */
	starting?: Lock;
	timer?: Timer;
	clock?: WallClock;
	/** What watches the agents' commands for what they do to git; none by default. */
	watch?: Watch | null;
	/** Where what each agent's sessions offer is kept across projects; nowhere by default. */
	offered?: Offered | null;
	/** Where each agent's plan limits are kept across projects; nowhere by default. */
	limits?: Limits | null;
	/** Where the provider errors runs hit are kept across projects, for Autopick to avoid a failing model; nowhere by default. */
	health?: Health | null;
	/**
	 * Where how each conversation followed the splates skill is kept across
	 * projects, judged as each turn ends; nowhere by default.
	 */
	adherence?: Adherence | null;
	/**
	 * Where how each task ended is kept across projects, credited with the
	 * turn it ended in once that turn ends; nowhere by default.
	 */
	outcomes?: Outcomes | null;
	/** Permanent prior-art index where answered question and plan cards are recorded; null skips recording. */
	decisions?: DecisionRecorder | null;
	/**
	 * Asks an agent that does not send its plan's windows for them, after
	 * each of its turns; none by default.
	 */
	readLimits?: ((agent: Agent) => Promise<Limit[]>) | null;
	/**
	 * The main tree, where a conversation carries on once its task's worktree
	 * is gone, as when the task landed while `splates server` was not there to hear
	 * of it; without it, such a conversation cannot resume.
	 */
	root?: string | null;
	/**
	 * The splates projects on this machine, for a prompt's `#slug` to name one
	 * by; none by default.
	 */
	projects?: ProjectRoster | null;
	/** Whether `path` is already owned by project storage and needs no copy. */
	ownsMedia?: (path: string) => boolean;
	/** Whether `task` has an active merge under way (rebase, checks, gate, or landing). */
	isMerging?: (task: string) => Promise<boolean>;
	/** Decision model for checking outgoing Plan and Question cards; none skips the check. */
	judge?: JudgeFor | null;
	/** Local disk store for heavy media (videos and files over 16 MB). */
	media?: LocalMediaStore | null;
	/** Where background worker or watch failures are recorded; none by default. */
	log?: Logger;
}
