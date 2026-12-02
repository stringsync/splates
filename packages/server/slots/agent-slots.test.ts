import { beforeEach, describe, expect, it } from "bun:test";
import { Duration } from "core/time";
import { FakeWallClock } from "core/time/testing";
import { MemoryStorage } from "../storage/memory-storage";
import { AgentSlots, type SlotsFile } from "./index";

describe("AgentSlots", () => {
	let clock: FakeWallClock;
	let active: number;
	let storage: MemoryStorage;
	let slots: AgentSlots;
	const calm = { cpu: 0.2, memory: 0.4 };

	beforeEach(async () => {
		clock = new FakeWallClock(1_000);
		active = 0;
		storage = new MemoryStorage();
		slots = new AgentSlots(
			storage.document<SlotsFile>("agent-slots.json"),
			clock,
			() => active,
		);
		await slots.load();
	});

	it("starts at a base limit of 8, full once 8 run", () => {
		expect(slots.limit()).toBe(8);
		active = 7;
		expect(slots.reason()).toBeNull();
		active = 8;
		expect(slots.full()).toBe(true);
		expect(slots.reason()).toBe("slots full (8/8)");
		active = 9;
		expect(slots.reason()).toBe("slots full (9/8)");
	});

	it("keeps the base limit the person sets, refusing one under 1", async () => {
		await slots.setBase(3);
		const again = new AgentSlots(
			storage.document<SlotsFile>("agent-slots.json"),
			clock,
			() => active,
		);
		await again.load();
		expect(again.limit()).toBe(3);
		expect(slots.setBase(0)).rejects.toThrow();
		expect(slots.setBase(1.5)).rejects.toThrow();
	});

	it("boosts in steps of 4 and reverts once no queued task waits", () => {
		slots.report("/a", 5);
		slots.raise();
		expect(slots.limit()).toBe(12);
		slots.raise();
		expect(slots.snapshot()).toMatchObject({
			baseLimit: 8,
			effectiveLimit: 16,
			boost: 8,
			waiting: 5,
		});
		slots.report("/b", 2);
		slots.report("/a", 0);
		expect(slots.limit()).toBe(16);
		slots.report("/b", 0);
		expect(slots.limit()).toBe(8);
	});

	it("reverts by hand without touching what runs", () => {
		slots.report("/a", 5);
		slots.raise();
		active = 11;
		slots.revert();
		expect(slots.snapshot()).toMatchObject({
			active: 11,
			effectiveLimit: 8,
			boost: 0,
		});
		expect(slots.reason()).toBe("slots full (11/8)");
	});

	describe("nudge", () => {
		beforeEach(() => {
			active = 8;
			slots.report("/a", 4);
		});

		it("shows only after the machine stays calm for a minute", () => {
			slots.sample(calm);
			expect(slots.snapshot().nudge).toBeNull();
			clock.advance(Duration.secs(30));
			slots.sample(calm);
			expect(slots.snapshot().nudge).toBeNull();
			clock.advance(Duration.secs(30));
			slots.sample(calm);
			expect(slots.snapshot().nudge).toEqual({
				suggestedLimit: 12,
				cpu: 0.2,
				memory: 0.4,
			});
		});

		it("starts its minute over when the machine gets busy", () => {
			slots.sample(calm);
			clock.advance(Duration.secs(50));
			slots.sample({ cpu: 0.65, memory: 0.4 });
			clock.advance(Duration.secs(20));
			slots.sample(calm);
			expect(slots.snapshot().nudge).toBeNull();
		});

		it("stays through a little load once shown, hiding when plainly busy", () => {
			slots.sample(calm);
			clock.advance(Duration.secs(60));
			slots.sample(calm);
			slots.sample({ cpu: 0.65, memory: 0.8 });
			expect(slots.snapshot().nudge).not.toBeNull();
			slots.sample({ cpu: 0.72, memory: 0.4 });
			expect(slots.snapshot().nudge).toBeNull();
			slots.sample({ cpu: 0.65, memory: 0.4 });
			expect(slots.snapshot().nudge).toBeNull();
		});

		it("needs slots full and a long queue", () => {
			slots.sample(calm);
			clock.advance(Duration.secs(60));
			slots.sample(calm);
			expect(slots.snapshot().nudge).not.toBeNull();
			active = 7;
			expect(slots.snapshot().nudge).toBeNull();
			active = 8;
			slots.report("/a", 3);
			expect(slots.snapshot().nudge).toBeNull();
		});

		it("stays dismissed for the burst, showing again once the queue drained and filled", () => {
			slots.sample(calm);
			clock.advance(Duration.secs(60));
			slots.sample(calm);
			slots.dismiss();
			expect(slots.snapshot().nudge).toBeNull();
			slots.sample(calm);
			expect(slots.snapshot().nudge).toBeNull();
			slots.report("/a", 0);
			slots.report("/a", 6);
			slots.sample(calm);
			expect(slots.snapshot().nudge).not.toBeNull();
		});

		it("suggests 4 past a boosted limit", () => {
			slots.raise();
			active = 12;
			slots.sample(calm);
			clock.advance(Duration.secs(60));
			slots.sample(calm);
			expect(slots.snapshot().nudge?.suggestedLimit).toBe(16);
		});
	});
});
