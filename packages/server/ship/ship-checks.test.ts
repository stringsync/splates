import { expect, test } from "bun:test";
import { NoopLogger } from "../noop-logger";
import type { RunState } from "./run-state";
import { type OpenCheck, ShipChecks } from "./ship-checks";

test("starts each check the run carries, for the step that asked", async () => {
	const desk = new FakeDesk([
		check(1),
		check(2, { change: null }),
		check(3, { change: "later" }),
	]);
	const started = await checksOver(desk).start("app-staging");
	expect(started).toEqual({
		run: "run-1",
		step: "staging-checks",
		since: 100,
		checks: [{ id: 1, subject: "check 1" }],
	});
	expect(desk.taken).toEqual([
		{ task: 1, run: "run-1", step: "staging-checks" },
	]);
	expect(desk.started).toEqual([1]);
});

test("follows a check already under way without starting it again", async () => {
	const desk = new FakeDesk([check(1, { takenBy: "check-1" })]);
	const started = await checksOver(desk).start("app-staging");
	expect(started.checks).toEqual([{ id: 1, subject: "check 1" }]);
	expect(desk.started).toEqual([]);
});

test("starts again a check an earlier ship's agent set aside", async () => {
	const desk = new FakeDesk([check(1, { deferredAt: 50 })]);
	await checksOver(desk).start("app-staging");
	expect(desk.started).toEqual([1]);
});

test("refuses when no ship under way ships the target", async () => {
	const desk = new FakeDesk([check(1)]);
	const over = checksOver(desk, [{ ...RUN, status: "done" }]);
	expect(over.start("app-staging")).rejects.toThrow("No ship under way");
	expect(desk.started).toEqual([]);
});

test("a check passes once its agent removes it, and fails when set aside since", async () => {
	const desk = new FakeDesk([
		check(2, { deferredAt: 150 }),
		check(3, { takenBy: "check-3" }),
		check(4, { deferredAt: 50 }),
	]);
	desk.endings.set(5, "failed");
	expect(await checksOver(desk).status([1, 2, 3, 4, 5], 100)).toEqual([
		{ id: 1, standing: "passed" },
		{ id: 2, standing: "failed" },
		{ id: 3, standing: "running" },
		{ id: 4, standing: "running" },
		{ id: 5, standing: "failed" },
	]);
});

const RUN: RunState = {
	id: "run-1",
	started: 0,
	status: "running",
	commit: "shipped",
	notes: [],
	targets: [
		{
			name: "app-staging",
			command: "bin/app ship",
			dependencies: [],
			steps: [step("deploy", "done")],
		},
		{
			name: "app-prod",
			command: "bin/app ship",
			dependencies: ["app-staging"],
			steps: [step("staging-checks", "running"), step("deploy", "pending")],
		},
	],
};

function step(id: string, status: "done" | "running" | "pending") {
	return { id, does: id, dependencies: [], status, output: [], prompts: [] };
}

function check(id: number, more: Partial<OpenCheck> = {}): OpenCheck {
	return {
		id,
		subject: `check ${id}`,
		takenBy: null,
		change: "merged",
		deferredAt: null,
		...more,
	};
}

/** A desk over `open`, whose checks leave it as `ended` says. */
class FakeDesk {
	readonly taken: { task: number; run: string; step: string }[] = [];
	readonly started: number[] = [];
	readonly endings = new Map<number, "passed" | "failed">();

	constructor(
		public checks: OpenCheck[],
		private readonly carried = new Set(["merged"]),
	) {}

	async open(): Promise<OpenCheck[]> {
		return this.checks;
	}
	async carries(_commit: string, change: string): Promise<boolean> {
		return this.carried.has(change);
	}
	async take(task: number, ship: { run: string; step: string }) {
		this.taken.push({ task, ...ship });
	}
	async start(task: number, _run: string): Promise<void> {
		this.started.push(task);
	}
	async ended(task: number) {
		return this.endings.get(task) ?? null;
	}
	async find(task: number) {
		return this.checks.find((each) => each.id === task) ?? null;
	}
}

function checksOver(desk: FakeDesk, runs: RunState[] = [RUN], now = 100) {
	return new ShipChecks(
		{
			get: async (id) => runs.find((each) => each.id === id) ?? null,
			list: async () => runs,
		},
		desk,
		() => now,
		new NoopLogger(),
	);
}
