import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { TaskListing } from "../board";
import { queueAdd, queueOrder } from "../queue";
import { LIVE_PID, Testing } from "../testing";
import { add } from "./add";
import { defer } from "./defer";

describe("defer", () => {
	let deps: Testing;

	beforeEach(async () => {
		deps = await Testing.open();
	});

	afterEach(() => deps.disposeAsync());

	it("refuses missing why or missing destination/blocker and keeps the worktree intact", async () => {
		await add(deps, "alpha");

		await expect(defer(deps, "alpha", {})).toBail("usage", {
			message: "--why",
		});
		await expect(defer(deps, "alpha", { why: "Needs review." })).toBail(
			"usage",
			{ message: "--queue" },
		);
		await expect(
			defer(deps, "alpha", { why: "Needs #99.", blockedBy: [99] }),
		).toBail("not_found");

		expect((await deps.service.find("alpha")).status).not.toBe("removed");
	});

	it("refuses a tree held by another agent unless forced", async () => {
		await add(deps, "alpha");
		const worktree = await (await deps.service.find("alpha")).save({
			lease: {
				pid: LIVE_PID,
				hostname: deps.ps.hostname,
				heartbeatAt: new Date().toISOString(),
			},
		});

		await expect(
			defer(deps, "alpha", { why: "Paused.", destination: "board" }),
		).toBail("lease_held", { message: "--force" });

		await defer(deps, "alpha", {
			why: "Paused.",
			destination: "board",
			force: true,
		});
		expect(await deps.fs.exists(worktree.path)).toBe(false);
	});

	it("defaults to queue when blockedBy is provided, links blockers, discards worktree/branch, and formats task show", async () => {
		const blocker = await deps.tasks.add("Build the upload client", null);
		const started = await deps.tasks.add("Retry on 413", null);
		await add(deps, "alpha", { tasks: [started.id] });
		const worktree = (await deps.service.find("alpha")).path;
		await deps.commit(worktree, "wip.txt", "wip\n", "work in progress");

		const result = await defer(deps, "alpha", {
			conversation: "c1",
			why: "The fix needs the new upload client.",
			blockedBy: [blocker.id],
			detail: "Stopped: the client is half built.",
		});

		expect(result).toMatchObject({
			destination: "queue",
			fallback: false,
			released: [{ id: started.id, subject: "Retry on 413" }],
		});
		expect(await deps.fs.exists(worktree)).toBe(false);
		expect(await deps.gitCli(deps.root, "branch", "--list", "task/alpha")).toBe(
			"",
		);

		const state = (await deps.tasks.find(started.id)).state;
		expect(state).toMatchObject({
			stage: "queued",
			takenBy: null,
			blockedBy: [blocker.id],
			text: "Stopped: the client is half built.",
			deferred: {
				why: "The fix needs the new upload client.",
				task: "alpha",
				conversation: "c1",
				destination: "queue",
				tasks: [{ id: blocker.id, subject: "Build the upload client" }],
			},
		});
		expect(deps.out()).toContain(`waits on: task ${blocker.id} merging`);

		deps.log.clear();
		await new TaskListing(deps).show(started.id);
		expect(deps.out()).toContain(
			"deferred:  from alpha, 0m ago (blocked): The fix needs the new upload client.",
		);
		expect(deps.out()).toContain(
			`[ ] #${blocker.id} Build the upload client (available)`,
		);
	});

	it("moves a task deferred to --queue without blockers to the back of the queue when other tasks are queued", async () => {
		const first = await deps.tasks.add("First task", null);
		const second = await deps.tasks.add("Second task", null);
		const third = await deps.tasks.add("Third task", null);
		await queueAdd(deps, [first.id, second.id, third.id]);
		await add(deps, "first-task", { tasks: [first.id] });

		const result = await defer(deps, "first-task", {
			why: "Let other work go first.",
			destination: "queue",
		});

		expect(result).toMatchObject({
			destination: "queue",
			fallback: false,
			released: [{ id: first.id, subject: "First task" }],
		});
		expect(deps.out()).toContain("moved to the back of the queue");
		const all = (await deps.tasks.all()).map((each) => each.state);
		expect(queueOrder(all).map((each) => each.id)).toEqual([
			second.id,
			third.id,
			first.id,
		]);
		expect((await deps.tasks.find(first.id)).state.deferred).toMatchObject({
			why: "Let other work go first.",
			destination: "queue",
		});
	});

	it("falls back to the board when --queue has no blockers and nothing else is queued", async () => {
		const only = await deps.tasks.add("Only task", null);
		await queueAdd(deps, [only.id]);
		await add(deps, "only-task", { tasks: [only.id] });

		const result = await defer(deps, "only-task", {
			why: "Try again later.",
			destination: "queue",
		});

		expect(result).toMatchObject({
			destination: "board",
			fallback: true,
			released: [{ id: only.id, subject: "Only task" }],
		});
		const state = (await deps.tasks.find(only.id)).state;
		expect(state).toMatchObject({
			stage: "available",
			takenBy: null,
			deferred: {
				why: "Try again later.",
				destination: "board",
				fallback: true,
			},
		});
		expect(deps.out()).toContain(
			"returned to the board (queue was empty, so it was not re-queued)",
		);

		deps.log.clear();
		await new TaskListing(deps).show(only.id);
		expect(deps.out()).toContain("(returned to board, queue was empty)");
	});

	it("returns a task unqueued to the board with --board even when other tasks are queued", async () => {
		const first = await deps.tasks.add("First task", null);
		const second = await deps.tasks.add("Second task", null);
		await queueAdd(deps, [first.id, second.id]);
		await add(deps, "first-task", { tasks: [first.id] });

		const result = await defer(deps, "first-task", {
			why: "Needs rethinking before queueing.",
			destination: "board",
		});

		expect(result).toMatchObject({
			destination: "board",
			fallback: false,
			released: [{ id: first.id, subject: "First task" }],
		});
		const state = (await deps.tasks.find(first.id)).state;
		expect(state).toMatchObject({
			stage: "available",
			takenBy: null,
			deferred: {
				why: "Needs rethinking before queueing.",
				destination: "board",
			},
		});
		expect(state.deferred?.fallback).toBeUndefined();
		expect(deps.out()).toContain("returned to the board (unqueued)");
	});

	it("creates a board task from SPLATES.md when deferring work started without a board task", async () => {
		const blocker = await deps.tasks.add("Build the client", null);
		await add(deps, "alpha");
		const worktree = (await deps.service.find("alpha")).path;
		await deps.fs.write(
			`${worktree}/SPLATES.md`,
			"# alpha\n\n## Goal\n\nStop uploads retrying a 413\n",
		);

		const { released, destination, fallback } = await defer(deps, "alpha", {
			why: "It needs the client.",
			blockedBy: [blocker.id],
		});

		const [, held] = await deps.tasks.all();
		expect(destination).toBe("queue");
		expect(fallback).toBe(false);
		expect(released).toEqual([
			{ id: held?.id ?? 0, subject: "Stop uploads retrying a 413" },
		]);
		expect(held?.state).toMatchObject({
			subject: "Stop uploads retrying a 413",
			slug: "alpha",
			from: "alpha",
			stage: "queued",
			takenBy: null,
			deferred: {
				why: "It needs the client.",
				destination: "queue",
				tasks: [{ id: blocker.id, subject: "Build the client" }],
			},
		});
		expect(held?.text).toContain("## Goal");
		expect(deps.out()).toContain("holds the deferred work");
	});

	it("respects same-lane blocker ordering when moving a deferred task to the back of the queue", async () => {
		const lane = await deps.tasks.addLane("Feature");
		const first = await deps.tasks.add("Step 1", null, { lane: lane.id });
		const dependent = await deps.tasks.add("Step 2", null, {
			lane: lane.id,
			blockedBy: [first.id],
		});
		const other = await deps.tasks.add("Unrelated", null);
		await queueAdd(deps, [first.id, dependent.id, other.id]);
		await add(deps, "step-1", { tasks: [first.id] });

		const result = await defer(deps, "step-1", {
			why: "Yield slot.",
			destination: "queue",
		});

		expect(result.destination).toBe("queue");
		expect(result.fallback).toBe(false);
		const firstAfter = await deps.tasks.find(first.id);
		const depAfter = await deps.tasks.find(dependent.id);
		expect(firstAfter.position).toBeLessThan(depAfter.position);
	});
});
