import { Dispatcher, type Eventful } from "core/events";
import type { LaserMode, LaserShape } from "../pointer-events";
import type { ToControl } from "../protocol";

/** Default sources shown before the server sends the configured list. */
export const DEFAULT_FOLLOWING = ["Console", "network"] as const;

/**
 * Pure state machine for the rec control panel: applies server messages and
 * recording lifecycle transitions without browser globals.
 */
export class PanelStore implements Eventful<{ change: PanelState }> {
	private readonly dispatcher = new Dispatcher<{ change: PanelState }>();
	readonly events = this.dispatcher.events;
	state: PanelState;
	private signalIds = 0;
	private clipIds = 0;
	private recordingEpoch = 0;
	private lastStoppedAt = 0;

	constructor(opts: PanelStoreOptions = {}) {
		this.state = {
			phase: opts.phase ?? "staged",
			following: [...DEFAULT_FOLLOWING],
			history: [],
			expandedClipId: null,
			startedAt: 0,
			mic: opts.mic ?? "unknown",
			level: 0,
			devices: [],
			laser: "off",
			signals: [],
			speaking: null,
		};
	}

	/** Monotonic epoch for the active recording; drops late async signal thumbnails from finished clips. */
	get epoch(): number {
		return this.recordingEpoch;
	}

	/** Applies a partial state update and notifies listeners. */
	set(change: Partial<PanelState>): void {
		this.state = { ...this.state, ...change };
		this.dispatcher.dispatch("change", this.state);
	}

	/** Transitions into starting a new recording. */
	beginStart(): void {
		this.recordingEpoch++;
		this.lastStoppedAt = 0;
		this.set({
			phase: "starting",
			status: undefined,
			expandedClipId: null,
		});
	}

	/** Expands or collapses a recorded clip row in the inline session history. */
	toggleClip(id: number): void {
		this.set({
			expandedClipId: this.state.expandedClipId === id ? null : id,
		});
	}

	/** Transitions into active recording with a fresh live event list. */
	beginRecording(startedAt: number): void {
		this.set({
			phase: "recording",
			startedAt,
			status: undefined,
			signals: [],
			speaking: null,
		});
	}

	/** Transitions into saving right after the user clicks Stop. */
	beginSaving(stoppedAt: number): void {
		this.lastStoppedAt = stoppedAt;
		this.set({ phase: "saving", laser: "off", status: "Saving…" });
	}

	/** Appends a live signal if it still belongs to the active recording epoch. */
	appendSignal(
		message: Extract<ToControl, { type: "signal" }>,
		epoch: number,
		thumbnail?: string,
	): void {
		if (
			epoch !== this.recordingEpoch ||
			(this.state.phase !== "recording" && this.state.phase !== "saving")
		) {
			return;
		}
		const { type: _type, thumbnail: _raw, ...rest } = message;
		this.set({
			signals: [
				{ ...rest, id: ++this.signalIds, thumbnail },
				...this.state.signals,
			].slice(0, MAX_SIGNALS),
		});
	}

	/** Applies one control message from the server. */
	apply(
		message: Exclude<
			ToControl,
			{ type: "signal" | "mic-choice" | "stop" | "status" }
		>,
	): void {
		switch (message.type) {
			case "name":
				this.set({ name: message.name });
				return;
			case "context":
				this.set({
					following:
						message.following.length > 0
							? [...message.following]
							: [...DEFAULT_FOLLOWING],
				});
				return;
			case "laser":
				this.set({
					laser: message.on ? (message.shape ?? "arrow") : "off",
				});
				return;
			case "speech-live":
				if (this.state.phase === "recording" || this.state.phase === "saving") {
					this.set({ speaking: message.text });
				}
				return;
			case "mic-settings":
				this.set({
					status: "Allow the microphone in the new tab, then come back here",
				});
				return;
			case "saved": {
				this.recordingEpoch++;
				const durationSec = Math.max(
					0,
					Math.round((message.stoppedAt - message.startedAt) / 1000),
				);
				const clip: RecordedClip = {
					id: ++this.clipIds,
					name: message.name,
					dir: message.dir,
					durationSec,
					status: "processing",
					events: toClipEvents(this.state.signals, message.startedAt),
				};
				this.set({
					phase: "staged",
					status: undefined,
					laser: "off",
					signals: [],
					speaking: null,
					history: [clip, ...this.state.history],
				});
				return;
			}
			case "save-failed": {
				this.recordingEpoch++;
				const durationSec =
					this.state.startedAt > 0 && this.lastStoppedAt >= this.state.startedAt
						? Math.max(
								0,
								Math.round((this.lastStoppedAt - this.state.startedAt) / 1000),
							)
						: 0;
				const clip: RecordedClip = {
					id: ++this.clipIds,
					name: message.name ?? this.state.name ?? "session",
					durationSec,
					status: "failed",
					error: message.message,
					events: toClipEvents(this.state.signals, this.state.startedAt),
				};
				this.set({
					phase: "staged",
					status: undefined,
					laser: "off",
					signals: [],
					speaking: null,
					history: [clip, ...this.state.history],
				});
				return;
			}
			case "processed":
				this.updateClip(message.dir, message.name, {
					status: "saved",
					error: undefined,
				});
				return;
			case "process-failed":
				this.updateClip(message.dir, message.name, {
					status: "failed",
					error: message.reason,
				});
				return;
		}
	}

	private updateClip(
		dir: string,
		name: string,
		change: Partial<Pick<RecordedClip, "status" | "error">>,
	): void {
		const index = this.state.history.findIndex(
			(clip) =>
				clip.dir === dir || (clip.dir === undefined && clip.name === name),
		);
		if (index < 0) {
			return;
		}
		const updated = this.state.history.map((clip, i) =>
			i === index ? { ...clip, ...change } : clip,
		);
		this.set({ history: updated });
	}
}

/** Rows kept in the live list while recording. */
const MAX_SIGNALS = 100;

/** Where the panel is in a session's life. */
export type Phase = "staged" | "starting" | "recording" | "saving";

/** One row of the live list: a signal and an optional thumbnail of the page then. */
export type SignalItem = Omit<
	Extract<ToControl, { type: "signal" }>,
	"type" | "thumbnail"
> & { id: number; thumbnail?: string };

/** One compact event remembered on a stopped clip for its inline preview. */
export interface ClipEvent {
	id: number;
	/** Seconds from the clip's start. */
	offsetSec: number;
	kind: SignalItem["kind"];
	title: string;
	detail: string;
	shape?: LaserShape;
}

/** Processing lifecycle of a clip recorded in this launch. */
export type ClipStatus = "processing" | "saved" | "failed";

/** One clip recorded in the current Chrome launch. */
export interface RecordedClip {
	id: number;
	name: string;
	/** Saved directory path; absent if saving itself failed. */
	dir?: string;
	durationSec: number;
	status: ClipStatus;
	error?: string;
	events: ClipEvent[];
}

/** What the control panel shows. */
export interface PanelState {
	phase: Phase;
	name?: string;
	/** What sources the next recording will follow, shown in the zero state. */
	following: string[];
	/** Clips recorded in this Chrome launch, newest first. */
	history: RecordedClip[];
	/** Which history clip row is expanded inline, or null when all are collapsed. */
	expandedClipId: number | null;
	/** When the recorder started, in wall-clock ms; 0 before it has. */
	startedAt: number;
	/** Whether the mic is open: `unknown` until the first try settles. */
	mic: "unknown" | "on" | "off" | "none" | "muted";
	/** The mic's level, 0 to 1. */
	level: number;
	/** The microphones Chrome lists, by label; empty until the mic has been allowed. */
	devices: string[];
	/** The label of the mic in use, when it is open. */
	device?: string;
	/** Whether Option or Option+Command is held in the working tab, drawing an arrow or box. */
	laser: LaserMode;
	/** What rec noticed while recording, newest first. */
	signals: SignalItem[];
	/** The words being said right now, so far (empty until the first arrive); null when nobody is speaking. */
	speaking: string | null;
	/** A transient notice for the person: mic prompt, startup error, or saving state. */
	status?: string;
}

export interface PanelStoreOptions {
	phase?: Phase;
	mic?: PanelState["mic"];
}

function toClipEvents(signals: SignalItem[], startedAt: number): ClipEvent[] {
	return signals.map((item) => ({
		id: item.id,
		offsetSec: Math.max(0, Math.floor((item.at - startedAt) / 1000)),
		kind: item.kind,
		title: item.title,
		detail: item.detail,
		...(item.shape ? { shape: item.shape } : {}),
	}));
}
