import type { AgentPick } from "../models";

/** The read-only review prompt for a saved rec session. */
export function recPrompt(name: string): string {
	return `Look into the rec session #rec:${name} with the rec skill and tell me what you see. Don't act on it yet: no tasks, lanes or code changes until I answer. Suggest what to do next, and ask how to move forward as numbered splates questions with your pick marked.`;
}

/** One thing rec can follow besides the page: a running container or a log file. */
export interface RecSource {
	kind: "docker" | "file";
	/** A container's name, or a file's path. */
	name: string;
	/** A container's Compose project, when it has one. */
	project?: string;
}

/** What rec says about itself while it runs; the fields past `recording` come with newer rec. */
export interface RecStatus {
	running: boolean;
	name?: string;
	recording?: boolean;
	/** Wall-clock ms the recording began. */
	startedAt?: number;
	mic?: "on" | "off";
	laser?: boolean;
	/** Sessions rec is still transcribing or ranking; absent from an older rec. */
	processing?: string[];
	/** How the last recording ended; absent before one has, and from an older rec. */
	lastOutcome?:
		| { status: "saved"; name: string }
		| { status: "failed"; reason: string };
}

/** What the Rec page shows. */
export interface RecState {
	/** Whether `rec` runs as a command on the server's machine. */
	available: boolean;
	/** The machine Chrome opens on. */
	host: string;
	/** Whether the page asking is open on that machine, so the Chrome rec opens is in front of the user; false through a tunnel. */
	here?: boolean;
	status: RecStatus;
	/** The Compose project of the folder this server runs in: its group is listed first. */
	project?: string;
	/** Running Docker containers; log files are the person's to add. */
	sources: RecSource[];
	/** Why Docker's containers could not be listed. */
	sourcesError?: string;
	/** The log sources the project's `splates.config.ts` offers, under `rec.logs`. */
	logs?: RecLogChoice[];
	/** Why the project's `rec.logs` could not be read. */
	logsError?: string;
	/** Server-synced auto-send setting for the current or next recording launch. */
	autoSend?: RecAutoSend;
}

/** Server-synced opt-in auto-send state for saved rec clips. */
export interface RecAutoSend {
	/** Whether clips automatically start an agent review conversation once processed. */
	enabled: boolean;
	/** Which agent/model/effort to start, or null for Autopick. */
	agent: AgentPick | null;
	/** Clip names whose auto-send was cancelled while processing. */
	cancelled: string[];
	/** Clip names for which an auto-send conversation was already started. */
	dispatched: string[];
}

/** A log source a project declares, as the Rec page offers it. */
export interface RecLogChoice {
	name: string;
	/** What the page calls it; the name when absent. */
	label?: string;
	/** The shell command rec runs for it at Stop. */
	command: string;
}

/** What opening rec asks for. */
export interface RecOpen {
	name: string;
	/** Pick a fresh unused random name after each clip instead of incrementing `name-2`, `name-3`. */
	randomNames?: boolean;
	url: string;
	/** Container names to follow. */
	docker: string[];
	/** Log file paths to follow. */
	tails: string[];
	/** Names of the project's declared log sources to fetch at Stop. */
	logs?: string[];
	/** Initial auto-send toggle and agent choice when opening rec. */
	autoSend?: { enabled: boolean; agent: AgentPick | null };
}

/** One saved session, as the history lists it. */
export interface RecSessionSummary {
	name: string;
	folder: string;
	/** Wall-clock ms the recording began. */
	startedAt: number;
	/** Seconds of recording. */
	length: number;
	/** Bytes on disk. */
	size: number;
	moments: number;
	/** What was said at the top moment, else the first thing said. */
	topSaid?: string;
}

/** Every saved session, newest first, and how full rec's store is. */
export interface RecSessions {
	sessions: RecSessionSummary[];
	totalSize: number;
	limit: number;
	/** What rec does when the store is full, in rec's words. */
	policy: string;
}

/** What kind of thing a timeline entry is. */
export type RecEntryKind =
	| "said"
	| "remark"
	| "route"
	| "pointer"
	| "snapshot"
	| "console"
	| "network"
	| "server";

/** One row of a session's timeline, in video seconds. */
export interface RecTimelineEntry {
	at: number;
	kind: RecEntryKind;
	text: string;
	/** Who wrote a remark: the person in the panel (`typed remark:`) or an agent (`remark:`). */
	by?: "person" | "agent";
	/** Where it came from, such as a log file name. */
	source?: string;
	error: boolean;
}

/** A moment of a session, times in wall-clock ms like the rest of rec's files. */
export interface RecMoment {
	rank: number;
	start: number;
	end: number;
	score: number;
	said?: string;
	pointed?: string;
	still?: string;
	signals: {
		at: number;
		signal: string;
		source: string;
		detail: Record<string, unknown>;
	}[];
}

/** A session with what its page shows. */
export interface RecSessionDetail extends RecSessionSummary {
	moments: number;
	momentList: RecMoment[];
	/** The timeline file's text. */
	timeline?: string;
	/** Moments, pointers, routes and log lines together, in video time. */
	entries: RecTimelineEntry[];
	/** File names, each served under the session. */
	stills: string[];
	logs: string[];
	/** Whether the recording file is there to play. */
	video: boolean;
	/** Each command log source, as its last fetch went; absent when it had none. */
	commandLogs?: RecCommandLog[];
}

/** A command log source of a session (`rec --logs`), as its manifest records it. */
export interface RecCommandLog {
	name: string;
	/** `cut` when rec's time or line cap stopped it. */
	status: "pending" | "ok" | "cut" | "failed";
	/** Why it failed or was cut. */
	note?: string;
	/** The command that fetches it again. */
	retry?: string;
}

/** A hit of the history's search. */
export interface RecSessionMatch {
	name: string;
	in: "name" | "said";
	snippet: string;
}
