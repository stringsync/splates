import { Disposer, type Resource } from "core/disposable";
import { Dispatcher } from "core/events";
import { Duration, SystemTimer, sleep, type Timer } from "core/time";
import { type Cue, cueLength, playCue } from "./cue";
import {
	type AudioSink,
	type Recording,
	type RecordingEvents,
	TICK,
} from "./microphone";
import type { TapChunk, TapControl } from "./tap-worklet";

/**
 * How long the stop cue waits for the context to play again once the mic is
 * let go, as iOS pauses it while it moves the audio off recording.
 */
const SETTLE = Duration.secs(1);

/**
 * How long without an audio chunk before `BrowserRecording` begins emitting
 * `null` silence ticks. Longer than both one 100 ms worklet chunk (whose
 * 128-sample audio quanta jitter around 98.7-101.3 ms) and the start cue's
 * ~190 ms deafening window so normal recording never emits phantom `null`
 * ticks.
 */
const STALL_WATCHDOG = Duration.ms(350);

/** The level, in dBFS, that reads as silence and as full. */
const FLOOR_DB = -60;
const FULL_DB = -10;

/** Minimal surface of Safari's `navigator.audioSession` used to reset routing. */
export interface AudioSessionLike {
	type: string;
}

/** Optional hooks for testing teardown timing, silence detection, and audio session routing. */
export interface BrowserRecordingOptions {
	afterPaint?: () => Promise<void>;
	audioSession?: AudioSessionLike | undefined;
	timer?: Timer;
}

/**
 * One take from the mic, its samples encoded in the audio worklet as 100ms
 * PCM16 chunks. It keeps the screen awake while it records, and stops hearing,
 * saying why, when the page is hidden or the system takes the mic, as a call does.
 */
export class BrowserRecording implements Recording {
	private readonly disposer = new Disposer();
	private readonly dispatcher = this.disposer.use(
		new Dispatcher<RecordingEvents>(),
	);
	readonly events = this.dispatcher.events;
	private readonly afterPaint: () => Promise<void>;
	private readonly session: AudioSessionLike | undefined;
	private readonly timer: Timer;
	private watchdog: Resource | undefined;
	private wakeLock: Promise<WakeLockSentinel | undefined>;
	/** Whether to play the stop cue once the mic is let go. */
	private stopCue = false;
	private disposed = false;

	constructor(
		/**
		 * The mic's stream, for a page that records it too (a `MediaRecorder`)
		 * without opening the mic again. It stays the recording's: its tracks stop
		 * on `dispose`.
		 */
		readonly stream: MediaStream,
		private readonly context: AudioContext,
		private readonly source: AudioNode,
		private readonly tap: AudioWorkletNode,
		sink: AudioSink,
		opts?: BrowserRecordingOptions,
	) {
		this.afterPaint = opts?.afterPaint ?? yieldToPaint;
		this.session =
			opts !== undefined && "audioSession" in opts
				? opts.audioSession
				: browserAudioSession();
		this.timer = opts?.timer ?? new SystemTimer();
		this.disposer.defer(() => {
			this.watchdog?.dispose();
			this.watchdog = undefined;
		});
		tap.port.onmessage = ({ data }: MessageEvent<TapChunk>) => {
			if (this.disposed) {
				return;
			}
			sink.send(new Uint8Array(data.pcm));
			this.armWatchdog();
			this.dispatcher.dispatch("tick", levelOf(data.squares, data.samples));
		};
		this.armWatchdog();
		this.wakeLock =
			(typeof navigator !== "undefined"
				? navigator.wakeLock?.request("screen").catch(() => undefined)
				: undefined) ?? Promise.resolve(undefined);
		if (typeof document !== "undefined") {
			this.listen(document, "visibilitychange", () => {
				if (document.visibilityState === "hidden") {
					this.interrupt("the page went to the background");
				}
			});
		}
		if (typeof window !== "undefined") {
			this.listen(window, "pagehide", () =>
				this.interrupt("the page went to the background"),
			);
		}
		for (const track of stream.getAudioTracks()) {
			this.listen(track, "ended", () =>
				this.interrupt("the mic was taken away or unplugged"),
			);
			// iOS mutes the track for a call, Siri or another app's recording.
			this.listen(track, "mute", () =>
				this.interrupt("the system took the mic, as for a call"),
			);
		}
		this.listen(context, "statechange", () => {
			// Safari's own state for a call or an alarm taking the audio.
			if ((context.state as string) === "interrupted") {
				this.interrupt("the system took the mic, as for a call");
			}
		});
	}

	cue(cue: Cue): void {
		if (cue === "start") {
			// The start cue would otherwise come back through the mic.
			const control: TapControl = { type: "deaf", ms: cueLength(cue) + 50 };
			this.tap.port.postMessage(control);
			void playCue(this.context, cue);
		} else {
			this.stopCue = true;
		}
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.tap.port.onmessage = null;
		const control: TapControl = { type: "stop" };
		this.tap.port.postMessage(control);
		this.disposer.dispose();
		void this.close();
	}

	/**
	 * Releases the mic after the current frame paints so blocking OS track
	 * teardown never stalls the tap, then resets iOS Safari's audio session to
	 * playback so the stop cue plays through the speakers instead of the earpiece.
	 */
	private async close(): Promise<void> {
		await this.afterPaint();
		this.source.disconnect();
		this.tap.disconnect();
		// Stopping the tracks is what turns off the browser's recording light.
		for (const track of this.stream.getTracks()) {
			track.stop();
		}
		void this.wakeLock.then((lock) => lock?.release());
		if (this.stopCue) {
			if (this.context.state === "running") {
				await this.context.suspend().catch(() => undefined);
			}
			setAudioSessionType(this.session, "playback");
			await Promise.race([this.context.resume(), sleep(SETTLE)]);
			await playCue(this.context, "stop");
		} else {
			setAudioSessionType(this.session, "playback");
		}
		await this.context.close();
		setAudioSessionType(this.session, "auto");
	}

	private armWatchdog(): void {
		this.watchdog?.dispose();
		this.watchdog = this.timer.setTimeout(this.stalled, STALL_WATCHDOG);
	}

	private readonly stalled = (): void => {
		if (this.disposed) {
			return;
		}
		this.watchdog = undefined;
		this.dispatcher.dispatch("tick", null);
		if (this.disposed) {
			return;
		}
		this.watchdog = this.timer.setInterval(this.missing, TICK);
	};

	private readonly missing = (): void => {
		if (this.disposed) {
			return;
		}
		this.dispatcher.dispatch("tick", null);
	};

	private interrupt(why: string): void {
		this.dispatcher.dispatch("interrupted", why);
	}

	private listen(
		target: EventTarget,
		type: string,
		listener: () => void,
	): void {
		target.addEventListener(type, listener);
		this.disposer.defer(() => target.removeEventListener(type, listener));
	}
}

function levelOf(squares: number, samples: number): number {
	if (samples === 0) {
		return 0;
	}
	const rms = Math.sqrt(squares / samples);
	const db = 20 * Math.log10(rms || Number.MIN_VALUE);
	const level = (db - FLOOR_DB) / (FULL_DB - FLOOR_DB);
	return Math.min(1, Math.max(0, level));
}

function yieldToPaint(): Promise<void> {
	if (
		typeof document !== "undefined" &&
		document.visibilityState === "hidden"
	) {
		return Promise.resolve();
	}
	if (typeof requestAnimationFrame !== "function") {
		return new Promise((resolve) => setTimeout(resolve, 0));
	}
	return new Promise((resolve) => {
		let settled = false;
		let frame = 0;
		const done = () => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(fallback);
			cancelAnimationFrame(frame);
			resolve();
		};
		frame = requestAnimationFrame(() => setTimeout(done, 0));
		const fallback = setTimeout(done, 50);
	});
}

function browserAudioSession(): AudioSessionLike | undefined {
	if (typeof navigator === "undefined" || !("audioSession" in navigator)) {
		return undefined;
	}
	return (navigator as Navigator & { audioSession?: AudioSessionLike })
		.audioSession;
}

function setAudioSessionType(
	session: AudioSessionLike | undefined,
	type: "playback" | "auto",
): void {
	if (session === undefined) {
		return;
	}
	try {
		session.type = type;
	} catch {
		// Ignore browsers that reject an unsupported audio session type.
	}
}
