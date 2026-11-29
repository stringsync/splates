import { beforeEach, describe, expect, it } from "bun:test";
import { FakeFs } from "core/system/testing";
import { Duration } from "core/time";
import { FakeWallClock } from "core/time/testing";
import {
	GateTrail,
	gateCores,
	gateDeadline,
	lingering,
	sizingFromHeadroom,
} from "./cores";

const MINUTE = 60_000;

describe("gate cores", () => {
	let fs: FakeFs;
	let wall: FakeWallClock;
	let load: number;
	let trail: () => GateTrail;

	beforeEach(() => {
		fs = new FakeFs();
		wall = new FakeWallClock();
		load = 0;
		trail = () =>
			new GateTrail(
				fs,
				"/home/gate.last",
				{ cores: () => 16, loadavg: () => [load] },
				wall,
			);
	});

	it("runs a worker on each core the load leaves idle, from half the cores to all but two", () => {
		expect(gateCores(16, 1.5)).toBe(14);
		expect(gateCores(16, 5.2)).toBe(10);
		expect(gateCores(16, 10)).toBe(8);
		expect(gateCores(16, 32)).toBe(8);
		expect(gateCores(2, 0)).toBe(1);
	});

	it("stretches the deadline by the share the workers and the load oversubscribe the cores, from the base to twice it", () => {
		const deadline = (load: number) =>
			gateDeadline(3 * MINUTE, {
				cores: 16,
				load,
				workers: gateCores(16, load),
			});

		expect(deadline(0)).toBe(3 * MINUTE);
		expect(deadline(8)).toBe(3 * MINUTE);
		expect(deadline(12)).toBe(3.75 * MINUTE);
		expect(deadline(24)).toBe(6 * MINUTE);
		expect(deadline(35)).toBe(6 * MINUTE);
	});

	it("sizes a gate by the cores and the load its workers were sized by", async () => {
		load = 12;

		expect(await trail().sizing()).toEqual({ workers: 8, cores: 16, load: 12 });
	});

	it("counts what an ended run still adds to the load: its share built up by its end, decayed by e^(-t/60s) since", () => {
		const after = (ran: Duration, since: Duration) =>
			lingering({ workers: 10, ran, since });

		expect(after(Duration.hrs(1), Duration.ms(0))).toBeCloseTo(10);
		expect(after(Duration.hrs(1), Duration.mins(1))).toBeCloseTo(10 / Math.E);
		expect(after(Duration.mins(1), Duration.ms(0))).toBeCloseTo(
			10 * (1 - 1 / Math.E),
		);
	});

	it("gives a gate right after another its full count, not the load its predecessor left behind", async () => {
		load = 2;
		expect(await trail().size()).toBe(14);
		await trail().ran(14, Duration.secs(80));

		load = 10;

		expect(await trail().size()).toBe(14);
	});

	it("still counts the person's load beyond what the gate before left, as that share fades", async () => {
		await trail().ran(14, Duration.secs(80));
		// About 10.3 of it is the gate's, 7.7 the person's.
		load = 18;
		expect(await trail().size()).toBe(8);

		wall.advance(Duration.mins(1));
		// The gate's share is down to about 3.8, the person's to 2.2.
		load = 6;

		expect(await trail().size()).toBe(13);
	});

	it("counts the whole load when no gate ran before", async () => {
		load = 10;

		expect(await trail().size()).toBe(8);
	});

	it("sizes workers and deadline from governor performance-core headroom", () => {
		const idle = sizingFromHeadroom({ cores: 12, headroom: 12 });
		expect(idle).toEqual({ workers: 10, cores: 12, load: 0 });
		expect(gateDeadline(3 * MINUTE, idle)).toBe(3 * MINUTE);

		const busy = sizingFromHeadroom({ cores: 12, headroom: 7.4 });
		expect(busy).toEqual({ workers: 7, cores: 12, load: 4.6 });
		expect(gateDeadline(3 * MINUTE, busy)).toBe(3 * MINUTE);

		const tight = sizingFromHeadroom({ cores: 12, headroom: 3 });
		expect(tight).toEqual({ workers: 6, cores: 12, load: 9 });
		expect(gateDeadline(3 * MINUTE, tight)).toBe(3.75 * MINUTE);
	});
});
