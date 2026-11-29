import { describe, expect, it } from "bun:test";
import { ATTRIBUTIONS, type GovernorTag, WindowAccumulator } from "./index";
import { tick } from "./testing";
import { STARVED_AFTER_MS, WINDOW_MS } from "./windows";

const T0 = Date.parse("2026-11-28T10:00:00.000Z");
const OBSERVE: GovernorTag = { mode: "observe", flags: [] };
const ACTIVE: GovernorTag = { mode: "active", flags: ["admission"] };

describe("WindowAccumulator", () => {
	it("sums the waits of starts the governor's gate let through", () => {
		const windows = new WindowAccumulator();
		windows.add(tick(T0, { admissionWaitsMs: [1000, 3000] }), ACTIVE);
		windows.add(tick(T0 + 1000, { admissionWaitsMs: [] }), ACTIVE);
		windows.add(tick(T0 + 2000, { admissionWaitsMs: [20_000] }), ACTIVE);
		const window = windows.close(T0 + 3000);
		expect(window?.queue.admission).toEqual({
			count: 3,
			meanWaitMs: 8000,
			p95WaitMs: 20_000,
		});
	});

	it("gives each task-second to exactly one category, the shares adding to the whole", () => {
		const windows = new WindowAccumulator();
		const order = ["human", "merge", "inference", "unattributed"] as const;
		for (let second = 0; second < 120; second += 1) {
			windows.add(
				tick(T0 + second * 1000, {
					tasks: [0, 1, 2].map((at) => ({
						project: at === 2 ? "other" : "mono",
						task: `t${at}`,
						attribution: order[(second + at) % order.length] ?? "unattributed",
						busyCard: false,
					})),
				}),
				OBSERVE,
			);
		}
		const window = windows.close(T0 + 120_000);
		expect(window?.taskSeconds).toBe(360);
		const total = ATTRIBUTIONS.reduce(
			(sum, each) => sum + (window?.attributed[each] ?? 0),
			0,
		);
		expect(total).toBe(360);
		expect(window?.attributed.human).toBe(90);
		expect(window?.attributed.cpu).toBe(0);
		// Per project the same seconds, split.
		const mono = window?.projects.mono;
		const other = window?.projects.other;
		const projectTotal = ATTRIBUTIONS.reduce(
			(sum, each) => sum + (mono?.[each] ?? 0) + (other?.[each] ?? 0),
			0,
		);
		expect(projectTotal).toBe(360);
		expect(window?.live).toEqual({ mean: 3, peak: 3 });
		expect(window?.busySeconds).toBe(120);
	});

	it("closes a window when the mode or flags change, tagging each with its own", () => {
		const windows = new WindowAccumulator();
		expect(windows.add(tick(T0), OBSERVE)).toBeNull();
		expect(windows.add(tick(T0 + 1000), OBSERVE)).toBeNull();
		const closed = windows.add(tick(T0 + 2000), ACTIVE);
		expect(closed?.mode).toBe("observe");
		expect(closed?.arm).toBe("legacy");
		expect(closed?.samples).toBe(2);
		const next = windows.add(tick(T0 + 3000), {
			mode: "active",
			flags: ["admission", "cpuPriority"],
		});
		expect(next?.arm).toBe("governor");
		expect(next?.flags).toEqual(["admission"]);
	});

	it("closes a window once it has run its hour", () => {
		const windows = new WindowAccumulator();
		windows.add(tick(T0), OBSERVE);
		expect(windows.add(tick(T0 + WINDOW_MS - 1000), OBSERVE)).toBeNull();
		const closed = windows.add(tick(T0 + WINDOW_MS), OBSERVE);
		expect(closed?.start).toBe(new Date(T0).toISOString());
		expect(closed?.samples).toBe(2);
	});

	it("counts demand against what was admitted", () => {
		const windows = new WindowAccumulator();
		const live = [
			{
				project: "mono",
				task: "a",
				attribution: "inference" as const,
				busyCard: false,
			},
		];
		windows.add(
			tick(T0, {
				tasks: live,
				demand: {
					ready: 3,
					reserved: 1,
					starting: 1,
					busy: true,
					paused: false,
				},
			}),
			OBSERVE,
		);
		windows.add(
			tick(T0 + 1000, {
				tasks: live,
				demand: {
					ready: 0,
					reserved: 0,
					starting: 0,
					busy: false,
					paused: false,
				},
			}),
			OBSERVE,
		);
		const window = windows.close(T0 + 2000);
		// Wanted: 1 live + 3 ready + 1 reserved, then 1; admitted: 1 live + 1 starting, then 1.
		expect(window?.queue.wanted).toEqual({ mean: 3, peak: 5 });
		expect(window?.queue.admitted).toEqual({ mean: 1.5, peak: 2 });
		expect(window?.queue.constrainedSeconds).toBe(1);
		expect(window?.interventions.busyHolds).toBe(1);
		expect(window?.interventions.busyHoldSeconds).toBe(1);
	});

	it("counts a start held for a busy machine past 20 minutes with CPU low as starved once", () => {
		const windows = new WindowAccumulator();
		const hold = { id: "mono/c1", hold: "cpu" as const, since: T0 };
		windows.add(tick(T0 + STARVED_AFTER_MS - 1000, { holds: [hold] }), OBSERVE);
		windows.add(
			tick(T0 + STARVED_AFTER_MS, {
				holds: [hold],
				machine: { cpu: 0.9, memory: 0.5 },
			}),
			OBSERVE,
		);
		windows.add(tick(T0 + STARVED_AFTER_MS + 1000, { holds: [hold] }), OBSERVE);
		windows.add(tick(T0 + STARVED_AFTER_MS + 2000, { holds: [hold] }), OBSERVE);
		const window = windows.close(T0 + STARVED_AFTER_MS + 3000);
		expect(window?.starved).toBe(1);
		expect(window?.queue.heldSeconds.cpu).toBe(4);
		expect(window?.queue.resourceSeconds).toBe(4);
	});

	it("counts each busy card once, however long it waits", () => {
		const windows = new WindowAccumulator();
		const card = {
			project: "mono",
			task: "a",
			attribution: "human" as const,
			busyCard: true,
			cardKey: "c1/at",
		};
		for (let second = 0; second < 5; second += 1) {
			windows.add(tick(T0 + second * 1000, { tasks: [card] }), OBSERVE);
		}
		const window = windows.close(T0 + 5000);
		expect(window?.interventions.busyCards).toBe(1);
		expect(window?.interventions.busyCardSeconds).toBe(5);
	});

	it("keeps peak and sustained use, sustained as the busiest whole minute", () => {
		const windows = new WindowAccumulator();
		for (let second = 0; second < 180; second += 1) {
			// One spike, and a busier middle minute.
			const cpu = second === 10 ? 1 : second >= 60 && second < 120 ? 0.8 : 0.4;
			windows.add(
				tick(T0 + second * 1000, {
					machine: { cpu, memory: 0.5 },
					lagMs: second === 5 ? 400 : 2,
					apiMs: [10, 20],
				}),
				OBSERVE,
			);
		}
		const window = windows.close(T0 + 180_000);
		expect(window?.utilization.cpu.peak).toBe(1);
		expect(window?.utilization.cpu.sustained).toBe(0.8);
		expect(window?.utilization.memory.sustained).toBe(0.5);
		expect(window?.lag.maxMs).toBe(400);
		expect(window?.lag.p99Ms).toBe(2);
		expect(window?.api).toEqual({ count: 360, p95Ms: 20 });
	});
});
