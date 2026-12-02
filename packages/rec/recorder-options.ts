import type { CommandLogSpec } from "./command-logs";
import type { Routes } from "./run";
import type { Scrubber } from "./scrubber";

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
	/** How long a closed control panel may take to come back before rec ends; defaults to `PANEL_RECONNECT_GRACE_MS`. */
	panelGraceMs?: number;
	usedNames?: ReadonlySet<string>;
	/** The file holding the mic the person chose; without it the choice is not remembered. */
	micFile?: string;
	/** The names of saved sessions whose transcript and moments are still being written, for `rec status`. */
	processing?: () => string[];
}
