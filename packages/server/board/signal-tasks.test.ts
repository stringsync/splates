import { describe, expect, it } from "bun:test";
import { canStart, queueOrder } from "../queue/order";
import type { SignalRaise } from "../signals";
import { Testing } from "../testing";
import { closesOnFrom, groupNeedsSignal, SignalTasks } from "./signal-tasks";
import { TaskEdits } from "./task-edits";

describe("SignalTasks", () => {
	it("keeps an open task open and subscribes to its signal once", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("wait for approval", null, {
			closesOn: closesOnFrom("wise.approved", "", NOW),
		});
		const { tasks, subscribed } = tasksOn(deps, {});

		await tasks.sweep();
		await tasks.sweep();

		expect(await tasks.on("wise.approved")).toBe(1);
		expect(subscribed).toEqual(["wise.approved"]);
		expect((await deps.tasks.all()).map((each) => each.id)).toEqual([1]);
	});

	it("never starts it, queued or not", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("wait", null, {
			closesOn: closesOnFrom("wise.approved", "", NOW),
		});
		const states = await deps.tasks.stored();
		const queued = states.map((each) => ({
			...each,
			stage: "queued" as const,
		}));

		expect(queueOrder(queued)).toEqual([]);
		expect(canStart(queued[0] as (typeof queued)[number], queued)).toBe(false);
	});

	it("ends as merged on a firing after it was attached, clearing what it blocks", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("wait for approval", null, {
			closesOn: closesOnFrom("wise.approved", "", NOW),
		});
		await new TaskEdits(deps).add("ship it", null, { blockedBy: [1] });
		const before = raise("2026-11-21T11:00:00.000Z", "old");
		const after = raise("2026-11-21T13:00:00.000Z", { by: "sam" });
		const { tasks } = tasksOn(deps, { "wise.approved": [before] });

		await tasks.sweep();
		expect((await deps.tasks.find(2)).blockedBy).toEqual([1]);

		const fired = tasksOn(deps, { "wise.approved": [before, after] });
		await fired.tasks.sweep();

		expect((await deps.tasks.all()).map((each) => each.id)).toEqual([2]);
		expect((await deps.tasks.find(2)).state).toMatchObject({
			blockedBy: [],
			blockersLanded: [
				{
					id: 1,
					fired: {
						signal: "wise.approved",
						at: after.at,
						payload: { by: "sam" },
					},
				},
			],
		});
	});

	it("takes a firing from before it was attached with --since", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("wait", null, {
			closesOn: closesOnFrom("wise.approved", "2h", NOW),
		});
		const { tasks } = tasksOn(deps, {
			"wise.approved": [raise("2026-11-21T11:00:00.000Z")],
		});

		await tasks.sweep();

		expect(await deps.tasks.all()).toEqual([]);
	});

	it("can be attached to a task already on the board, and cleared", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("wait", null);

		await new TaskEdits(deps).update(1, {
			closesOn: closesOnFrom("wise.approved", "", NOW),
		});
		expect((await deps.tasks.find(1)).state.closesOn?.signal).toBe(
			"wise.approved",
		);

		await new TaskEdits(deps).update(1, { closesOn: null });
		expect((await deps.tasks.find(1)).state.closesOn).toBeUndefined();
	});

	it("removes sibling gate tasks in the same group unmerged (with dependent cascade) and unsubscribes their signals", async () => {
		await using deps = await Testing.open();
		const edits = new TaskEdits(deps);
		// #1 and #2 are mutually exclusive branches in group "trial-1".
		await edits.add("trial passed", null, {
			closesOn: closesOnFrom("trial.passed", "", NOW, "trial-1"),
		});
		await edits.add("trial failed", null, {
			closesOn: closesOnFrom("trial.failed", "", NOW, "trial-1"),
		});
		// #3 depends on #1 (winning branch); #4 depends on #2 (losing branch); #5 depends on #4.
		await edits.add("promote", null, { blockedBy: [1] });
		await edits.add("rollback", null, { blockedBy: [2] });
		await edits.add("post-mortem", null, { blockedBy: [4] });
		// #6 is an unrelated gate in another group; #7 has no group.
		await edits.add("other group", null, {
			closesOn: closesOnFrom("other.ready", "", NOW, "trial-2"),
		});
		await edits.add("ungrouped", null, {
			closesOn: closesOnFrom("solo.ready", "", NOW),
		});

		const fired = raise("2026-11-21T13:00:00.000Z", { ok: true });
		const { tasks, unsubscribed } = tasksOn(deps, {
			"trial.passed": [fired],
		});
		await tasks.sweep();

		// #1 closed as merged (unblocking #3); #2, #4, #5 dropped; #6 and #7 untouched.
		expect((await deps.tasks.all()).map((each) => each.id)).toEqual([3, 6, 7]);
		expect((await deps.tasks.find(3)).state).toMatchObject({
			blockedBy: [],
			blockersLanded: [
				{
					id: 1,
					fired: {
						signal: "trial.passed",
						at: fired.at,
						payload: { ok: true },
					},
				},
			],
		});
		expect(unsubscribed.toSorted()).toEqual(["trial.failed", "trial.passed"]);
	});

	it("does not unsubscribe a dropped sibling's signal when another open gate still watches it", async () => {
		await using deps = await Testing.open();
		const edits = new TaskEdits(deps);
		await edits.add("passed", null, {
			closesOn: closesOnFrom("trial.passed", "", NOW, "trial-1"),
		});
		await edits.add("failed", null, {
			closesOn: closesOnFrom("trial.failed", "", NOW, "trial-1"),
		});
		await edits.add("still watching failed", null, {
			closesOn: closesOnFrom("trial.failed", "", NOW),
		});

		const { tasks, unsubscribed } = tasksOn(deps, {
			"trial.passed": [raise("2026-11-21T13:00:00.000Z")],
		});
		await tasks.sweep();

		expect((await deps.tasks.all()).map((each) => each.id)).toEqual([3]);
		expect(unsubscribed).toEqual(["trial.passed"]);
	});

	it("refuses --group without --closes-on", () => {
		expect(() => groupNeedsSignal("", "trial-1")).toThrow();
		expect(() => groupNeedsSignal("none", "trial-1")).toThrow();
		expect(() => groupNeedsSignal("trial.passed", "trial-1")).not.toThrow();
		expect(() => groupNeedsSignal("", "")).not.toThrow();
	});

	it("stalls gate tasks on probe failure without deleting dependents, and recovers on unstall or --closes-on update", async () => {
		await using deps = await Testing.open();
		const edits = new TaskEdits(deps);
		await edits.add("wait for deploy", null, {
			closesOn: closesOnFrom("aws.stack-ready", "", NOW),
		});
		await edits.add("verify deploy", null, { blockedBy: [1] });
		const { tasks, subscribed } = tasksOn(deps, {});

		await tasks.stall("aws.stack-ready", "probe exited 2");

		// Gate task and dependent stay on the board, but gate is excluded from active subscribers.
		expect((await deps.tasks.all()).map((each) => each.id)).toEqual([1, 2]);
		expect((await deps.tasks.find(1)).state.closesOn?.stalled).toEqual({
			at: new Date(NOW).toISOString(),
			reason: "probe exited 2",
		});
		expect(await tasks.on("aws.stack-ready")).toBe(0);
		expect(await tasks.list()).toEqual([
			{
				id: 1,
				subject: "wait for deploy",
				signal: "aws.stack-ready",
				stalled: {
					at: new Date(NOW).toISOString(),
					reason: "probe exited 2",
				},
			},
		]);

		// Sweep does not re-subscribe to a stalled gate's signal.
		await tasks.sweep();
		expect(subscribed).toEqual([]);

		// Restarting a probe calls unstall(), restoring the active subscription.
		await tasks.unstall("aws.stack-ready");
		expect((await deps.tasks.find(1)).state.closesOn?.stalled).toBeUndefined();
		expect(await tasks.on("aws.stack-ready")).toBe(1);

		// Stall again and recover by updating --closes-on.
		await tasks.stall("aws.stack-ready", "probe timed out");
		expect(await tasks.on("aws.stack-ready")).toBe(0);
		await edits.update(1, {
			closesOn: closesOnFrom("aws.stack-ready", "", NOW + 60_000),
		});
		expect((await deps.tasks.find(1)).state.closesOn?.stalled).toBeUndefined();
		expect(await tasks.on("aws.stack-ready")).toBe(1);
	});
});

const NOW = Date.parse("2026-11-21T12:00:00Z");
const raise = (at: string, payload: unknown = null): SignalRaise => ({
	at,
	by: "test",
	payload,
});

function tasksOn(deps: Testing, raises: Record<string, SignalRaise[]>) {
	const subscribed: string[] = [];
	const unsubscribed: string[] = [];
	const tasks = new SignalTasks({
		tasks: deps.tasks,
		raises: async () => raises,
		subscribed: async (name) => {
			subscribed.push(name);
		},
		unsubscribed: async (name) => {
			unsubscribed.push(name);
		},
		now: () => NOW,
		log: { error: (message) => expect(message).toBe("") },
	});
	return { tasks, subscribed, unsubscribed };
}
