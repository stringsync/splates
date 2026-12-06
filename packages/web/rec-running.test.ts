import { describe, expect, test } from "bun:test";
import type { RecState } from "@splates/server/rec/browser";
import { FakeTimer } from "core/time/testing";
import { RecRunning } from "./rec-running";

function stateWith(running: boolean): RecState {
	return { status: { running } } as RecState;
}

describe("RecRunning", () => {
	test("says rec runs while a session is open, and stops saying so after", async () => {
		let running = true;
		const timer = new FakeTimer();
		const rec = new RecRunning(async () => stateWith(running), timer);
		let changes = 0;
		const off = rec.subscribe(() => {
			changes += 1;
		});
		await Bun.sleep(0);
		expect(rec.isRunning()).toBe(true);

		running = false;
		timer.fireIntervals();
		await Bun.sleep(0);
		expect(rec.isRunning()).toBe(false);
		expect(changes).toBe(2);
		off();
	});

	test("stays off while no session is open", async () => {
		const rec = new RecRunning(async () => stateWith(false), new FakeTimer());
		const off = rec.subscribe(() => {});
		await Bun.sleep(0);
		expect(rec.isRunning()).toBe(false);
		off();
	});
});
