import type { Logger } from "core/log";
import type { Fs, Ps } from "core/system";
import type { WallClock } from "core/time";
import type { BrowserLogs } from "./browser-logs";
import type { CommandLogSpec } from "./command-logs";
import type { ExtraLogs } from "./extra-logs";
import type { LiveSignals } from "./live-signals";
import type { LiveSpeech } from "./live-speech";
import type { PointerEvents } from "./pointer-events";
import type { RecorderStats, ToServer } from "./protocol";
import type { Manifest, SessionFolder } from "./session-folder";

export interface RecorderDeps {
	fs: Fs;
	ps: Ps;
	log: Logger;
	wall: WallClock;
}

/** Extra pages the server hands out, such as the bench's working page. */
export type Routes = Record<
	string,
	Response | ((request: Request) => Response | Promise<Response>)
>;

/** One recording: everything that belongs to a single Start, so the next Start shares nothing with it. */
export interface Run {
	/** The clip's display name for this run. */
	name: string;
	started: Extract<ToServer, { type: "started" }>;
	/** Resolves with the session folder once its first write is done; chunks and capture queue behind it. */
	writing: Promise<void>;
	session: SessionFolder;
	logs?: BrowserLogs;
	extra?: ExtraLogs;
	pointer?: PointerEvents;
	live?: LiveSignals;
	speech?: LiveSpeech;
	sources: { docker?: string; tails: string[]; logs?: CommandLogSpec[] };
	dropped: number;
	receivedBefore: number;
	finished: (stats: RecorderStats & { at: number }) => void;
	failed: (error: Error) => void;
	done: Promise<RecorderStats & { at: number }>;
	saved?: Promise<Manifest>;
}
