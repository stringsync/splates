import type { CommandLogSpec } from "./command-logs";
import type { Routes } from "./run";
import type { Scrubber } from "./scrubber";
import type { ConfiguredSources } from "./session-sources";

/** What the control window is opened with. */
export interface OpenOptions {
	grantMic: boolean;
	/** Where the working tab goes once the side panel is open. */
	workingUrl: string;
	scrubber?: Scrubber;
	docker?: string;
	tails?: string[];
	/** Each `--logs` source, run once the recording stops. */
	logs?: CommandLogSpec[];
	/** Open the control window idle: nothing is captured or written until its Start button is pressed. */
	staged?: boolean;
	/** The session is narrated by remarks, not a mic: the control window opens none. */
	noMic?: boolean;
	/** OpenAI key for the live transcript shown while recording; without it nothing is shown live. */
	liveKey?: string;
	/** The most frames per second the screencast sends; the default is `DEFAULT_MAX_FPS`. */
	fps?: number;
	/** Send no frames at all, so the window browses with nothing recording it: the bench's baseline. */
	noScreencast?: boolean;
}

export interface RecorderServerOptions {
	routes?: Routes;
	baseName?: string;
	/** Pick a fresh unused random name after each clip instead of incrementing `baseName-2`, `baseName-3`. */
	randomNames?: boolean;
	/** How long a closed control panel may take to come back before rec ends; defaults to `PANEL_RECONNECT_GRACE_MS`. */
	panelGraceMs?: number;
	usedNames?: ReadonlySet<string>;
	/** Optional name picker used when re-randomizing or rerolling; defaults to `suggestName`. */
	pickName?: (used: ReadonlySet<string>) => string;
	/** Configured extra log sources, shown in the panel's Next Recording context. */
	sources?: ConfiguredSources;
	/** The file holding the mic the person chose; without it the choice is not remembered. */
	micFile?: string;
	/** The names of saved sessions whose transcript and moments are still being written, for `rec status`. */
	processing?: () => string[];
}
