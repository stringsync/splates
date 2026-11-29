import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeTimer } from "core/time/testing";
import { MemoryStorage } from "../storage/testing";
import {
	type BreakerEvent,
	DEFAULT_SETTINGS,
	type Decision,
	GOVERNOR_SETTINGS,
	GOVERNOR_TRIALS,
	Governor,
	type GovernorActuators,
	type GovernorListener,
	GovernorRoutes,
	GovernorSettings,
	type GovernorState,
	HealthWatch,
	type HostSample,
	type MemoryCritical,
	type MemoryTrends,
	type Mode,
	scorecard,
	TrialState,
	Watchdogs,
	type Workload,
	type WorkloadUsage,
} from "./index";
import type { Restored } from "./priority";
import { tick } from "./testing";
import { WARMUP_TICKS } from "./tick-watch";
import { STARVED_AFTER_MS } from "./windows";

describe("Governor", () => {
	it("decides nothing in observe, while tracking the band", async () => {
		const { governor, telemetry, run } = await governed({ mode: "observe" });
		telemetry.current = [workload("leftover:a", "background", 2)];
		await run(5, 0.3);
		telemetry.current.push(workload("conversation:new", "normal", 1));
		await run(60, 0.97);
		expect(governor.state().cpu.band).toBe("hot");
		expect(governor.decisions()).toEqual([]);
	});

	it("in simulate, logs each start it would hold with a reason and admits it once CPU is under the target", async () => {
		const { governor, telemetry, run } = await governed();
		telemetry.current = [workload("conversation:old", "normal", 4)];
		await run(31, 0.9);
		expect(governor.state().cpu.band).toBe("over");
		telemetry.current.push(workload("conversation:new", "normal", 1));
		await run(1, 0.9);
		const hold = governor.decisions().find((each) => each.kind === "hold");
		expect(hold).toMatchObject({
			mode: "simulate",
			outcome: "simulated",
			workload: "conversation:new",
			flag: "admission",
			reason: "Hold: CPU 90% is above the 85% target",
		});
		expect(governor.state().held.map(({ id }) => id)).toEqual([
			"conversation:new",
		]);
		await run(70, 0.6);
		const admit = governor.decisions().find((each) => each.kind === "admit");
		expect(admit?.reason).toMatch(
			/^Start after 1m \d+s held: CPU 60% is under/,
		);
		expect(governor.state().held).toEqual([]);
		expect(governor.decisions().every((each) => each.reason !== "")).toBe(true);
	});

	it("explains Over-band hysteresis when CPU falls at or under the target, so hold and lower reasons agree with the threshold", async () => {
		const { governor, telemetry, run } = await governed();
		telemetry.current = [workload("conversation:old", "normal", 4)];
		await run(31, 0.9);
		expect(governor.state().cpu.band).toBe("over");

		// Drop CPU into hysteresis (at target, then below target but still Over).
		telemetry.current.push(
			workload("conversation:new", "normal", 1),
			workload("leftover:bg", "background", 1),
		);
		await run(1, 0.85);
		await run(1, 0.8);
		await run(1, 0.7);
		expect(governor.state().cpu.band).toBe("over");

		const holds = governor
			.decisions()
			.filter((each) => each.kind === "hold")
			.map((each) => each.reason);
		expect(holds).toEqual([
			"Hold: CPU 85% is at the 85% target",
			"Hold: CPU 80% is still cooling from over the 85% target (needs 78% or under for 1m)",
			"Hold: CPU 70% is still cooling from over the 85% target (needs 78% or under for 1m)",
		]);

		const lower = governor.decisions().find((each) => each.kind === "lower");
		expect(lower?.reason).toBe(
			"Lower: CPU 85% is at the 85% target, Background work goes first",
		);

		const targetPct = Math.round(governor.settings.target * 100);
		expect(
			governor
				.decisions()
				.filter(
					(each) =>
						each.reason.includes("is above the") &&
						Math.round(each.cpu * 100) <= targetPct,
				),
		).toEqual([]);
	});

	it("paces starts one per 10 s while Green", async () => {
		const { governor, telemetry, run } = await governed();
		await run(2, 0.3);
		telemetry.current = [
			workload("conversation:a", "normal", 1),
			workload("conversation:b", "normal", 1),
		];
		await run(1, 0.3);
		expect(governor.decisions().map((each) => each.kind)).toEqual([
			"admit",
			"hold",
		]);
		await run(10, 0.3);
		expect(governor.decisions().at(-1)).toMatchObject({
			kind: "admit",
			workload: "conversation:b",
		});
	});

	it("admits a start held 20 minutes by aging, without tripping", async () => {
		const { governor, telemetry, run } = await governed();
		await run(31, 0.9);
		telemetry.current = [workload("conversation:a", "normal", 1)];
		await run(20 * 60 + 1, 0.9);
		const admit = governor.decisions().find((each) => each.kind === "admit");
		expect(admit?.reason).toBe(
			"Start after 20m held, by aging, whatever the band",
		);
		expect(governor.state().breaker.tripped).toBe(false);
	});

	it("lowers Background first in Over, one per 20 s cooldown, and never Protected", async () => {
		const { governor, telemetry, run } = await governed();
		telemetry.current = [
			workload("server", "protected", 6, "server"),
			workload("leftover:a", "background", 2),
			workload("leftover:b", "background", 1),
			workload("conversation:a", "normal", 3),
		];
		await run(1, 0.5);
		await run(120, 0.9);
		const lowers = governor.decisions().filter((each) => each.kind === "lower");
		expect(lowers.map((each) => each.workload)).toEqual([
			"leftover:a",
			"leftover:b",
		]);
		expect((lowers[1]?.at ?? 0) - (lowers[0]?.at ?? 0)).toBeGreaterThanOrEqual(
			20_000,
		);
		// Over is not Hot: Normal work stays.
		expect(governor.state().lowered.map(({ id }) => id)).toEqual([
			"leftover:a",
			"leftover:b",
		]);
	});

	it("lowers the largest Normal tree in Hot and restores in order once Green", async () => {
		const { governor, telemetry, run } = await governed();
		telemetry.current = [
			workload("server", "protected", 8, "server"),
			workload("conversation:small", "normal", 1),
			workload("conversation:big", "normal", 5),
		];
		await run(1, 0.5);
		await run(25, 0.97);
		expect(governor.state().lowered.map(({ id }) => id)).toEqual([
			"conversation:big",
		]);
		await run(120, 0.4);
		expect(governor.state().lowered).toEqual([]);
		// Hot lasted 30 s more, so the next largest went too; back in order.
		expect(
			governor
				.decisions()
				.filter((each) => each.kind === "lower" || each.kind === "restore")
				.map((each) => `${each.kind} ${each.workload}`),
		).toEqual([
			"lower conversation:big",
			"lower conversation:small",
			"restore conversation:big",
			"restore conversation:small",
		]);
		expect(
			governor.decisions().some((each) => each.workload === "server"),
		).toBe(false);
	});

	it("rotates a tree out after 10 minutes lowered and lowers the next in its place", async () => {
		const { governor, telemetry, run } = await governed();
		telemetry.current = [
			workload("leftover:a", "background", 3),
			workload("leftover:b", "background", 1),
		];
		await run(1, 0.5);
		await run(31, 0.9);
		await run(25, 0.9);
		expect(
			governor
				.state()
				.lowered.map(({ id }) => id)
				.sort(),
		).toEqual(["leftover:a", "leftover:b"]);
		await run(10 * 60, 0.9);
		const restore = governor
			.decisions()
			.find((each) => each.kind === "restore");
		expect(restore?.reason).toMatch(/rotating it out/);
		expect(restore?.workload).toBe("leftover:a");
		// Nothing stays lowered past its stretch, so nothing starves.
		await run(40 * 60, 0.9);
		expect(governor.state().breaker.tripped).toBe(false);
		const at = governor.state().at ?? 0;
		expect(
			governor.state().lowered.filter(({ since }) => at - since > 10 * 60_000),
		).toEqual([]);
	});

	it("logs memory decisions and holds starts while memory is constrained", async () => {
		const { governor, telemetry, run } = await governed();
		await run(1, 0.3);
		telemetry.current = [workload("conversation:a", "normal", 1)];
		await run(1, 0.3, 5 * GB);
		const memory = governor
			.decisions()
			.filter((each) => each.kind === "memory");
		expect(memory[0]?.reason).toBe(
			"Memory constrained: cut admission off and drain at safe boundaries, as under 10% of memory is available",
		);
		expect(governor.state().held[0]?.reason).toBe(
			"memory is constrained, as under 10% of memory is available",
		);
	});

	it("does not act in simulate and does not touch priorities in observe or simulate", async () => {
		const { governor, telemetry, priority, run } = await governed();
		telemetry.current = [
			workload("leftover:a", "background", 3),
			workload("conversation:a", "normal", 5),
		];
		await run(1, 0.5);
		telemetry.current.push(workload("conversation:b", "normal", 1));
		await run(200, 0.97);
		await run(200, 0.3, 3 * GB);
		expect(governor.decisions().length).toBeGreaterThan(3);
		expect(
			governor.decisions().every((each) => each.outcome === "simulated"),
		).toBe(true);
		await governor.update({ mode: "observe" });
		expect(priority.calls).toBe(0);
		expect(governor.state().breaker.tripped).toBe(false);
	});

	it("marks active decisions not connected where the capability is on and nothing is wired", async () => {
		const { governor, telemetry, run } = await governed({
			mode: "active",
			actuators: null,
			flags: { cpuPriority: true },
		});
		await run(1, 0.3);
		telemetry.current = [
			workload("conversation:a", "normal", 1),
			workload("leftover:a", "background", 3),
		];
		await run(40, 0.9);
		const admit = governor.decisions().find((each) => each.kind === "admit");
		const lower = governor.decisions().find((each) => each.kind === "lower");
		expect(lower).toMatchObject({ mode: "active", outcome: "not-connected" });
		// admission is off: legacy, so only simulated.
		expect(admit).toMatchObject({ mode: "active", outcome: "simulated" });
	});

	it("acts through the cpuPriority lever in active, and restores a lowered tree once it ends", async () => {
		const calls: string[] = [];
		const { governor, telemetry, run } = await governed({
			mode: "active",
			flags: { cpuPriority: true },
			actuators: {
				cpuPriority: {
					lower: async (each) => {
						calls.push(`lower ${each.id}`);
						return true;
					},
					restore: async (each) => {
						calls.push(`restore ${each.id}`);
						return true;
					},
				},
			},
		});
		telemetry.current = [
			workload("server", "protected", 6, "server"),
			workload("leftover:a", "background", 3),
		];
		await run(1, 0.5);
		await run(40, 0.9);
		expect(calls).toEqual(["lower leftover:a"]);
		expect(
			governor.decisions().find((each) => each.kind === "lower"),
		).toMatchObject({ outcome: "acted", workload: "leftover:a" });
		telemetry.current = [workload("server", "protected", 6, "server")];
		await run(1, 0.9);
		expect(calls).toEqual(["lower leftover:a", "restore leftover:a"]);
		expect(governor.decisions().at(-1)).toMatchObject({
			kind: "restore",
			outcome: "acted",
			workload: "leftover:a",
		});
		expect(governor.state().lowered).toEqual([]);
	});

	it("runs no tick in off, and switching to off stops ticking and restores everything", async () => {
		const off = await governed({ mode: "off" });
		expect(off.governor.running).toBe(false);
		await off.run(30, 0.97);
		expect(off.governor.ticks).toBe(0);
		expect(off.timer.intervals.length).toBe(0);

		const { governor, priority, timer, run } = await governed();
		await run(5, 0.5);
		expect(governor.ticks).toBe(5);
		await governor.update({ mode: "off" });
		expect(priority.calls).toBe(1);
		expect(governor.running).toBe(false);
		expect(timer.intervals.every((each) => each.disposed)).toBe(true);
		await run(10, 0.5);
		expect(governor.ticks).toBe(5);
		await governor.update({ mode: "simulate" });
		expect(governor.running).toBe(true);
	});

	it("stores settings changes, which apply on the next tick", async () => {
		const { governor, settings, telemetry, run } = await governed();
		await governor.update({ target: 0.7, flags: { cpuPriority: true } });
		expect((await settings.read())?.target).toBe(0.7);
		expect((await settings.read())?.flags.cpuPriority).toBe(true);
		telemetry.current = [];
		await run(31, 0.72);
		expect(governor.state().cpu.band).toBe("over");
	});
});

describe("the breaker", () => {
	it("trips on an exception: back to observe, restores everything, lets holds go and records why", async () => {
		const { governor, telemetry, priority, settings, storage, run } =
			await governed({ mode: "active", flags: { cpuPriority: true } });
		await run(31, 0.9);
		telemetry.current = [workload("conversation:a", "normal", 1)];
		await run(1, 0.9);
		expect(governor.state().held.length).toBe(1);
		telemetry.broken = true;
		await run(1, 0.9);
		expect(governor.settings.mode).toBe("observe");
		expect((await settings.read())?.mode).toBe("observe");
		expect(priority.calls).toBe(1);
		const state = governor.state();
		expect(state.held).toEqual([]);
		expect(state.breaker.tripped).toBe(true);
		expect(state.breaker.last).toMatchObject({
			trigger: "exception",
			mode: "active",
			flags: ["cpuPriority"],
			restored: 2,
			released: 1,
		});
		expect(state.breaker.last?.reason).toContain("probe gone");
		await governor.flushed();
		expect(
			(await storage.log<BreakerEvent>("events.jsonl").replay()).length,
		).toBe(1);
	});

	it("trips after 3 ticks with no new sample", async () => {
		const { governor, telemetry, run } = await governed();
		await run(2, 0.5);
		for (let tick = 0; tick < 3; tick++) {
			await governor.tick();
		}
		expect(governor.state().breaker.last?.trigger).toBe("missed-ticks");
		expect(governor.settings.mode).toBe("observe");
		expect(governor.state().breaker.tripped).toBe(true);
		// It keeps observing.
		telemetry.current = [];
		await run(1, 0.5);
		expect(governor.running).toBe(true);
	});

	it("does not trip on missing samples during boot warm-up, then trips on 3 misses after warm-up", async () => {
		const host = await governed({ mode: "active" });
		const { governor } = host;
		for (let tick = 0; tick < WARMUP_TICKS; tick++) {
			host.now += 1000;
			await governor.tick();
		}
		expect(governor.settings.mode).toBe("active");
		expect(governor.state().breaker).toMatchObject({
			tripped: false,
			trips: 0,
			last: null,
		});
		// Two misses after warm-up are not enough to trip.
		for (let tick = 0; tick < 2; tick++) {
			host.now += 1000;
			await governor.tick();
		}
		expect(governor.settings.mode).toBe("active");
		expect(governor.state().breaker.tripped).toBe(false);
		// The third consecutive miss after warm-up trips the breaker.
		host.now += 1000;
		await governor.tick();
		expect(governor.state().breaker.last?.trigger).toBe("missed-ticks");
		expect(governor.settings.mode).toBe("observe");
		expect(governor.state().breaker.tripped).toBe(true);
	});

	it("ends boot warm-up as soon as the first sample arrives", async () => {
		const host = await governed({ mode: "simulate" });
		const { governor, run } = host;
		// Survives several ticks before telemetry takes its first sample.
		for (let tick = 0; tick < 5; tick++) {
			host.now += 1000;
			await governor.tick();
		}
		expect(governor.settings.mode).toBe("simulate");
		expect(governor.state().breaker.tripped).toBe(false);
		// First sample arrives, ending warm-up; 3 stalled ticks now trip.
		await run(1, 0.5);
		for (let tick = 0; tick < 3; tick++) {
			host.now += 1000;
			await governor.tick();
		}
		expect(governor.state().breaker.last?.trigger).toBe("missed-ticks");
		expect(governor.settings.mode).toBe("observe");
		expect(governor.state().breaker.tripped).toBe(true);
	});

	it("records loop-lag trips in simulate without dropping to observe or clearing shadow state", async () => {
		const notified: BreakerEvent[] = [];
		const host = await governed({
			mode: "simulate",
			listener: { tripped: (event) => void notified.push(event) },
		});
		const { governor, telemetry, priority, settings, storage, run } = host;
		await run(31, 0.9);
		telemetry.current = [workload("conversation:a", "normal", 1)];
		await run(1, 0.9);
		expect(governor.state().held.map(({ id }) => id)).toEqual([
			"conversation:a",
		]);
		for (let tick = 0; tick < 15; tick++) {
			host.now += 2500;
			telemetry.push(host.now, 0.9);
			await governor.tick();
		}
		expect(governor.settings.mode).toBe("simulate");
		expect((await settings.read())?.mode).toBe("simulate");
		expect(priority.calls).toBe(0);
		expect(governor.state().held.map(({ id }) => id)).toEqual([
			"conversation:a",
		]);
		expect(governor.state().breaker).toMatchObject({
			tripped: false,
			trips: 1,
		});
		expect(governor.state().breaker.last).toMatchObject({
			trigger: "loop-lag",
			mode: "simulate",
			restored: 0,
			released: 0,
		});
		expect(notified.map((each) => each.trigger)).toEqual(["loop-lag"]);
		await governor.flushed();
		expect(
			(await storage.log<BreakerEvent>("events.jsonl").replay()).map(
				(each) => each.trigger,
			),
		).toEqual(["loop-lag"]);
	});

	it("stays active under loop lag, leaving lag to the trials, and waits on cost and missed ticks while it lags", async () => {
		const host = await governed({
			mode: "active",
			flags: { cpuPriority: true },
		});
		const { governor, telemetry, settings } = host;
		// 2.5 s between ticks: the loop runs 1.5 s late, well past the 1 s p99 limit.
		for (let tick = 0; tick < 40; tick++) {
			host.now += 2500;
			telemetry.push(host.now, 0.5, 40 * GB, 30);
			await governor.tick();
		}
		// A few ticks with no new sample, as a laggy server misses them.
		for (let tick = 0; tick < 5; tick++) {
			host.now += 2500;
			await governor.tick();
		}
		expect(governor.settings.mode).toBe("active");
		expect((await settings.read())?.mode).toBe("active");
		expect(governor.state().breaker).toMatchObject({
			tripped: false,
			trips: 0,
		});
	});

	it("still trips in active when ticks stop for 30 s while the loop lags", async () => {
		const host = await governed({ mode: "active" });
		const { governor, telemetry } = host;
		for (let tick = 0; tick < 40; tick++) {
			host.now += 2500;
			telemetry.push(host.now, 0.5);
			await governor.tick();
		}
		for (let tick = 0; tick < 30; tick++) {
			host.now += 2500;
			await governor.tick();
		}
		expect(governor.settings.mode).toBe("observe");
		expect(governor.state().breaker.last?.trigger).toBe("missed-ticks");
	});

	it("trips when the governor's own sampling is over 2% of a core for a minute", async () => {
		const { governor, telemetry, run } = await governed();
		await run(1, 0.5);
		for (let second = 0; second < 60; second++) {
			telemetry.push(
				1_800_000_000_000 + 10_000 + second * 1000,
				0.5,
				40 * GB,
				30,
			);
			await governor.tick();
		}
		await run(1, 0.5);
		expect(governor.state().breaker.last?.trigger).toBe("cost");
		expect(governor.settings.mode).toBe("observe");
		expect(governor.state().breaker.tripped).toBe(true);
	});

	it("bills its ticks by CPU, not by how long a late or awaiting tick took", async () => {
		const host = await governed({
			mode: "active",
			flags: { cpuPriority: true },
		});
		const { governor, telemetry } = host;
		// Ticks 1.9 s apart, late but under the 1 s lag limit, on a host at
		// 98% CPU, each using 1 ms of CPU: 0.1% of a core, whatever their
		// wall time.
		for (let tick = 0; tick < 70; tick++) {
			host.now += 1900;
			telemetry.push(host.now, 0.98);
			const before = host.used;
			const ticking = governor.tick();
			host.used = before + 1;
			await ticking;
		}
		expect(governor.state().breaker.tripped).toBe(false);
		expect(governor.settings.mode).toBe("active");

		// The same ticks each burning 30 ms of CPU, 3% of a core, trip.
		for (let tick = 0; tick < 70; tick++) {
			host.now += 1000;
			telemetry.push(host.now, 0.98);
			const before = host.used;
			const ticking = governor.tick();
			host.used = before + 30;
			await ticking;
		}
		expect(governor.state().breaker.last?.trigger).toBe("cost");
		expect(governor.settings.mode).toBe("observe");
	});

	it("does not bill a trip's restore to the cost window after it", async () => {
		const host = await governed({ mode: "active" });
		const { governor, telemetry, priority } = host;
		priority.onRestore = () => {
			host.used += 5000;
		};
		for (let second = 0; second < 65; second++) {
			host.now += 1000;
			telemetry.push(host.now, 0.5, 40 * GB, 30);
			await governor.tick();
		}
		expect(governor.state().breaker.last?.trigger).toBe("cost");
		expect(priority.calls).toBe(1);
		host.now += 1000;
		telemetry.push(host.now, 0.5);
		await governor.tick();
		expect(governor.state().cost).toBe(0);
	});

	it("trips from a watchdog and records restores that did not verify", async () => {
		const { governor, priority } = await governed({ mode: "active" });
		priority.failed = [{ pid: 9, reason: "still background" }];
		const event = await governor.trip("watchdog", "page p95 doubled");
		expect(event).toMatchObject({
			trigger: "watchdog",
			verifyFailures: 1,
		});
		expect(governor.settings.mode).toBe("observe");
	});

	it("stays active when the loop-lag watchdog fires, and still trips on other watchdogs", async () => {
		const { governor } = await governed({
			mode: "active",
			flags: { admission: true, cpuPriority: true },
		});
		const dogs = new Watchdogs();
		const activeTag = {
			mode: "active" as const,
			flags: ["admission", "cpuPriority"],
		};
		const start = Date.parse("2026-11-29T07:00:00.000Z");
		for (let second = 0; second < 6 * 60; second += 1) {
			dogs.observe(
				tick(start + second * 1000, { lagMs: 300, apiMs: [10] }),
				activeTag,
			);
		}
		const now = start + 6 * 60 * 1000;
		const card = scorecard([], [], now);
		const verdicts = dogs.verdicts({ now, card, windowMerges: [] });
		expect(verdicts.find((each) => each.name === "loop-lag")?.state).toBe(
			"fired",
		);
		expect(await governor.checkWatchdogs(verdicts)).toBeNull();
		expect(governor.settings.mode).toBe("active");
		expect(governor.state().breaker).toMatchObject({
			tripped: false,
			trips: 0,
		});

		// Other watchdogs (e.g. starvation) still trip the breaker.
		dogs.observe(
			tick(now + STARVED_AFTER_MS + 1000, {
				lagMs: 10,
				holds: [{ id: "mono/c1", hold: "cpu", since: now }],
				machine: { cpu: 0.5, memory: 0.5 },
			}),
			activeTag,
		);
		const starvedVerdicts = dogs.verdicts({
			now: now + STARVED_AFTER_MS + 1000,
			card,
			windowMerges: [],
		});
		const event = await governor.checkWatchdogs(starvedVerdicts);
		expect(event?.trigger).toBe("watchdog");
		expect(event?.reason).toContain("starvation:");
		expect(governor.settings.mode).toBe("observe");
		expect(governor.state().breaker.tripped).toBe(true);
	});

	it("clears once the user sets a mode again", async () => {
		const { governor } = await governed();
		await governor.trip("watchdog", "drill");
		await governor.update({ mode: "simulate" });
		expect(governor.state().breaker).toMatchObject({
			tripped: false,
			trips: 1,
		});
	});

	it("does not trip on loop lag, missed ticks, or cost in observe, and still trips on cost in active", async () => {
		const trips: BreakerEvent[] = [];
		const host = await governed({
			mode: "observe",
			listener: { tripped: (event) => void trips.push(event) },
		});
		const { governor, telemetry, storage } = host;

		// Sustained loop lag in observe records no trip and notifies no listener.
		for (let tick = 0; tick < 40; tick++) {
			host.now += 2500;
			telemetry.push(host.now, 0.5);
			await governor.tick();
		}
		// Missed ticks in observe record no trip.
		for (let tick = 0; tick < 5; tick++) {
			host.now += 1000;
			await governor.tick();
		}
		await governor.flushed();
		expect(governor.state().breaker).toMatchObject({
			tripped: false,
			trips: 0,
			last: null,
		});
		expect(trips).toEqual([]);
		expect(await storage.log<BreakerEvent>("events.jsonl").replay()).toEqual(
			[],
		);

		// In active, with the loop on time, the governor's own cost still trips.
		await governor.update({ mode: "active" });
		for (let second = 0; second < 65; second++) {
			host.now += 1000;
			telemetry.push(host.now, 0.5, 40 * GB, 30);
			await governor.tick();
		}
		expect(governor.state().breaker.tripped).toBe(true);
		expect(governor.state().breaker.last?.trigger).toBe("cost");
		expect(trips.length).toBe(1);

		// Once back in observe after tripping, high sampling cost records no further trip.
		for (let second = 0; second < 65; second++) {
			host.now += 1000;
			telemetry.push(host.now, 0.5, 40 * GB, 30);
			await governor.tick();
		}
		expect(governor.state().breaker.trips).toBe(1);
		expect(trips.length).toBe(1);
	});

	it("does not trip on loop lag while active is held to observe by a holdout", async () => {
		const trips: BreakerEvent[] = [];
		const host = await governed({
			mode: "active",
			listener: { tripped: (event) => void trips.push(event) },
		});
		const { governor, telemetry } = host;
		await governor.holdout("legacy-window");
		for (let tick = 0; tick < 40; tick++) {
			host.now += 2500;
			telemetry.push(host.now, 0.5);
			await governor.tick();
		}
		expect(governor.settings.mode).toBe("active");
		expect(governor.state().breaker.tripped).toBe(false);
		expect(trips).toEqual([]);
	});
});

describe("GovernorRoutes", () => {
	it("serves the health watch with the state, pauses trials, and unlocks a lock", async () => {
		const { governor, telemetry, storage } = await governed({
			mode: "active",
			flags: { admission: true },
		});
		const watch = await new HealthWatch({
			governor,
			numbers: async () => {
				throw new Error("no window closes in this test");
			},
			trials: storage.document(GOVERNOR_TRIALS, { schema: TrialState }),
			timer: new FakeTimer(),
			now: () => 1_800_000_000_000,
			log: new MemoryLogger(),
		}).start();
		const routes = new GovernorRoutes(governor, telemetry, () => watch);
		const state = await (await routes.read()).json();
		expect(state.health).toMatchObject({
			running: true,
			flags: ["admission"],
			current: { arm: "governor" },
		});
		const health = (paused: unknown) =>
			routes.updateHealth(
				new Request("http://x/api/governor/health", {
					method: "PUT",
					body: JSON.stringify({ paused }),
				}),
			);
		expect(health("yes")).rejects.toThrow(/paused/);
		expect(await (await health(true)).json()).toMatchObject({
			running: false,
			idle: "trials are paused",
		});
		await governor.lock(["admission"], {
			reason: "trips",
			detail: "3 trips",
			ids: [],
		});
		expect(
			(await (await routes.health()).json()).lockouts.admission,
		).toMatchObject({
			reason: "trips",
		});
		const unlocked = await (
			await routes.update(
				new Request("http://x/api/governor", {
					method: "PUT",
					body: JSON.stringify({ unlock: ["admission"] }),
				}),
			)
		).json();
		expect(unlocked.settings.lockouts).toEqual({});
		expect(unlocked.health.lockouts).toEqual({});
		watch.dispose();
	});

	it("serves state, workloads by class and decisions, and refuses a bad update", async () => {
		const { governor, telemetry, run } = await governed();
		telemetry.current = [
			workload("server", "protected", 1, "server"),
			workload("leftover:a", "background", 1),
			workload("other", null, 2, "other"),
		];
		await run(31, 0.9);
		telemetry.current.push(workload("conversation:a", "normal", 1));
		await run(1, 0.9);
		const routes = new GovernorRoutes(governor, telemetry);
		const state = await (await routes.read()).json();
		expect(state.settings.mode).toBe("simulate");
		const groups = await (await routes.workloads()).json();
		expect(groups.protected.map((each: { id: string }) => each.id)).toEqual([
			"server",
		]);
		expect(groups.other.length).toBe(1);
		expect(groups.queued.map((each: { id: string }) => each.id)).toEqual([
			"conversation:a",
		]);
		const decisions = await (
			await routes.decisions(
				new Request("http://x/api/governor/decisions?limit=1"),
			)
		).json();
		expect(decisions.length).toBe(1);
		const samples = await (
			await routes.samples(
				new Request("http://x/api/governor/telemetry?seconds=10"),
			)
		).json();
		expect(samples.length).toBe(10);
		expect(samples[0].workloads).toBeUndefined();
		const put = (payload: unknown) =>
			routes.update(
				new Request("http://x/api/governor", {
					method: "PUT",
					body: JSON.stringify(payload),
				}),
			);
		expect(put({ mode: "turbo" })).rejects.toThrow();
		expect(put({ target: 0.99 })).rejects.toThrow();
		const updated = await (await put({ mode: "observe" })).json();
		expect(updated.settings.mode).toBe("observe");
	});
});

describe("locks", () => {
	it("switches a flag off and locks it, back to observe with every priority restored, and keeps it locked across a restart", async () => {
		const storage = new MemoryStorage();
		const locks: string[] = [];
		const { governor, priority } = await governed({
			mode: "active",
			flags: { cpuPriority: true, admission: true },
			storage,
			listener: { locked: (flag) => void locks.push(flag) },
		});
		await governor.lock(["cpuPriority"], {
			reason: "regressed",
			detail: "merges an hour -20%",
			ids: ["w1", "w2"],
		});
		expect(governor.settings.mode).toBe("observe");
		expect(governor.settings.flags.cpuPriority).toBe(false);
		expect(governor.settings.flags.admission).toBe(true);
		expect(governor.settings.lockouts.cpuPriority).toMatchObject({
			reason: "regressed",
			ids: ["w1", "w2"],
		});
		expect(priority.calls).toBe(1);
		expect(locks).toEqual(["cpuPriority"]);
		governor.dispose();
		const again = await governed({ storage });
		expect(again.governor.settings.lockouts.cpuPriority?.reason).toBe(
			"regressed",
		);
		expect(
			again.governor.update({ mode: "active", flags: { cpuPriority: true } }),
		).rejects.toThrow(/locked off/);
		expect(again.governor.settings.flags.cpuPriority).toBe(false);
		await again.governor.update({ unlock: ["cpuPriority"] });
		expect(again.governor.settings.lockouts.cpuPriority).toBeUndefined();
		expect(again.governor.settings.flags.cpuPriority).toBe(false);
		await again.governor.update({ flags: { cpuPriority: true } });
		expect(again.governor.settings.flags.cpuPriority).toBe(true);
	});

	it("locks a flag on for 3 breaker trips under active in 24 h, telling the listener of each trip", async () => {
		const trips: number[] = [];
		const { governor, priority } = await governed({
			mode: "active",
			flags: { admission: true },
			listener: { tripped: (_, recent) => void trips.push(recent) },
		});
		for (let trip = 0; trip < 3; trip++) {
			await governor.update({ mode: "active" });
			await governor.trip("watchdog", `loop-lag ${trip}`);
		}
		expect(trips).toEqual([1, 2, 3]);
		expect(governor.settings.lockouts.admission).toMatchObject({
			reason: "trips",
		});
		expect(governor.settings.lockouts.admission?.ids.length).toBe(3);
		expect(governor.settings.flags.admission).toBe(false);
		expect(priority.calls).toBeGreaterThanOrEqual(4);
	});

	it("does not count trips outside active toward a lock", async () => {
		const { governor } = await governed({
			mode: "simulate",
			flags: { admission: true },
		});
		for (let trip = 0; trip < 3; trip++) {
			await governor.update({ mode: "simulate" });
			await governor.trip("exception", "boom");
		}
		expect(governor.settings.lockouts.admission).toBeUndefined();
	});

	it("acts as observe through a legacy trial window, restoring on the way in", async () => {
		const { governor, priority, run, kinds, telemetry } = await governed({
			mode: "active",
			flags: { cpuPriority: true },
			actuators: null,
		});
		telemetry.current = [workload("leftover:a", "background", 4)];
		await governor.holdout("w-legacy");
		expect(governor.mode).toBe("observe");
		expect(governor.settings.mode).toBe("active");
		expect(priority.calls).toBe(1);
		await run(60, 0.97);
		expect(kinds()).toEqual([]);
		expect(governor.state()).toMatchObject({
			mode: "observe",
			holdout: "w-legacy",
		});
		await governor.holdout(null);
		await run(30, 0.97);
		expect(kinds().length).toBeGreaterThan(0);
	});
});

const GB = 2 ** 30;

/** Telemetry a test writes one sample at a time. */
function scriptedTelemetry() {
	const ring: HostSample[] = [];
	const telemetry = {
		ring,
		current: [] as WorkloadUsage[],
		/** Laid over each sample's memory reading, for a memory drill. */
		memory: {} as Partial<HostSample["memory"]>,
		rates: null as HostSample["rates"],
		trend: null as MemoryTrends | null,
		broken: false,
		latest(): HostSample | null {
			if (telemetry.broken) {
				throw new Error("probe gone");
			}
			return ring.at(-1) ?? null;
		},
		samples: (): readonly HostSample[] => ring,
		workloads: (): readonly WorkloadUsage[] => telemetry.current,
		trends: () => telemetry.trend,
		push(at: number, smoothed: number, available = 40 * GB, cost = 0): void {
			ring.push({
				at,
				cpu: smoothed,
				cores: [smoothed],
				smoothed,
				memory: {
					total: 64 * GB,
					available,
					held: 64 * GB - available,
					compressed: 0,
					purgeable: 0,
					swap: { used: 0, total: 0 },
					counters: null,
					pressure: "normal",
					...telemetry.memory,
				},
				rates: telemetry.rates,
				workloads: telemetry.current.map((use) => ({
					id: use.workload.id,
					kind: use.workload.kind,
					class: use.workload.class,
					label: use.workload.label,
					task: use.workload.task,
					cpu: use.cpu,
					memory: use.memory,
					background: use.background,
					runnable: use.runnable,
					performance: use.performance,
					processes: use.processes,
				})),
				cost,
			});
		},
	};
	return telemetry;
}

/** A priority control that counts its restores. */
function countingPriority() {
	const priority = {
		calls: 0,
		failed: [] as Restored["failed"],
		/** Run on each restore, as a test spends CPU in it. */
		onRestore: () => {},
		async restoreAll(): Promise<Restored> {
			priority.calls++;
			priority.onRestore();
			return { restored: 2, gone: 0, failed: priority.failed };
		},
	};
	return priority;
}

describe("Governor admission gate", () => {
	const ask = (id: string, cls: "normal" | "background" = "normal") => ({
		id,
		label: id,
		class: cls,
		task: null,
	});

	it.each([
		{ mode: "active" as Mode, flags: {} },
		{ mode: "simulate" as Mode, flags: { admission: true } },
		{ mode: "observe" as Mode, flags: { admission: true } },
	])(
		"admits every ask at once, holding nothing, in $mode with flags $flags",
		async (setup) => {
			const { governor, run } = await governed(setup);
			await run(40, 0.97);
			expect(governor.admission.governing).toBe(false);
			expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
			expect(governor.admission.pending()).toEqual([]);
		},
	);

	it("holds a start under CPU contention, saying why and since when, and admits it once CPU falls", async () => {
		const setup = await governed({
			mode: "active",
			flags: { admission: true },
		});
		const { governor, run } = setup;
		await run(31, 0.9);
		const now = setup.now;
		expect(governor.admission.governing).toBe(true);
		const first = governor.admission.ask(ask("task:a"));
		expect(first).toEqual({
			admitted: false,
			reason: "waits on the governor: deciding when it can start",
			memory: false,
			since: now,
		});
		await run(1, 0.9);
		expect(governor.admission.ask(ask("task:a"))).toMatchObject({
			admitted: false,
			reason: "waits on the governor: CPU 90% is above the 85% target",
			since: now,
		});
		expect(governor.state().held.map(({ id }) => id)).toEqual(["task:a"]);
		expect(governor.decisions().at(-1)).toMatchObject({
			kind: "hold",
			outcome: "acted",
			workload: "task:a",
		});
		await run(70, 0.6);
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
		expect(governor.state().held).toEqual([]);
		// Taken once, it is not held again on a later ask (a reopen).
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
		const [wait] = governor.admission.drainWaits();
		expect(wait?.waitedMs).toBeGreaterThan(60_000);
	});

	it("paces admissions one per 10 s while Green, so starts do not stampede", async () => {
		const { governor, run } = await governed({
			mode: "active",
			flags: { admission: true },
		});
		await run(2, 0.3);
		governor.admission.ask(ask("task:a"));
		governor.admission.ask(ask("task:b"));
		await run(1, 0.3);
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
		expect(governor.admission.ask(ask("task:b"))).toMatchObject({
			admitted: false,
			reason: expect.stringMatching(
				/^waits on the governor: one start per 10 s/,
			),
		});
		await run(9, 0.3);
		expect(governor.admission.ask(ask("task:b")).admitted).toBe(false);
		await run(1, 0.3);
		expect(governor.admission.ask(ask("task:b")).admitted).toBe(true);
	});

	it("lets Normal starts go before Background ones, and holds Background near the target", async () => {
		const { governor, run } = await governed({
			mode: "active",
			flags: { admission: true },
		});
		await run(31, 0.8);
		expect(governor.state().cpu.band).toBe("near");
		governor.admission.ask(ask("conversation:hook", "background"));
		governor.admission.ask(ask("task:a"));
		await run(1, 0.8);
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
		expect(
			governor.admission.ask(ask("conversation:hook", "background")),
		).toMatchObject({
			admitted: false,
			reason: expect.stringMatching(/Background starts wait/),
		});
		// Near holds until CPU has stayed at or under 70% for 60 s.
		await run(40, 0.4);
		expect(
			governor.admission.ask(ask("conversation:hook", "background")).admitted,
		).toBe(false);
		await run(40, 0.4);
		expect(
			governor.admission.ask(ask("conversation:hook", "background")).admitted,
		).toBe(true);
	});

	it("admits a start held 20 min by aging whatever the band, without tripping the breaker", async () => {
		const { governor, run } = await governed({
			mode: "active",
			flags: { admission: true },
		});
		await run(31, 0.97);
		governor.admission.ask(ask("task:a"));
		await run(20 * 60 - 1, 0.97);
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(false);
		await run(2, 0.97);
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
		expect(
			governor.decisions().find((each) => each.kind === "admit")?.reason,
		).toMatch(/by aging, whatever the band/);
		expect(governor.state().breaker.tripped).toBe(false);
	});

	it.each([
		{
			how: "admission going off",
			release: (governor: Governor) =>
				governor.update({ flags: { admission: false } }),
		},
		{
			how: "leaving active",
			release: (governor: Governor) => governor.update({ mode: "simulate" }),
		},
		{
			how: "switching off",
			release: (governor: Governor) => governor.update({ mode: "off" }),
		},
		{
			how: "a breaker trip",
			release: (governor: Governor) => governor.trip("watchdog", "a test trip"),
		},
	])("releases every held start at once on $how", async ({ release }) => {
		const { governor, run } = await governed({
			mode: "active",
			flags: { admission: true },
		});
		await run(31, 0.97);
		governor.admission.ask(ask("task:a"));
		await run(1, 0.97);
		let woken = 0;
		governor.admission.events.on("changed", () => {
			woken++;
		});
		await release(governor);
		expect(woken).toBeGreaterThan(0);
		expect(governor.admission.pending()).toEqual([]);
		expect(governor.state().held).toEqual([]);
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
	});

	it("takes a withdrawn start out of line", async () => {
		const { governor, run } = await governed({
			mode: "active",
			flags: { admission: true },
		});
		await run(31, 0.97);
		governor.admission.ask(ask("task:a"));
		governor.admission.withdraw("task:a");
		await run(1, 0.97);
		expect(governor.state().held).toEqual([]);
	});
});

function workload(
	id: string,
	cls: Workload["class"],
	cpu: number,
	kind: Workload["kind"] = cls === "background" ? "leftover" : "conversation",
): WorkloadUsage {
	return {
		workload: { id, kind, class: cls, label: id, task: null },
		cpu,
		background: 0,
		runnable: null,
		performance: null,
		memory: GB,
		processes: 1,
	};
}

/** Actuators that fail the test if anything calls them. */
const FORBIDDEN: GovernorActuators = {
	admission: {
		admit: () => Promise.reject(new Error("admitted")),
		hold: () => Promise.reject(new Error("held")),
	},
	cpuPriority: {
		lower: () => Promise.reject(new Error("lowered")),
		restore: () => Promise.reject(new Error("restored")),
	},
	memoryControl: {
		reclaim: () => Promise.reject(new Error("reclaimed")),
	},
};

async function governed({
	mode = "simulate" as Mode,
	actuators = FORBIDDEN as GovernorActuators | null,
	flags = {} as Partial<GovernorSettings["flags"]>,
	listener = undefined as GovernorListener | undefined,
	storage = new MemoryStorage(),
} = {}) {
	const telemetry = scriptedTelemetry();
	const priority = countingPriority();
	const settings = storage.document(GOVERNOR_SETTINGS, {
		schema: GovernorSettings,
	});
	if ((await settings.read()) === null) {
		await settings.write({
			...DEFAULT_SETTINGS,
			mode,
			flags: { ...DEFAULT_SETTINGS.flags, ...flags },
		});
	}
	const timer = new FakeTimer();
	const log = new MemoryLogger();
	let now = 1_800_000_000_000;
	let used = 0;
	const governor = await new Governor({
		telemetry,
		priority,
		settings,
		decisions: storage.log<Decision>("decisions.jsonl"),
		events: storage.log<BreakerEvent>("events.jsonl"),
		actuators: actuators ?? undefined,
		...(listener === undefined ? {} : { listener }),
		timer,
		now: () => now,
		cpu: () => used,
		log,
	}).start();
	return {
		governor,
		telemetry,
		priority,
		settings,
		storage,
		timer,
		/** Runs `seconds` of samples at `cpu`, ticking after each. */
		async run(seconds: number, cpu: number, available?: number) {
			for (let second = 0; second < seconds; second++) {
				now += 1000;
				telemetry.push(now, cpu, available);
				await governor.tick();
			}
		},
		get now() {
			return now;
		},
		set now(value: number) {
			now = value;
		},
		/** The CPU in ms the governor's thread has used, as its clock reads. */
		get used() {
			return used;
		},
		set used(value: number) {
			used = value;
		},
		kinds: () => governor.decisions().map((each) => each.kind),
	};
}

describe("Governor memory control", () => {
	const ask = (id: string) => ({
		id,
		label: id,
		class: "normal" as const,
		task: null,
	});

	/** A memoryControl lever that records what it is told. */
	function recordingLever() {
		const lever = {
			reclaimed: [] as string[][],
			halts: 0,
			async reclaim(leftovers: Workload[]): Promise<boolean> {
				lever.reclaimed.push(leftovers.map(({ id }) => id));
				return true;
			},
			halt(): void {
				lever.halts++;
			},
		};
		return lever;
	}

	async function memoryGoverned(
		flags: Partial<GovernorSettings["flags"]> = { memoryControl: true },
		listener?: GovernorListener,
	) {
		const lever = recordingLever();
		const setup = await governed({
			mode: "active",
			flags,
			actuators: { memoryControl: lever },
			listener,
		});
		return { ...setup, lever };
	}

	it.each([
		{
			drill: "available memory under 10%",
			apply: (scripted: ReturnType<typeof scriptedTelemetry>) => {
				scripted.memory = { available: 5 * GB };
			},
			why: "under 10% of memory is available",
		},
		{
			drill: "the kernel warning of pressure",
			apply: (scripted: ReturnType<typeof scriptedTelemetry>) => {
				scripted.memory = { pressure: "warn" };
			},
			why: "the kernel warns of memory pressure",
		},
	])(
		"holds every start within one tick on $drill while CPU idles, though admission is off",
		async ({ apply, why }) => {
			const { governor, telemetry, run } = await memoryGoverned();
			await run(5, 0.05);
			expect(governor.admission.governing).toBe(false);
			expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
			apply(telemetry);
			await run(1, 0.05);
			expect(governor.state().memory.state).toBe("constrained");
			expect(governor.admission.governing).toBe(true);
			governor.admission.ask(ask("task:b"));
			await run(1, 0.05);
			expect(governor.admission.ask(ask("task:b"))).toMatchObject({
				admitted: false,
				memory: true,
				reason: `waits on the governor: memory is constrained, as ${why}`,
			});
			expect(
				governor.decisions().filter((each) => each.outcome === "acted"),
			).toEqual([
				expect.objectContaining({ kind: "memory", flag: "memoryControl" }),
				expect.objectContaining({ kind: "hold", flag: "memoryControl" }),
			]);
		},
	);

	it("holds no start for memory in active when memoryControl is off, even with admission on", async () => {
		const { governor, telemetry, run } = await memoryGoverned({
			admission: true,
		});
		await run(2, 0.05);
		telemetry.memory = { available: 5 * GB };
		governor.admission.ask(ask("task:a"));
		await run(1, 0.05);
		expect(governor.state().memory.state).toBe("constrained");
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
	});

	it("does not pace starts to the CPU while it governs for memory alone", async () => {
		const { governor, telemetry, run } = await memoryGoverned();
		telemetry.memory = { available: 5 * GB };
		await run(40, 0.97);
		governor.admission.ask(ask("task:a"));
		await run(1, 0.97);
		const held = governor.admission.ask(ask("task:a"));
		expect(held).toMatchObject({ admitted: false, memory: true });
		expect(
			governor.decisions().some((each) => /CPU .* above/.test(each.reason)),
		).toBe(false);
	});

	it("only watches on a compressor spike or a falling trend, holding nothing", async () => {
		const { governor, telemetry, run } = await memoryGoverned();
		telemetry.memory = { compressed: 8 * GB };
		await run(1, 0.05);
		expect(governor.state().memory).toMatchObject({
			state: "watch",
			why: "the compressor holds 10% or more of memory",
		});
		telemetry.memory = {};
		telemetry.trend = {
			available: -GB,
			compressed: null,
			governed: null,
			tenPercentIn: 8,
		};
		await run(1, 0.05);
		expect(governor.state().memory.state).toBe("watch");
		expect(governor.admission.governing).toBe(false);
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
	});

	it("goes critical on swap growing 1 GB in 5 min, reclaiming only ownerless leftovers and offering the rest", async () => {
		const critical: MemoryCritical[] = [];
		const { governor, telemetry, run, lever } = await memoryGoverned(
			{ memoryControl: true },
			{ memoryCritical: (event) => void critical.push(event) },
		);
		telemetry.current = [
			workload("leftover:browser", "background", 0),
			workload("conversation:a", "normal", 1),
			workload("server", "protected", 1, "server"),
		];
		telemetry.memory = { swap: { used: 0, total: 4 * GB } };
		await run(2, 0.05);
		telemetry.memory = { swap: { used: 1.5 * GB, total: 4 * GB } };
		await run(1, 0.05);
		expect(governor.state().memory).toMatchObject({
			state: "critical",
			why: "swap grew by 1 GB or more in 5 minutes",
		});
		expect(lever.reclaimed).toEqual([["leftover:browser"]]);
		expect(critical).toEqual([
			expect.objectContaining({
				swapDeltaMb: 1536,
				reclaimed: ["leftover:browser"],
				offered: [
					{ id: "conversation:a", label: "conversation:a", memory: GB },
				],
			}),
		]);
		// The same leftover is not stopped twice; a new one is, after the cooldown.
		await run(29, 0.05);
		expect(lever.reclaimed).toHaveLength(1);
		telemetry.current.push(workload("leftover:rig", "background", 0));
		await run(1, 0.05);
		expect(lever.reclaimed).toEqual([["leftover:browser"], ["leftover:rig"]]);
		const reclaims = governor
			.decisions()
			.filter((each) => /ownerless/.test(each.reason));
		expect(reclaims.every((each) => each.outcome === "acted")).toBe(true);
		expect(reclaims[0]?.reason).toBe(
			"Memory critical: stop 1 ownerless leftover to free memory (leftover:browser)",
		);
	});

	it("steps down one state per 2 min clear and releases held starts once no longer constrained", async () => {
		const { governor, telemetry, run } = await memoryGoverned();
		await run(1, 0.05);
		telemetry.memory = { available: 5 * GB };
		await run(1, 0.05);
		governor.admission.ask(ask("task:a"));
		await run(1, 0.05);
		telemetry.memory = {};
		let woken = 0;
		governor.admission.events.on("changed", () => {
			woken++;
		});
		await run(120, 0.05);
		expect(governor.state().memory.state).toBe("constrained");
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(false);
		await run(1, 0.05);
		expect(governor.state().memory.state).toBe("watch");
		expect(woken).toBeGreaterThan(0);
		expect(governor.admission.pending()).toEqual([]);
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
		await run(119, 0.05);
		expect(governor.state().memory.state).toBe("watch");
		await run(1, 0.05);
		expect(governor.state().memory.state).toBe("normal");
	});

	it.each([
		{
			how: "memoryControl going off",
			release: (governor: Governor) =>
				governor.update({ flags: { memoryControl: false } }),
		},
		{
			how: "a breaker trip",
			release: (governor: Governor) => governor.trip("watchdog", "a test trip"),
		},
	])(
		"releases memory holds and halts reclaiming at once on $how",
		async ({ release }) => {
			const { governor, telemetry, run, lever } = await memoryGoverned();
			telemetry.current = [workload("leftover:a", "background", 0)];
			telemetry.memory = { available: 2 * GB };
			await run(1, 0.05);
			governor.admission.ask(ask("task:a"));
			await run(1, 0.05);
			expect(governor.admission.ask(ask("task:a")).admitted).toBe(false);
			expect(lever.reclaimed).toHaveLength(1);
			await release(governor);
			expect(lever.halts).toBeGreaterThan(0);
			expect(governor.admission.governing).toBe(false);
			expect(governor.admission.ask(ask("task:a")).admitted).toBe(true);
			await run(60, 0.05);
			expect(lever.reclaimed).toHaveLength(1);
		},
	);

	it("never trips for starvation while memory stays critical", async () => {
		const { governor, telemetry, run } = await memoryGoverned();
		telemetry.memory = { available: 2 * GB };
		await run(1, 0.05);
		governor.admission.ask(ask("task:a"));
		await run(21 * 60, 0.05);
		expect(governor.admission.ask(ask("task:a")).admitted).toBe(false);
		expect(governor.state().breaker.tripped).toBe(false);
	});
});

describe("Governor guardrails and manual overrides", () => {
	it("updates memory guardrails with ordering validation and resets defaults", async () => {
		const { governor, telemetry, run } = await governed({
			mode: "active",
			flags: { memoryControl: true },
		});
		await governor.update({
			target: 0.75,
			memory: {
				watchAvailable: 0.3,
				constrainedAvailable: 0.15,
				criticalAvailable: 0.08,
			},
		});
		expect(governor.settings.target).toBe(0.75);
		expect(governor.settings.memory).toEqual({
			watchAvailable: 0.3,
			constrainedAvailable: 0.15,
			criticalAvailable: 0.08,
		});
		// 14% available now triggers Constrained under the tuned 15% guardrail.
		telemetry.memory = { available: 9 * GB };
		await run(1, 0.2);
		expect(governor.state().memory.state).toBe("constrained");

		// Unordered guardrails are refused.
		expect(
			governor.update({
				memory: { criticalAvailable: 0.15, constrainedAvailable: 0.1 },
			}),
		).rejects.toThrow(/ordered/);

		// Reset restores target and memory guardrails together.
		await governor.update({ resetDefaults: true });
		expect(governor.settings.target).toBe(0.85);
		expect(governor.settings.memory).toEqual({
			watchAvailable: 0.2,
			constrainedAvailable: 0.1,
			criticalAvailable: 0.05,
		});
	});

	it("supports pause, protect, drain, admitNow, and critical-only stop overrides via routes", async () => {
		const lowered: string[] = [];
		const restored: string[] = [];
		const stopped: string[] = [];
		const { governor, telemetry, run } = await governed({
			mode: "active",
			flags: { admission: true, cpuPriority: true, memoryControl: true },
			actuators: {
				cpuPriority: {
					lower: async (item) => {
						lowered.push(item.id);
						return true;
					},
					restore: async (item) => {
						restored.push(item.id);
						return true;
					},
				},
				memoryControl: {
					reclaim: async () => true,
					stop: async (item) => {
						stopped.push(item.id);
						return true;
					},
				},
			},
		});
		telemetry.current = [
			workload("conv:a", "normal", 4),
			workload("server", "protected", 0.3),
		];
		const routes = new GovernorRoutes(
			governor,
			telemetry,
			() => null,
			() => [
				{
					id: "triage-1",
					project: "mono",
					title: "Governor triage",
					startedAt: "2026-11-28T20:00:00.000Z",
					archived: false,
				},
			],
		);

		// Pause override holds active to observe, and clears cleanly.
		const paused = (await (
			await routes.setOverride(
				new Request("http://x/api/governor/overrides", {
					method: "POST",
					body: JSON.stringify({ kind: "pause", minutes: 15 }),
				}),
			)
		).json()) as GovernorState & { triage: unknown[] };
		expect(paused.mode).toBe("observe");
		expect(paused.overrides.pauseUntil).not.toBeNull();
		expect(paused.triage).toHaveLength(1);
		expect(governor.hasActiveOverride()).toBe(true);

		const resumed = (await (
			await routes.clearOverride(
				new Request("http://x/api/governor/overrides?kind=pause", {
					method: "DELETE",
				}),
			)
		).json()) as GovernorState;
		expect(resumed.mode).toBe("active");
		expect(resumed.overrides.pauseUntil).toBeNull();

		// Drain override moves workload to efficiency cores and refuses Protected.
		expect(
			governor.setOverride({
				kind: "drain",
				workloadId: "server",
				minutes: 60,
			}),
		).rejects.toThrow(/protected/i);
		await routes.setOverride(
			new Request("http://x/api/governor/overrides", {
				method: "POST",
				body: JSON.stringify({
					kind: "drain",
					workloadId: "conv:a",
					label: "task-a",
					minutes: 15,
				}),
			}),
		);
		expect(lowered).toEqual(["conv:a"]);
		expect(governor.state().lowered[0]?.reason).toContain("Manual override");

		// Protecting it restores immediately.
		await routes.setOverride(
			new Request("http://x/api/governor/overrides", {
				method: "POST",
				body: JSON.stringify({
					kind: "protect",
					workloadId: "conv:a",
					label: "task-a",
					minutes: 60,
				}),
			}),
		);
		expect(restored).toEqual(["conv:a"]);
		expect(governor.state().lowered).toEqual([]);

		// Clear workload override.
		await routes.clearOverride(
			new Request("http://x/api/governor/overrides?workload=conv:a", {
				method: "DELETE",
			}),
		);
		expect(governor.state().overrides.workloads).toEqual({});

		// Admit a held start immediately via /api/governor/admit.
		const heldAsk = {
			id: "task:held",
			label: "task-held",
			class: "normal" as const,
			task: "task-held",
		};
		await run(35, 0.92);
		governor.admission.ask(heldAsk);
		await run(1, 0.92);
		expect(governor.admission.ask(heldAsk).admitted).toBe(false);
		const admitRes = (await (
			await routes.admit(
				new Request("http://x/api/governor/admit", {
					method: "POST",
					body: JSON.stringify({ id: "task:held" }),
				}),
			)
		).json()) as { admitted: boolean };
		expect(admitRes.admitted).toBe(true);
		expect(governor.admission.ask(heldAsk).admitted).toBe(true);

		// Stop workload refused while memory is normal, allowed while critical.
		expect(governor.stopWorkload("conv:a")).rejects.toThrow(/critical/);
		telemetry.memory = { available: 2 * GB };
		await run(1, 0.2);
		expect(governor.state().memory.state).toBe("critical");
		expect(governor.state().memory.offered.map((each) => each.id)).toContain(
			"conv:a",
		);
		const stopRes = (await (
			await routes.stop(
				new Request("http://x/api/governor/stop", {
					method: "POST",
					body: JSON.stringify({ id: "conv:a" }),
				}),
			)
		).json()) as { stopped: boolean };
		expect(stopRes.stopped).toBe(true);
		expect(stopped).toEqual(["conv:a"]);
	});
});
