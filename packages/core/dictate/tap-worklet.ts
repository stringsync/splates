import { SAMPLE_RATE } from "./pcm";

/** A tenth of a second: few enough messages, and soon enough for live text. */
export const TAP_CHUNK = SAMPLE_RATE / 10;

/** One 100ms chunk of PCM16 audio and its RMS stats posted from the worklet. */
export interface TapChunk {
	pcm: ArrayBuffer;
	squares: number;
	samples: number;
}

/** Control messages sent from the page to the tap worklet. */
export type TapControl = { type: "deaf"; ms: number } | { type: "stop" };

/**
 * AudioWorklet processor source that resamples mic input to PCM16 at
 * {@link SAMPLE_RATE}, computes RMS stats, and posts one transferable 100ms
 * chunk at a time so the main thread sees ~10 messages/sec instead of ~375/sec.
 */
export const TAP_SOURCE = `registerProcessor("tap", class extends AudioWorkletProcessor {
	constructor() {
		super();
		this.step = sampleRate / ${SAMPLE_RATE};
		this.position = 0;
		this.previous = 0;
		this.chunk = new DataView(new ArrayBuffer(${TAP_CHUNK * 2}));
		this.filled = 0;
		this.squares = 0;
		this.samples = 0;
		this.deafRemaining = 0;
		this.stopped = false;
		this.port.onmessage = ({ data }) => {
			if (data.type === "deaf") {
				this.deafRemaining = Math.ceil((data.ms / 1000) * sampleRate);
			} else if (data.type === "stop") {
				this.stopped = true;
			}
		};
	}

	process([input]) {
		if (this.stopped) return false;
		const channel = input?.[0];
		if (channel === undefined) return true;
		if (this.deafRemaining > 0) {
			this.deafRemaining -= channel.length;
			this.position = 0;
			this.previous = 0;
			return true;
		}
		for (let i = 0; i < channel.length; i++) {
			const sample = channel[i];
			this.squares += sample * sample;
		}
		this.samples += channel.length;
		while (this.position < channel.length - 1) {
			const index = Math.floor(this.position);
			const from = index < 0 ? this.previous : (channel[index] ?? 0);
			const to = channel[index + 1] ?? 0;
			const sample = from + (to - from) * (this.position - index);
			const clamped = Math.max(-1, Math.min(1, sample));
			this.chunk.setInt16(
				this.filled * 2,
				Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff),
				true,
			);
			this.filled++;
			if (this.filled === ${TAP_CHUNK}) {
				const pcm = this.chunk.buffer;
				this.port.postMessage(
					{ pcm, squares: this.squares, samples: this.samples },
					[pcm],
				);
				this.chunk = new DataView(new ArrayBuffer(${TAP_CHUNK * 2}));
				this.filled = 0;
				this.squares = 0;
				this.samples = 0;
			}
			this.position += this.step;
		}
		this.position -= channel.length;
		this.previous = channel[channel.length - 1] ?? this.previous;
		return true;
	}
});`;
