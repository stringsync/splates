import { describe, expect, it } from "bun:test";
import { Duration } from "core/time";
import { FakeWallClock } from "core/time/testing";
import { Conversations } from "../conversations";
import { HookStore } from "../hooks";
import { Testing } from "../testing";
import { Automations } from "./automations";

describe("Automations signal expiry", () => {
	it("marks once: true signal hooks finished after their first firing", async () => {
		await using deps = await Testing.open();
		const clock = new FakeWallClock(Date.parse("2026-12-08T10:00:00.000Z"));
		const store = new HookStore(deps.storage);
		await store.add(
			{ signal: "demo.once" },
			{ kind: "run", command: "true" },
			"One-shot",
			{ once: true },
		);
		await store.add(
			{ signal: "demo.recurring" },
			{ kind: "run", command: "true" },
			"Recurring",
		);

		const automations = new Automations(
			deps,
			async () => "demo",
			undefined,
			undefined,
			undefined,
			clock,
		);
		const conversations = new Conversations(`${deps.dir}/conversations`, [], {
			storage: deps.storage.within("conversations"),
		});
		await automations.start(conversations, deps.journal);
		try {
			expect(await automations.signalRaised("demo.once", "test", null)).toBe(1);
			expect((await store.read())[0]?.finishedAt).toBe(
				"2026-12-08T10:00:00.000Z",
			);
			expect(await automations.signalRaised("demo.once", "test", null)).toBe(0);

			expect(
				await automations.signalRaised("demo.recurring", "test", null),
			).toBe(1);
			expect((await store.read())[1]?.finishedAt).toBeUndefined();
			expect(
				await automations.signalRaised("demo.recurring", "test", null),
			).toBe(1);
		} finally {
			automations.dispose();
		}
	});

	it("skips firing past expiresAt and marks overdue hooks finished on startup and raises", async () => {
		await using deps = await Testing.open();
		const clock = new FakeWallClock(Date.parse("2026-12-08T10:00:00.000Z"));
		const store = new HookStore(deps.storage);
		await store.add(
			{ signal: "demo.already-expired" },
			{ kind: "run", command: "true" },
			undefined,
			{ expiresAt: "2026-12-08T09:00:00.000Z" },
		);
		await store.add(
			{ signal: "demo.expires-soon" },
			{ kind: "run", command: "true" },
			undefined,
			{ expiresAt: "2026-12-08T11:00:00.000Z" },
		);

		const automations = new Automations(
			deps,
			async () => "demo",
			undefined,
			undefined,
			undefined,
			clock,
		);
		const conversations = new Conversations(`${deps.dir}/conversations`, [], {
			storage: deps.storage.within("conversations"),
		});
		await automations.start(conversations, deps.journal);
		try {
			// Overdue hook is finished immediately on startup.
			expect((await store.read())[0]?.finishedAt).toBe(
				"2026-12-08T10:00:00.000Z",
			);
			expect(
				await automations.signalRaised("demo.expires-soon", "test", null),
			).toBe(1);

			clock.advance(Duration.hrs(2));
			expect(
				await automations.signalRaised("demo.expires-soon", "test", null),
			).toBe(0);
			expect((await store.read())[1]?.finishedAt).toBe(
				"2026-12-08T12:00:00.000Z",
			);
		} finally {
			automations.dispose();
		}
	});

	it("exposes notice on server-paused hooks through onSignals", async () => {
		await using deps = await Testing.open();
		const store = new HookStore(deps.storage);
		await store.add(
			{ signal: "demo.expired" },
			{ kind: "run", command: "true" },
		);
		const automations = new Automations(deps, async () => "demo");
		await automations.expireSignal("demo.expired");

		expect(await automations.onSignals()).toEqual([
			{
				id: "1",
				name: null,
				signal: "demo.expired",
				paused: true,
				finished: false,
				notice: "Source removed: signal expired",
			},
		]);
	});
});
