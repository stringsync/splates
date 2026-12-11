import { TICK } from "core/dictate";

/**
 * Phase cushion (60 ms at 100 ms/tick) so audio chunks arriving slightly early
 * or late (e.g. 98.7 ms / 101.3 ms 128-sample quanta or main-thread jitter)
 * glide continuously without pausing or snapping back.
 */
const PHASE_CUSHION = 0.6;
const SETTLE_EPSILON = 0.001;
const MIN_RATE = 0.5;
const MAX_RATE = 1.5;
const PHASE_GAIN = 0.5;

/**
 * Tracks continuous horizontal bar-space scrolling for the dictation waveform
 * strip so frames advance smoothly across irregular 100 ms audio chunk arrivals.
 */
export class WaveformScroll {
	private head = 0;
	private scroll = 0;
	private elapsedMs = 0;
	private lastLevels: readonly number[] = [];
	private reducedMotion = false;

	constructor(private readonly tickMs = TICK.ms) {}

	/**
	 * Syncs with the latest `levels` buffer and reduced-motion preference.
	 * Returns whether an animation loop should run to glide to the newest bar.
	 */
	sync(levels: readonly number[], reducedMotion: boolean): boolean {
		this.reducedMotion = reducedMotion;
		if (levels.length === 0) {
			this.head = 0;
			this.scroll = 0;
			this.elapsedMs = 0;
			this.lastLevels = levels;
			return false;
		}
		if (levels !== this.lastLevels) {
			const prevHead = this.head;
			if (levels.length < this.lastLevels.length) {
				this.head = levels.length;
				this.scroll = reducedMotion ? this.head : Math.max(0, this.head - 1);
			} else {
				const delta =
					prevHead === 0
						? levels.length
						: levels.length > this.lastLevels.length
							? levels.length - this.lastLevels.length
							: 1;
				this.head += delta;
				if (reducedMotion) {
					this.scroll = this.head;
				} else if (prevHead === 0) {
					this.scroll = Math.max(0, this.head - 1);
				}
			}
			this.lastLevels = levels;
			this.elapsedMs = 0;
		} else if (reducedMotion) {
			this.scroll = this.head;
		}
		return (
			!reducedMotion &&
			this.head > 0 &&
			this.head - this.scroll > SETTLE_EPSILON
		);
	}

	/**
	 * Advances the visual scroll position by `dtMs` milliseconds.
	 * Returns whether more frames are needed before the strip comes to rest.
	 */
	advance(dtMs: number): boolean {
		if (this.reducedMotion || this.head === 0) {
			this.scroll = this.head;
			return false;
		}
		const dt = Math.min(Math.max(0, dtMs), this.tickMs);
		this.elapsedMs += dt;
		const ideal =
			this.head -
			1 -
			PHASE_CUSHION +
			Math.min(1 + PHASE_CUSHION, this.elapsedMs / this.tickMs);
		const error = ideal - this.scroll;
		const rate = Math.max(MIN_RATE, Math.min(MAX_RATE, 1 + error * PHASE_GAIN));
		this.scroll = Math.min(this.head, this.scroll + (dt / this.tickMs) * rate);
		if (this.head - this.scroll <= SETTLE_EPSILON) {
			this.scroll = this.head;
			return false;
		}
		return true;
	}

	/** Current scroll cursor in bar units (1.0 equals one bar step). */
	position(): number {
		return this.scroll;
	}

	/** Returns the normalized loudness (`0..1`) for bar `index`, or `0` before any bar arrived. */
	levelAt(index: number): number {
		const offset = this.lastLevels.length - (this.head - index);
		if (offset < 0 || offset >= this.lastLevels.length) {
			return 0;
		}
		return this.lastLevels[offset] ?? 0;
	}
}
