import { Disposer, disposables, type Resource } from "core/disposable";
import type { Eventful } from "core/events";
import { Duration, SystemTimer, SystemWallClock } from "core/time";
import {
	type RecorderStats,
	type ToControl,
	type ToServer,
	unpackFrame,
} from "../protocol";
import { listMics, openMicInput } from "./mic-input";
import {
	type ClipEvent,
	type ClipStatus,
	type PanelState,
	PanelStore,
	type Phase,
	type RecordedClip,
	type SignalItem,
} from "./panel-store";

export type {
	ClipEvent,
	ClipStatus,
	PanelState,
	Phase,
	RecordedClip,
	SignalItem,
};

/** How long the tab may paint nothing before the last frame is drawn again, so the video keeps time. */
const REPEAT = Duration.ms(500);
/** How long to wait for the tab's first frame, which sets the video's size. */
const FIRST_FRAME = Duration.secs(3);
const FALLBACK = { width: 1280, height: 720 };
/** How long to wait for the server to name the mic chosen last time. */
const CHOICE_WAIT = Duration.secs(1);

/**
 * Records the working tab and the mic from the control panel. Read `state`
 * and listen for `change` to show it; call `start` and `stop` for each
 * session, `rerollName` when idle, and `openMicSettings` when the mic is off.
 */
// The screencast is painted onto a canvas the person never sees, which
// `MediaRecorder` records with the mic, handing the chunks to the server.
export class Capture implements Eventful<{ change: PanelState }>, Resource {
	private readonly disposer = new Disposer();
	private readonly store = new PanelStore({
		phase: location.hash.includes("staged") ? "staged" : "starting",
		mic: location.hash.includes("nomic") ? "none" : "unknown",
	});
	readonly events = this.store.events;

	get state(): PanelState {
		return this.store.state;
	}

	private readonly wall = new SystemWallClock();
	private readonly timer = new SystemTimer();
	private readonly socket = new WebSocket(`ws://${location.host}/ws`);
	private readonly canvas = document.createElement("canvas");
	private readonly context = this.canvas.getContext("2d", {
		alpha: false,
	}) as CanvasRenderingContext2D;

	private latencies: number[] = [];
	private stats: Omit<RecorderStats, "latency"> = emptyStats();
	private last: ImageBitmap | undefined;
	private lastDrawn = 0;
	private decoding = false;
	private waiting: ArrayBuffer | undefined;
	/** Whether the canvas has its size yet: a new one is 300 by 150, not empty. */
	private ready = false;
	private firstFrame: (size: { width: number; height: number }) => void =
		() => {};
	private readonly sized = new Promise<{ width: number; height: number }>(
		(resolve) => {
			this.firstFrame = resolve;
			this.timer.setTimeout(() => resolve(FALLBACK), FIRST_FRAME);
		},
	);

	/** The mic's stream, or undefined when it could not be opened and the recording goes without audio. */
	private audio: MediaStream | undefined;
	private microphone: { dispose(): void } | undefined;
	private micTried: Promise<void>;
	/** The label of the mic the person chose, remembered by the server across launches. */
	private chosen: string | undefined;
	/** Settles once the server has said which mic was chosen last time, or after a short wait. */
	private readonly choiceKnown = new Promise<void>((resolve) => {
		this.choiceHeard = resolve;
		this.timer.setTimeout(resolve, CHOICE_WAIT);
	});
	private choiceHeard: () => void = () => {};
	private retrying = false;
	/** Whether the person clicked the mic-off indicator, so a focus is them returning from Settings. */
	private asked = false;

	private recorder: MediaRecorder | undefined;
	private sending = Promise.resolve();
	private stopping: Promise<void> | undefined;

	constructor() {
		this.socket.binaryType = "arraybuffer";
		const onMessage = ({ data }: MessageEvent) => this.receive(data);
		this.socket.addEventListener("message", onMessage);
		this.disposer.use(
			disposables.callback(() => {
				this.socket.removeEventListener("message", onMessage);
				this.socket.close();
			}),
		);
		this.disposer.use(
			this.timer.setInterval(() => {
				if (this.last && performance.now() - this.lastDrawn >= REPEAT.ms) {
					this.draw(this.last);
					this.stats.repeats++;
				}
			}, Duration.ms(100)),
		);
		// Tries the mic when the panel opens, so a denial shows before Start.
		this.micTried = location.hash.includes("nomic")
			? Promise.resolve()
			: this.choiceKnown.then(() => this.openMic());
		const onDeviceChange = () => {
			void this.listDevices();
		};
		navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
		this.disposer.use(
			disposables.callback(() =>
				navigator.mediaDevices.removeEventListener(
					"devicechange",
					onDeviceChange,
				),
			),
		);
		// Retries a denied mic when the panel regains focus, after the person
		// allowed it in Chrome's settings. Only before Start: a recorder's stream
		// cannot take a track once it is running.
		const onFocus = () => {
			if (
				this.audio ||
				this.recorder ||
				this.retrying ||
				!this.asked ||
				this.state.mic === "muted"
			) {
				return;
			}
			this.retrying = true;
			this.micTried = this.micTried
				.then(() => this.openMic())
				.finally(() => {
					this.retrying = false;
					if (this.audio) {
						this.set({ status: "Mic allowed" });
					}
				});
		};
		window.addEventListener("focus", onFocus);
		this.disposer.use(
			disposables.callback(() => window.removeEventListener("focus", onFocus)),
		);
		this.disposer.use(
			disposables.callback(() => {
				this.closeMic();
				this.last?.close();
				this.last = undefined;
			}),
		);
	}

	/** Releases the socket, timers, listeners and open mic. */
	dispose(): void {
		this.disposer.dispose();
	}

	/** Starts recording, from the staged panel or as soon as it opens. */
	start(): void {
		this.store.beginStart();
		this.begin().catch((error: unknown) => {
			this.say({ type: "failed", message: String(error) });
			this.recorder = undefined;
			this.set({ phase: "staged", status: `Failed: ${String(error)}` });
		});
	}

	/** Stops recording and hands the last of it to the server, which saves the session. */
	stop(): Promise<void> {
		this.stopping ??= (async () => {
			const active = this.recorder;
			if (active && active.state !== "inactive") {
				const stopped = new Promise((resolve) =>
					active.addEventListener("stop", resolve, { once: true }),
				);
				active.stop();
				await stopped;
			}
			await this.sending;
			// The mic stays open for the next session; only the canvas video ends.
			for (const track of active?.stream.getVideoTracks() ?? []) {
				track.stop();
			}
			const stoppedAt = this.wall.now();
			this.say({
				type: "stopped",
				at: stoppedAt,
				stats: { ...this.stats, latency: percentiles(this.latencies) },
			});
			this.recorder = undefined;
			this.store.beginSaving(stoppedAt);
		})();
		return this.stopping;
	}

	/** Asks the server for a fresh unused random name for the next clip; only while idle. */
	rerollName(): void {
		if (this.state.phase !== "staged") {
			return;
		}
		this.say({ type: "reroll-name" });
	}

	/** Expands or collapses a clip row in the inline session history. */
	toggleClip(id: number): void {
		this.store.toggleClip(id);
	}

	/** Sends a remark the person typed; it lands in the session as typed, not spoken. */
	remark(text: string): void {
		if (text.trim() !== "") {
			this.say({ type: "remark", text });
		}
	}

	/** Mutes the mic or turns it back on. Call it before Start; it does nothing once recording. */
	setMicEnabled(enabled: boolean): void {
		if (this.recorder || this.state.mic === "none") {
			return;
		}
		if (!enabled) {
			this.closeMic();
			this.micTried = Promise.resolve();
			this.set({ mic: "muted", level: 0, device: undefined });
			return;
		}
		this.set({ mic: "unknown" });
		this.micTried = this.micTried.then(() => this.openMic());
	}

	/** Switches to the mic with this label (or unmutes it), remembering the choice; only before Start. */
	chooseMic(label: string): void {
		if (this.recorder || this.state.mic === "none") {
			return;
		}
		this.chosen = label;
		this.say({ type: "mic-choice", label });
		this.closeMic();
		this.set({ mic: "unknown", level: 0 });
		this.micTried = this.micTried.then(() => this.openMic());
	}

	/** Asks the server to open a tab that prompts for the mic. */
	openMicSettings(): void {
		this.asked = true;
		this.say({ type: "open-mic-settings" });
	}

	private async addSignal(
		message: Extract<ToControl, { type: "signal" }>,
	): Promise<void> {
		const epoch = this.store.epoch;
		const small = message.thumbnail
			? await shrink(message.thumbnail)
			: undefined;
		this.store.appendSignal(message, epoch, small);
	}

	private set(change: Partial<PanelState>): void {
		this.store.set(change);
	}

	private say(message: ToServer): void {
		this.socket.send(JSON.stringify(message));
	}

	private receive(data: unknown): void {
		if (typeof data === "string") {
			const message = JSON.parse(data) as ToControl;
			if (message.type === "mic-choice") {
				this.chosen = message.label;
				this.choiceHeard();
			} else if (message.type === "stop") {
				void this.stop();
			} else if (message.type === "signal") {
				void this.addSignal(message);
			} else if (message.type !== "status") {
				this.store.apply(message);
			}
			return;
		}
		this.stats.arrived++;
		if (this.decoding) {
			if (this.waiting) {
				this.stats.superseded++;
			}
			this.waiting = data as ArrayBuffer;
			return;
		}
		void this.paint(data as ArrayBuffer);
	}

	/** Decodes and draws a frame, then the newest one that came meanwhile, dropping any between. */
	private async paint(packed: ArrayBuffer): Promise<void> {
		this.decoding = true;
		try {
			const { at, jpeg } = unpackFrame(packed);
			const bitmap = await createImageBitmap(
				new Blob([jpeg], { type: "image/jpeg" }),
			);
			if (!this.ready) {
				this.firstFrame({ width: bitmap.width, height: bitmap.height });
			}
			this.draw(bitmap);
			this.last?.close();
			this.last = bitmap;
			this.stats.painted++;
			this.latencies.push(this.wall.now() - at);
		} finally {
			this.decoding = false;
		}
		const next = this.waiting;
		this.waiting = undefined;
		if (next) {
			await this.paint(next);
		}
	}

	/** Draws a frame to fill the canvas, letterboxed when the tab changed shape. */
	private draw(bitmap: ImageBitmap): void {
		if (!this.ready) {
			return;
		}
		const canvas = this.canvas;
		const context = this.context;
		const scale = Math.min(
			canvas.width / bitmap.width,
			canvas.height / bitmap.height,
		);
		const width = bitmap.width * scale;
		const height = bitmap.height * scale;
		if (width < canvas.width || height < canvas.height) {
			context.fillStyle = "#000";
			context.fillRect(0, 0, canvas.width, canvas.height);
		}
		context.drawImage(
			bitmap,
			(canvas.width - width) / 2,
			(canvas.height - height) / 2,
			width,
			height,
		);
		this.lastDrawn = performance.now();
	}

	/** Closes the open mic, if any. */
	private closeMic(): void {
		this.microphone?.dispose();
		this.microphone = undefined;
		this.audio = undefined;
	}

	/** Lists the mics by label. */
	private async listDevices(): Promise<void> {
		const labels = (await listMics()).map(([label]) => label);
		this.set({ devices: [...new Set(labels)] });
	}

	/** Opens the chosen mic, else Chrome's default, and follows its level; marks it off when it cannot be opened. */
	private async openMic(): Promise<void> {
		if (this.state.mic === "none") {
			return;
		}
		try {
			const id = (await listMics()).find(
				([label]) => label === this.chosen,
			)?.[1];
			const input = await openMicInput(id, true);
			input.events.on("level", (level) => this.set({ level }));
			input.events.on("pcm", (pcm) => {
				if (this.state.phase === "recording") {
					this.say({ type: "audio", pcm });
				}
			});
			this.microphone = input;
			this.audio = input.stream;
			this.set({ mic: "on", device: input.stream.getAudioTracks()[0]?.label });
			await this.listDevices();
		} catch {
			this.closeMic();
			this.set({ mic: "off", level: 0, device: undefined });
		}
	}

	private async begin(): Promise<void> {
		// Nothing carries over from a previous recording.
		this.latencies = [];
		this.stats = emptyStats();
		this.stopping = undefined;
		this.sending = Promise.resolve();
		const [size] = await Promise.all([
			this.sized,
			this.micTried,
			this.socketOpen(),
		]);
		const canvas = this.canvas;
		canvas.width = size.width;
		canvas.height = size.height;
		this.ready = true;
		if (this.last) {
			this.draw(this.last);
		}
		const stream = new MediaStream([
			...canvas.captureStream().getVideoTracks(),
			...(this.audio?.getAudioTracks() ?? []),
		]);
		const mimeType =
			[
				"video/webm;codecs=vp9,opus",
				"video/webm;codecs=vp8,opus",
				"video/webm",
			].find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
		const recorder = new MediaRecorder(stream, {
			mimeType,
			videoBitsPerSecond: 3_000_000,
		});
		this.recorder = recorder;
		recorder.addEventListener("dataavailable", ({ data }) => {
			this.stats.bytes += data.size;
			this.sending = this.sending.then(async () =>
				this.socket.send(await data.arrayBuffer()),
			);
		});
		recorder.addEventListener("start", () => {
			const startedAt = this.wall.now();
			this.say({
				type: "started",
				at: startedAt,
				mimeType: recorder.mimeType || mimeType,
				width: canvas.width,
				height: canvas.height,
				mic: this.audio?.getAudioTracks()[0]?.label,
			});
			this.store.beginRecording(startedAt);
		});
		recorder.start(1000);
	}

	private socketOpen(): Promise<void> {
		if (this.socket.readyState === WebSocket.OPEN) {
			return Promise.resolve();
		}
		return new Promise((resolve) =>
			this.socket.addEventListener("open", () => resolve(), { once: true }),
		);
	}
}

function emptyStats(): Omit<RecorderStats, "latency"> {
	return { arrived: 0, painted: 0, superseded: 0, repeats: 0, bytes: 0 };
}

function percentiles(values: number[]): RecorderStats["latency"] {
	const sorted = [...values].sort((left, right) => left - right);
	const at = (share: number) =>
		Math.round(
			sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ??
				0,
		);
	return { p50: at(0.5), p95: at(0.95), max: Math.round(sorted.at(-1) ?? 0) };
}

/** A thumbnail's width in pixels, twice what it shows at. */
const THUMB_WIDTH = 160;

/** A base64 JPEG as a small data URL, or undefined when it cannot be decoded. */
async function shrink(base64: string): Promise<string | undefined> {
	try {
		const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
		const image = await createImageBitmap(new Blob([bytes]));
		const scale = Math.min(1, THUMB_WIDTH / image.width);
		const canvas = document.createElement("canvas");
		canvas.width = Math.round(image.width * scale);
		canvas.height = Math.round(image.height * scale);
		canvas
			.getContext("2d")
			?.drawImage(image, 0, 0, canvas.width, canvas.height);
		image.close();
		return canvas.toDataURL("image/jpeg", 0.6);
	} catch {
		return undefined;
	}
}
