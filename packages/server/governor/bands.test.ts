import { describe, expect, it } from "bun:test";
import { type Band, CpuBands } from "./cpu";
import { type MemoryState, MemoryStates } from "./memory";
import type { MemoryReading } from "./probe";
import { bandsFor, DEFAULT_SETTINGS, patched, settingsOf } from "./settings";
import { ewma } from "./telemetry";

const BANDS = DEFAULT_SETTINGS.bands;

/** Feeds `cpu` once a second for `seconds`, returning the band after each. */
function feed(
	bands: CpuBands,
	cpu: number,
	seconds: number,
	clock: { at: number },
): Band[] {
	const seen: Band[] = [];
	for (let second = 0; second < seconds; second++) {
		clock.at += 1000;
		seen.push(bands.read(cpu, clock.at, BANDS));
	}
	return seen;
}

describe("CpuBands", () => {
	it("enters Near only after 30 s at 75% and leaves only after 60 s at 70%", () => {
		const bands = new CpuBands();
		const clock = { at: 0 };
		expect(feed(bands, 0.5, 5, clock).at(-1)).toBe("green");
		const rising = feed(bands, 0.76, 31, clock);
		expect(rising.at(28)).toBe("green");
		expect(rising.at(30)).toBe("near");
		// Between the lines it stays Near.
		expect(new Set(feed(bands, 0.72, 120, clock))).toEqual(new Set(["near"]));
		const falling = feed(bands, 0.69, 61, clock);
		expect(falling.at(58)).toBe("near");
		expect(falling.at(60)).toBe("green");
	});

	it("does not flap on CPU swinging between 69% and 77%", () => {
		const bands = new CpuBands();
		let changes = 0;
		let last = bands.band;
		for (let second = 1; second <= 3600; second++) {
			// A slow swing, low to high and back every 2 minutes, as checkpoint A saw.
			const phase = (second % 120) / 120;
			const cpu = 0.73 + 0.04 * Math.sin(phase * 2 * Math.PI);
			const band = bands.read(cpu, second * 1000, BANDS);
			if (band !== last) {
				changes++;
				last = band;
			}
		}
		expect(changes).toBeLessThanOrEqual(6);
	});

	it("enters Over only after 30 s at the 85% target and leaves only after 60 s at 78%", () => {
		const bands = new CpuBands();
		const clock = { at: 0 };
		expect(feed(bands, 0.8, 31, clock).at(-1)).toBe("near");
		const rising = feed(bands, 0.86, 31, clock);
		expect(rising.at(29)).toBe("near");
		expect(rising.at(30)).toBe("over");
		// Between the lines it stays Over.
		expect(new Set(feed(bands, 0.8, 120, clock))).toEqual(new Set(["over"]));
		const falling = feed(bands, 0.77, 61, clock);
		expect(falling.at(58)).toBe("over");
		expect(falling.at(60)).toBe("near");
		expect(feed(bands, 0.5, 61, clock).at(-1)).toBe("green");
	});

	it("steps from Over straight to Green when CPU already stayed under Near's line", () => {
		const bands = new CpuBands();
		const clock = { at: 0 };
		feed(bands, 0.9, 31, clock);
		expect(bands.band).toBe("over");
		const dropped = feed(bands, 0.5, 61, clock);
		expect(dropped.at(58)).toBe("over");
		expect(dropped.at(60)).toBe("green");
	});

	it("enters Hot after 20 s at 95% and steps back to Over after 30 s at 88%", () => {
		const bands = new CpuBands();
		const clock = { at: 0 };
		const hot = feed(bands, 0.97, 21, clock);
		// Hot comes before Over's and Near's 30 s are up.
		expect(hot.at(19)).toBe("green");
		expect(hot.at(20)).toBe("hot");
		expect(new Set(feed(bands, 0.9, 60, clock))).toEqual(new Set(["hot"]));
		const cooling = feed(bands, 0.87, 31, clock);
		expect(cooling.at(29)).toBe("hot");
		expect(cooling.at(30)).toBe("over");
	});

	it("does not flap on an hour of noisy CPU around the target", () => {
		const bands = new CpuBands();
		let seed = 7;
		const random = () => {
			seed = (seed * 16807) % 2147483647;
			return seed / 2147483647;
		};
		let smoothed = 0.85;
		let changes = 0;
		let last = bands.band;
		for (let second = 1; second <= 3600; second++) {
			// Raw readings swing ±15 points around the target every second.
			const raw = 0.85 + (random() - 0.5) * 0.3;
			smoothed = ewma(smoothed, raw, 1000, 10_000);
			const band = bands.read(smoothed, second * 1000, BANDS);
			if (band !== last) {
				changes++;
				last = band;
			}
		}
		expect(changes).toBeLessThanOrEqual(6);
	});

	it("tracks a moved target", () => {
		const bands = new CpuBands();
		const clock = { at: 0 };
		const lower = bandsFor(0.7);
		for (let second = 0; second < 31; second++) {
			clock.at += 1000;
			bands.read(0.72, clock.at, lower);
		}
		expect(bands.band).toBe("over");
	});
});

describe("MemoryStates", () => {
	const GB = 2 ** 30;
	const reading = (over: Partial<MemoryReading>): MemoryReading => ({
		total: 64 * GB,
		available: 40 * GB,
		held: 24 * GB,
		compressed: 0,
		purgeable: 0,
		swap: { used: 0, total: 0 },
		counters: null,
		pressure: "normal",
		...over,
	});

	it("rises at once and steps down one state per 2 clear minutes", () => {
		const memory = new MemoryStates();
		const states: MemoryState[] = [];
		let at = 0;
		const read = (over: Partial<MemoryReading>, seconds: number) => {
			for (let second = 0; second < seconds; second++) {
				at += 1000;
				states.push(
					memory.read({ at, memory: reading(over), rates: null }, null, 120),
				);
			}
			return memory.state;
		};
		expect(read({}, 5)).toBe("normal");
		expect(read({ available: 2 * GB }, 1)).toBe("critical");
		expect(memory.why).toBe("under 5% of memory is available");
		expect(read({}, 120)).toBe("critical");
		expect(read({}, 1)).toBe("constrained");
		expect(read({}, 120)).toBe("watch");
		expect(read({}, 120)).toBe("normal");
	});

	it("does not flap at a threshold", () => {
		const memory = new MemoryStates();
		let changes = 0;
		let last = memory.state;
		for (let second = 1; second <= 3600; second++) {
			// Pressure warns every other second.
			const pressure = second % 2 === 0 ? "warn" : "normal";
			memory.read(
				{ at: second * 1000, memory: reading({ pressure }), rates: null },
				null,
				120,
			);
			if (memory.state !== last) {
				changes++;
				last = memory.state;
			}
		}
		expect(changes).toBe(1);
	});

	it("reads sustained swapouts and swap growth", () => {
		const memory = new MemoryStates();
		const rates = { swapins: 0, swapouts: 10, pageouts: 0, compressions: 0 };
		for (let second = 0; second <= 60; second++) {
			memory.read({ at: second * 1000, memory: reading({}), rates }, null, 120);
		}
		expect(memory.state).toBe("constrained");
		memory.read(
			{
				at: 61_000,
				memory: reading({ swap: { used: 1.5 * GB, total: 4 * GB } }),
				rates,
			},
			null,
			120,
		);
		expect(memory.state).toBe("critical");
	});
});

describe("settings", () => {
	it("defaults to observe with every capability off and an 85% target", () => {
		expect(settingsOf(null)).toEqual(DEFAULT_SETTINGS);
		expect(settingsOf({ mode: "nonsense" })).toEqual(DEFAULT_SETTINGS);
		expect(DEFAULT_SETTINGS.mode).toBe("observe");
		expect(Object.values(DEFAULT_SETTINGS.flags)).toEqual([
			false,
			false,
			false,
			false,
			false,
		]);
		expect(DEFAULT_SETTINGS.target).toBe(0.85);
		expect(DEFAULT_SETTINGS.bands).toEqual({
			near: { enter: { at: 0.75, for: 30 }, leave: { at: 0.7, for: 60 } },
			over: { enter: { at: 0.85, for: 30 }, leave: { at: 0.78, for: 60 } },
			hot: { enter: { at: 0.95, for: 20 }, leave: { at: 0.88, for: 30 } },
		});
	});

	it("moves the bands with the target and keeps the rest", () => {
		const next = patched(DEFAULT_SETTINGS, {
			target: 0.8,
			flags: { admission: true },
		});
		expect(next.bands.over.enter.at).toBe(0.8);
		expect(next.bands.near.enter.at).toBe(0.7);
		expect(next.bands.near.leave.at).toBe(0.65);
		expect(next.flags.admission).toBe(true);
		expect(next.flags.cpuPriority).toBe(false);
		expect(next.cooldowns).toEqual(DEFAULT_SETTINGS.cooldowns);
	});

	it("reads a saved bare Near share without losing the rest of the settings", () => {
		const saved = {
			...DEFAULT_SETTINGS,
			mode: "simulate",
			bands: { ...DEFAULT_SETTINGS.bands, near: 0.75 },
		};
		const read = settingsOf(saved);
		expect(read.mode).toBe("simulate");
		expect(read.bands.near).toEqual({
			enter: { at: 0.75, for: 30 },
			leave: { at: 0.7, for: 60 },
		});
	});
});
