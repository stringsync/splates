import { describe, expect, it } from "bun:test";
import { WaveformScroll } from "./waveform-scroll";

describe("WaveformScroll", () => {
	it("glides monotonically without pausing or snapping back across jittery chunk intervals", () => {
		const scroll = new WaveformScroll(100);
		let levels: number[] = [];

		// Alternating 99/101 ms quanta plus 135 ms and 125 ms late chunks mirror real mic jitter.
		const intervals = [
			99, 101, 99, 101, 99, 101, 135, 95, 102, 98, 125, 85, 100, 100, 115, 90,
			101, 99, 100, 100,
		];
		let previous = 0;
		const backwards: number[] = [];
		const stalledSteps: number[] = [];
		const syncStates: boolean[] = [];

		for (let step = 0; step < intervals.length; step++) {
			levels = [...levels, 0.5];
			syncStates.push(scroll.sync(levels, false));

			let remaining = intervals[step] ?? 100;
			while (remaining > 0) {
				const frame = Math.min(16, remaining);
				const running = scroll.advance(frame);
				const current = scroll.position();
				if (current <= previous) {
					backwards.push(step);
				}
				if (step >= 4 && !running) {
					stalledSteps.push(step);
				}
				previous = current;
				remaining -= frame;
			}
		}

		expect(syncStates).toEqual(intervals.map(() => true));
		expect(backwards).toEqual([]);
		expect(stalledSteps).toEqual([]);
		expect(previous).toBeGreaterThan(intervals.length - 2);
	});

	it("continues scrolling smoothly after the 256-sample ring buffer caps out", () => {
		const scroll = new WaveformScroll(100);
		let levels = Array.from({ length: 256 }, () => 0.3);
		expect(scroll.sync(levels, false)).toBe(true);
		const atCap = scroll.position();

		for (let i = 0; i < 6; i++) {
			scroll.advance(16);
		}
		const afterFirst = scroll.position();
		expect(afterFirst).toBeGreaterThan(atCap);

		levels = [...levels.slice(-255), 0.9];
		expect(scroll.sync(levels, false)).toBe(true);
		scroll.advance(16);
		expect(scroll.position()).toBeGreaterThan(afterFirst);
		expect(scroll.levelAt(256)).toBe(0.9);
	});

	it("settles to the latest bar and stops animating once chunks stop arriving", () => {
		const scroll = new WaveformScroll(100);
		expect(scroll.sync([0.4, 0.7], false)).toBe(true);

		let running = true;
		for (let i = 0; i < 30 && running; i++) {
			running = scroll.advance(16);
		}
		expect(running).toBe(false);
		expect(scroll.position()).toBe(2);
	});

	it("snaps immediately without animating when reduced motion is preferred", () => {
		const scroll = new WaveformScroll(100);
		expect(scroll.sync([0.4], true)).toBe(false);
		expect(scroll.position()).toBe(1);

		expect(scroll.sync([0.4, 0.8], true)).toBe(false);
		expect(scroll.position()).toBe(2);
	});
});
