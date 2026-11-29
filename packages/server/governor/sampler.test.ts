import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { MemoryStorage } from "../storage/testing";
import {
	BottleneckRoutes,
	BottleneckSampler,
	type BottleneckWindow,
	type GovernorTag,
	type MergeFact,
	type ProjectSight,
	RouteTimer,
} from "./index";
import { liveTask, said, talk } from "./testing";

describe("BottleneckSampler", () => {
	it("attributes every live task across projects, every second, and serves what it saw", async () => {
		const tag = { current: { mode: "observe", flags: [] } as GovernorTag };
		const { routes, advance, timings } = setup(tag);
		for (let second = 0; second < 10; second += 1) {
			timings.timed(40);
			await advance(1000);
		}
		const now = (await (
			await routes.current(
				new Request("http://localhost/api/governor/bottlenecks/now"),
			)
		).json()) as {
			tasks: { project: string; task: string; attribution: string }[];
			holds: { hold: string }[];
			tag: GovernorTag;
			window: BottleneckWindow;
		};
		expect(now.tasks).toEqual([
			{ project: "mono", task: "alpha", attribution: "human", busyCard: false },
			{ project: "mono", task: "beta", attribution: "merge", busyCard: false },
			{
				project: "vexml",
				task: "gamma",
				attribution: "inference",
				busyCard: false,
			},
		] as never);
		expect(now.holds.map((each) => each.hold)).toEqual(["cpu"]);
		expect(now.tag.mode).toBe("observe");
		// Three live tasks for ten seconds, each second in one category.
		expect(now.window.taskSeconds).toBe(30);
		expect(
			now.window.attributed.human +
				now.window.attributed.merge +
				now.window.attributed.inference,
		).toBe(30);
		expect(now.window.projects.vexml?.inference).toBe(10);
		expect(now.window.queue.wanted.peak).toBe(5);
		expect(now.window.queue.admitted.peak).toBe(3);
		expect(now.window.queue.resourceSeconds).toBe(10);
		expect(now.window.api).toEqual({ count: 10, p95Ms: 40 });
	});

	it("keeps a window as the mode changes and scores legacy against active", async () => {
		const tag = { current: { mode: "observe", flags: [] } as GovernorTag };
		const { routes, advance, windows } = setup(tag);
		for (let second = 0; second < 5; second += 1) {
			await advance(1000);
		}
		tag.current = { mode: "active", flags: ["admission"] };
		for (let second = 0; second < 5; second += 1) {
			await advance(1000);
		}
		const kept = await windows.replay();
		expect(kept.map((each) => [each.mode, each.arm, each.samples])).toEqual([
			["observe", "legacy", 5],
		]);

		const listed = (await (
			await routes.windows(
				new Request("http://localhost/api/governor/bottlenecks"),
			)
		).json()) as {
			windows: BottleneckWindow[];
			categories: { id: string }[];
		};
		expect(listed.windows.map((each) => each.arm)).toEqual([
			"legacy",
			"governor",
		]);
		expect(listed.categories).toHaveLength(9);

		const card = (await (
			await routes.scorecard(
				new Request("http://localhost/api/governor/scorecard"),
			)
		).json()) as {
			legacy: { merges: number; windows: number };
			governor: { windows: number };
			tag: GovernorTag;
			watchdogs: { name: string; state: string }[];
		};
		expect(card.legacy.merges).toBe(1);
		expect(card.legacy.windows).toBe(1);
		expect(card.governor.windows).toBe(1);
		expect(card.tag.mode).toBe("active");
		expect(card.watchdogs.find((each) => each.name === "loop-lag")?.state).toBe(
			"waiting",
		);
	});

	it("measures loop lag from how late each sample fires, and caps a long gap", async () => {
		const tag = { current: { mode: "observe", flags: [] } as GovernorTag };
		const { sampler, advance } = setup(tag);
		await advance(1000);
		await advance(1300);
		expect(sampler.now().lagMs).toBe(300);
		await advance(60_000);
		// A minute's gap counts as five seconds, not sixty.
		expect(sampler.open()?.seconds).toBe(1 + 1.3 + 5);
	});

	it("keeps the window under way when it stops", async () => {
		const tag = { current: { mode: "observe", flags: [] } as GovernorTag };
		const { sampler, advance, windows } = setup(tag);
		await advance(1000);
		await sampler.disposeAsync();
		expect(await windows.replay()).toHaveLength(1);
	});

	it("follows a task's owning conversation via takenBy and skips stopped or orphaned worktrees with nothing pending", async () => {
		let now = T0;
		const storage = new MemoryStorage();
		const windows = storage.log<BottleneckWindow>("governor/bottlenecks.jsonl");
		const sampler = BottleneckSampler.start({
			projects: async () => [
				{
					slug: "mono",
					tasks: [
						liveTask({ task: "main-task", takenBy: "c-owner" }),
						liveTask({ task: "stopped-task" }),
						liveTask({ task: "orphaned-task", lease: "stale" }),
					],
					todos: [],
					conversations: [
						talk({
							id: "c-owner",
							task: null,
							lastTask: "side-task",
							status: "running",
						}),
						talk({
							id: "c-stopped",
							task: "stopped-task",
							status: "stopped",
							messages: [said("Done.")],
						}),
					],
					demand: null,
				},
			],
			machine: async () => ({ cpu: 0.4, memory: 0.4 }),
			tag: () => ({ mode: "observe", flags: [] }),
			timings: new RouteTimer(),
			windows,
			log: new MemoryLogger(),
			timer: {
				setInterval: () => ({ dispose() {} }),
				setTimeout: () => ({ dispose() {} }),
			},
			now: () => now,
		});
		now += 1000;
		await sampler.sample();
		expect(sampler.now().tasks).toEqual([
			{
				project: "mono",
				task: "main-task",
				attribution: "inference",
				busyCard: false,
			},
		]);
		expect(sampler.open()?.attributed.unattributed).toBe(0);
		expect(sampler.open()?.taskSeconds).toBe(1);
	});
});

const T0 = Date.parse("2026-11-28T10:00:00.000Z");
const PLAN = "## 📝 Plan: retry scans\n\n**Goal:** Retry failed scans.\n";

/** Two projects: one task waiting on a plan, one thinking, one merging, and a start held for a busy machine. */
function projects(): ProjectSight[] {
	return [
		{
			slug: "mono",
			tasks: [
				liveTask({ task: "alpha" }),
				liveTask({
					task: "beta",
					gate: "queued",
					mergePlace: 1,
					mergeSince: "2026-11-28T09:59:00.000Z",
				}),
				liveTask({ task: "gone", status: "merged" }),
			],
			todos: [],
			conversations: [
				talk({
					id: "c1",
					task: "alpha",
					status: "idle",
					messages: [said(PLAN)],
				}),
				talk({
					id: "c3",
					task: null,
					status: "idle",
					queue: {
						position: 1,
						of: 1,
						since: "2026-11-28T09:30:00.000Z",
						reason: "machine busy",
						capacity: {
							cpu: 0.95,
							memory: 0.4,
							load: 12,
							cores: 8,
							recoverySeconds: 0,
						},
					},
				}),
			],
			demand: { ready: 2, reserved: 0, starting: 0, busy: true, paused: false },
		},
		{
			slug: "vexml",
			tasks: [liveTask({ task: "gamma" })],
			todos: [],
			conversations: [talk({ id: "c2", task: "gamma", status: "running" })],
			demand: null,
		},
	];
}

function setup(tag: { current: GovernorTag }) {
	let now = T0;
	const storage = new MemoryStorage();
	const windows = storage.log<BottleneckWindow>("governor/bottlenecks.jsonl");
	const timings = new RouteTimer();
	const sampler = BottleneckSampler.start({
		projects: async () => projects(),
		machine: async () => ({ cpu: 0.6, memory: 0.5 }),
		tag: () => tag.current,
		timings,
		windows,
		log: new MemoryLogger(),
		// Sampled by hand below, never on a timer.
		timer: {
			setInterval: () => ({ dispose() {} }),
			setTimeout: () => ({ dispose() {} }),
		},
		now: () => now,
	});
	const merges: MergeFact[] = [
		{
			at: T0 + 5000,
			project: "mono",
			task: "delta",
			landed: true,
			checkMs: 60_000,
			claimToMergeMs: 1_200_000,
		},
	];
	const routes = new BottleneckRoutes({
		sampler,
		windows,
		merges: async () => merges,
		now: () => now,
	});
	return {
		sampler,
		windows,
		timings,
		routes,
		advance: async (ms: number) => {
			now += ms;
			await sampler.sample();
		},
	};
}
