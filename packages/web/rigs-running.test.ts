import { describe, expect, test } from "bun:test";
import type { RigsPage, RunState } from "@splates/server/rigs/browser";
import { FakeTimer } from "core/time/testing";
import { RigsRunning } from "./rigs-running";

function pageWith(...states: RunState[]): RigsPage {
	return { runs: states.map((state) => ({ state })) } as RigsPage;
}

describe("RigsRunning", () => {
	test("says a rig runs until every run has exited", async () => {
		let states: RunState[] = ["healthy", "exited"];
		const timer = new FakeTimer();
		const rigs = new RigsRunning(async () => pageWith(...states), timer);
		let changes = 0;
		const off = rigs.subscribe(() => {
			changes += 1;
		});
		await Bun.sleep(0);
		expect(rigs.isRunning()).toBe(true);

		states = ["exited", "exited"];
		timer.fireIntervals();
		await Bun.sleep(0);
		expect(rigs.isRunning()).toBe(false);
		expect(changes).toBe(2);
		off();
	});

	test.each(["starting", "unhealthy"] as const)(
		"counts a %s run as running",
		async (state) => {
			const rigs = new RigsRunning(
				async () => pageWith(state),
				new FakeTimer(),
			);
			const off = rigs.subscribe(() => {});
			await Bun.sleep(0);
			expect(rigs.isRunning()).toBe(true);
			off();
		},
	);

	test("stays off with no runs", async () => {
		const rigs = new RigsRunning(async () => pageWith(), new FakeTimer());
		const off = rigs.subscribe(() => {});
		await Bun.sleep(0);
		expect(rigs.isRunning()).toBe(false);
		off();
	});
});
