import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { color } from "core/log";
import { merge } from "../merge";
import { add } from "../tasks";
import { Testing } from "../testing";
import { LaneCommands } from "./lane-commands";
import { lanes } from "./lanes";
import { TaskEdits } from "./task-edits";
import { TaskListing } from "./task-listing";
import { seed, sound2score } from "./testing";

// The lane-walking test drives real git through two adds and two merges, which
// a busy machine starves past bun's 5s default. A per-test cap below the gate's
// 30s would undercut it.
setDefaultTimeout(30_000);

/** Each lane's task ids, top first, as stored. */
async function shape(deps: Testing): Promise<number[][]> {
	const states = (await deps.tasks.all()).map((task) => task.state);
	return lanes(states, await deps.tasks.lanes())
		.filter((found) => found.id !== 0)
		.map((found) => found.todos.map((task) => task.id));
}

/** Lands `task` with a commit, from its worktree. */
async function land(deps: Testing, task: string): Promise<void> {
	const worktree = (await deps.service.find(task)).path;
	await deps.commit(worktree, `${task}.txt`, `${task}\n`, task);
	await deps.finish(worktree);
	await merge(deps, worktree);
	deps.ps.cd(deps.root);
}

describe("task links and lanes", () => {
	it("adds a task after others, and lists only the ready ones", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("store licenses", null);
		await new TaskEdits(deps).add("check them", null, { blockedBy: [1] });
		await new TaskEdits(deps).add("unrelated", null);

		deps.log.clear();
		await new TaskListing(deps).list({ json: true, ready: true });

		expect(
			JSON.parse(deps.out()).map((task: { id: number }) => task.id),
		).toEqual([1, 3]);
		expect((await deps.tasks.find(2)).blockedBy).toEqual([1]);
		await expect(
			new TaskEdits(deps).add("after nothing", null, { blockedBy: [9] }),
		).toBail("not_found");
	});

	it("links and unlinks in one command each, refusing a loop by name", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("a", null);
		await new TaskEdits(deps).add("b", null, { blockedBy: [1] });
		await new TaskEdits(deps).add("c", null, { blockedBy: [2] });

		await expect(new TaskEdits(deps).update(1, { blockedBy: [3] })).toBail(
			"cycle",
			{
				message: "#1 → #2 → #3 → #1",
			},
		);
		await expect(new TaskEdits(deps).update(1, { blockedBy: [1] })).toBail(
			"cycle",
		);
		await new TaskEdits(deps).update(3, { blockedBy: [1] });
		expect((await deps.tasks.find(3)).blockedBy).toEqual([1, 2]);
		await new TaskEdits(deps).update(3, { removeBlockedBy: [2] });
		expect((await deps.tasks.find(3)).blockedBy).toEqual([1]);
		await expect(
			new TaskEdits(deps).update(3, { removeBlockedBy: [2] }),
		).toBail("not_found");
	});

	it("leaves no link to a task once it goes, by merge", async () => {
		await using deps = await Testing.open();
		await seed(deps.tasks, sound2score());

		await add(deps, "store", { tasks: [187] });
		await land(deps, "store");
		await add(deps, "gate", { tasks: [191] });
		await land(deps, "gate");
		await add(deps, "check", { tasks: [177] });
		await land(deps, "check");

		const all = (await deps.tasks.all()).map((task) => task.state);
		const ids = new Set(all.map((task) => task.id));
		expect(
			all.flatMap((task) => task.blockedBy).every((id) => ids.has(id)),
		).toBe(true);
		expect((await deps.tasks.find(196)).blockedBy).toEqual([]);
		expect((await deps.tasks.find(186)).blockedBy).toEqual([]);
	});

	it("takes a task before what blocks it lands, warning", async () => {
		await using deps = await Testing.open();
		await seed(deps.tasks, sound2score());

		await add(deps, "early", { tasks: [191] });
		expect((await deps.tasks.find(191)).takenBy).toBe("early");
		expect(deps.out()).toContain(
			"task 191 is blocked by task 187 (lane 1, open), which has yet to merge",
		);
		expect(deps.out()).toContain("splates task wait 187");
		await add(deps, "check", { tasks: [177] });
		expect(deps.out()).toContain(
			"task 177 is blocked by task 191 (lane 1, taken by early)",
		);
	});

	it("shows what blocks a task, what it blocks, and what it mentions", async () => {
		await using deps = await Testing.open();
		await seed(deps.tasks, sound2score());
		await add(deps, "store", { tasks: [187] });
		await land(deps, "store");
		deps.log.clear();

		await new TaskListing(deps).show(177);

		const out = color.strip(deps.out());
		expect(out).toContain("lane:      1 Licensing, step 2 of 5");
		expect(out).toContain(
			"blocked by: #191 Check the license on every transcription (lane 1)",
		);
		expect(out).toContain(
			"blocking:  #186 Show the license tier on the account page (lane 2)",
		);
		expect(out).toContain("mentions:  #187, gone: merged or removed");
	});

	it("reshapes lanes: move, reorder and drop, never out of order", async () => {
		await using deps = await Testing.open();
		await seed(deps.tasks, sound2score());

		await new TaskEdits(deps).update(209, { lane: 3 });
		expect((await shape(deps))[2]).toEqual([207, 211, 201, 206, 198, 209]);
		await deps.tasks.arrange(209, 3, { before: 207 });
		expect((await shape(deps))[2]).toEqual([209, 207, 211, 201, 206, 198]);
		await expect(deps.tasks.arrange(196, 1, { before: 177 })).toBail("usage", {
			message: "task 196 comes after task 177 in lane 1",
		});
		await expect(
			new TaskEdits(deps).update(177, {
				position: (await deps.tasks.find(196)).position,
			}),
		).toBail("usage");

		await new TaskEdits(deps).update(209, { lane: 2 });
		await new TaskEdits(deps).update(207, { lane: 2 });
		await new TaskEdits(deps).update(211, { lane: 2 });
		await new TaskEdits(deps).update(201, { lane: 2 });
		await new TaskEdits(deps).update(206, { lane: 2 });
		await new TaskEdits(deps).update(198, { lane: 2 });
		await deps.tasks.dropLane(3);
		expect(await shape(deps)).toEqual([
			[187, 191, 177, 196, 197, 184],
			[200, 186, 208, 189, 209, 207, 211, 201, 206, 198],
		]);
		await new TaskEdits(deps).update(209, { lane: "new" });
		// Lane 3 is never handed out again.
		expect((await deps.tasks.find(209)).lane).toBe(4);
		await deps.tasks.dropLane(4);
		expect(await shape(deps)).toEqual([
			[187, 191, 177, 196, 197, 184],
			[200, 186, 208, 189, 207, 211, 201, 206, 198],
		]);
		await new TaskEdits(deps).update(197, { lane: "new" });
		expect((await deps.tasks.find(197)).lane).toBe(5);
	});

	it("names a lane started for a task, refusing a name another lane has", async () => {
		await using deps = await Testing.open();
		await seed(deps.tasks, sound2score());

		await expect(deps.tasks.arrange(209, "new", { name: "licensing" })).toBail(
			"exists",
		);
		await deps.tasks.arrange(209, "new", { name: "Retries" });

		const lane = (await deps.tasks.find(209)).lane;
		expect(
			(await deps.tasks.lanes()).find((each) => each.id === lane)?.name,
		).toBe("Retries");
	});

	it("moves a follower down when a link puts it above what it waits on", async () => {
		await using deps = await Testing.open();
		await seed(deps.tasks, sound2score());

		await new TaskEdits(deps).update(197, { blockedBy: [184] });

		expect((await shape(deps))[0]).toEqual([187, 191, 177, 196, 184, 197]);
	});

	it("lists lanes and shows one step by step, saying what blocks it", async () => {
		await using deps = await Testing.open();
		await seed(deps.tasks, sound2score());
		await add(deps, "decoder", { tasks: [200] });
		deps.ps.cd(deps.root);
		deps.log.clear();

		await new LaneCommands(deps).list();
		await new LaneCommands(deps).show(2);

		const out = color.strip(deps.out());
		expect(out).toMatch(
			/2\s+Audio, uploads and pricing\s+200,209,186,208,189\s+decoder\s+209\n/,
		);
		expect(out).toContain(
			"3. #186 Show the license tier on the account page  (blocked by #177 in Licensing)",
		);
		expect(out).toContain(
			"next: `splates queue add 209 186 208 189` queues them",
		);
		await expect(new LaneCommands(deps).show(9)).toBail("not_found");
	});

	it("goes on down the lane after a merge, waiting on another lane when it must", async () => {
		await using deps = await Testing.open();
		await seed(deps.tasks, sound2score());
		await add(deps, "decoder", { tasks: [200] });
		deps.log.clear();

		await land(deps, "decoder");
		expect(color.strip(deps.out())).toContain(
			"next in lane 2 Audio, uploads and pricing task 209: Retry failed uploads",
		);

		await add(deps, "retries", { tasks: [209] });
		deps.log.clear();
		await land(deps, "retries");
		const out = color.strip(deps.out());
		expect(out).toContain(
			"next in lane 2 Audio, uploads and pricing task 186: Show the license tier on the account page",
		);
		expect(out).toContain(
			"blocked by #177 in Licensing, not taken yet: splates task wait 177",
		);
	});

	it("says a lane is done once its last task lands, and the lane goes", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("only step", null, { lane: "new" });
		await new TaskEdits(deps).add("elsewhere", null);
		await add(deps, "only", { tasks: [1] });
		deps.log.clear();

		await land(deps, "only");

		const out = color.strip(deps.out());
		expect(out).toContain("lane 1 only step is done");
		expect(out).toContain("next task 2: elsewhere");
		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
		]);
		expect(await deps.tasks.laneNames()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
			{ id: 1, name: "only step", board: 1 },
		]);
	});

	it("keeps the name of every lane there has been, as it was last called", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await new LaneCommands(deps).add("Billing");
		await new LaneCommands(deps).update(1, { name: "Licenses" });

		await deps.tasks.dropLane(1);

		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
			{ id: 2, name: "Billing", board: 1 },
		]);
		expect(await deps.tasks.laneNames()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
			{ id: 2, name: "Billing", board: 1 },
			{ id: 1, name: "Licenses", board: 1 },
		]);
	});

	it("keeps a lane whose last task is removed by hand, empty", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await new TaskEdits(deps).add("only step", null, { lane: 1 });

		await new TaskEdits(deps).remove(1);

		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
			{ id: 1, name: "Licensing", board: 1 },
		]);
	});

	it("ends a lane whose last task an agent took is removed, done or moot", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await new TaskEdits(deps).add("first step", null, { lane: 1 });
		await new TaskEdits(deps).add("last step", null, { lane: 1 });
		await add(deps, "first", { tasks: [1] });
		await add(deps, "last", { tasks: [2] });

		await new TaskEdits(deps).remove(1);
		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
			{ id: 1, name: "Licensing", board: 1 },
		]);
		deps.log.clear();
		await new TaskEdits(deps).remove(2);

		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
		]);
		expect(color.strip(deps.out())).toContain(
			"lane 1 Licensing is done: nothing is left in it, so it is gone",
		);
	});

	it("adds, renames and removes lanes, keeping an empty one, refusing a name in use", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("first", null);

		await new LaneCommands(deps).add("  Licensing ");
		await new LaneCommands(deps).add("Editor");
		await expect(new LaneCommands(deps).add("licensing")).toBail("exists");
		await expect(new LaneCommands(deps).add(" ")).toBail("usage");
		await new TaskEdits(deps).update(1, { lane: 2 });
		await new LaneCommands(deps).update(2, { name: "Score editor" });
		await expect(new LaneCommands(deps).update(9, { name: "x" })).toBail(
			"not_found",
		);

		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
			{ id: 1, name: "Licensing", board: 1 },
			{ id: 2, name: "Score editor", board: 1 },
		]);
		await new LaneCommands(deps).remove(2);
		expect(await deps.tasks.all()).toEqual([]);
		expect(color.strip(deps.out())).toContain("its 1 task, kept to restore");
		await new LaneCommands(deps).remove(1);
		// Numbers are never handed out again.
		expect((await new LaneCommands(deps).add("Again")).id).toBe(3);
	});

	it("moves a lane among the others, keeping its tasks", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await new LaneCommands(deps).add("Editor");
		await new LaneCommands(deps).add("Docs");
		await new TaskEdits(deps).add("first", null, { lane: 3 });
		const order = async () => (await deps.tasks.lanes()).map((each) => each.id);

		deps.log.clear();
		await new LaneCommands(deps).update(3, { position: 1 });
		expect(await order()).toEqual([0, 3, 1, 2]);
		expect(color.strip(deps.out())).toContain(
			"lanes in order: 0 Backlog, 3 Docs, 1 Licensing, 2 Editor",
		);
		await new LaneCommands(deps).update(3, { position: 99 });
		expect(await order()).toEqual([0, 1, 2, 3]);
		await new LaneCommands(deps).update(1, { name: "Licenses", position: 2 });
		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
			{ id: 1, name: "Licenses", board: 1 },
			{ id: 2, name: "Editor", board: 1 },
			{ id: 3, name: "Docs", board: 1 },
		]);
		expect((await deps.tasks.find(1)).lane).toBe(3);

		await expect(new LaneCommands(deps).update(9, { position: 1 })).toBail(
			"not_found",
		);
		await expect(new LaneCommands(deps).update(1, { position: 0 })).toBail(
			"usage",
		);
		await expect(new LaneCommands(deps).update(0, { position: 2 })).toBail(
			"usage",
		);
		await expect(new LaneCommands(deps).update(1)).toBail("usage");
	});

	it("says which agent should work a task in a lane, keeping it until cleared", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await new TaskEdits(deps).add("first", null, {
			lane: 1,
			assignee: { agent: "codex" },
		});
		deps.log.clear();
		await new TaskListing(deps).show(1);
		expect(color.strip(deps.out())).toContain("assignee:  codex");

		await new TaskEdits(deps).update(1, { subject: "the first" });
		expect((await deps.tasks.find(1)).state.assignee).toEqual({
			agent: "codex",
		});
		await new TaskEdits(deps).update(1, { assignee: null });
		expect((await deps.tasks.find(1)).state.assignee).toBeUndefined();
	});

	it("drops the agent a lane was once assigned, since lanes have none", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await deps.writeRecord(
			"tasks/lanes",
			JSON.stringify([
				{ id: 1, name: "Licensing", assignee: { agent: "claude" } },
			]),
		);
		await new LaneCommands(deps).update(1, { name: "Licenses" });

		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
			{ id: 1, name: "Licenses", board: 1 },
		]);
		expect(await deps.readRecord("tasks/lanes")).not.toContain("assignee");
	});
});
