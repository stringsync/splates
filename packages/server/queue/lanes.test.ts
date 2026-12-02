import { describe, expect, it } from "bun:test";
import { LaneCommands, TaskEdits } from "../board";
import { Testing } from "../testing";
import { isBlocked, unqueuedBlockers } from "./order";

/** Each task's stage, by id. */
async function stages(deps: Testing): Promise<Record<number, string>> {
	return Object.fromEntries(
		(await deps.tasks.all()).map((task) => [task.id, task.state.stage]),
	);
}

describe("queueing a lane", () => {
	it("queues every task waiting in it at once, blocked or not, and none put in it later", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await new TaskEdits(deps).add("store licenses", null, { lane: 1 });
		await new TaskEdits(deps).add("check them", null, {
			lane: 1,
			blockedBy: [1],
		});
		await new TaskEdits(deps).add("elsewhere", null);

		const queued = await new LaneCommands(deps).queue(1, true);
		expect(queued.map((task) => task.id)).toEqual([1, 2]);
		expect(await stages(deps)).toEqual({
			1: "queued",
			2: "queued",
			3: "available",
		});
		expect((await deps.tasks.find(2)).state.queuedBy).toEqual({
			by: "lane",
			lane: 1,
		});

		await new TaskEdits(deps).add("added later", null, { lane: 1 });
		expect((await deps.tasks.find(4)).state.stage).toBe("available");
		// Queued again, only what waits now joins.
		expect(
			(await new LaneCommands(deps).queue(1, true)).map((task) => task.id),
		).toEqual([4]);
	});

	it("journals what it queued as a queue add", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await new TaskEdits(deps).add("store licenses", null, { lane: 1 });

		await new LaneCommands(deps).queue(1, true);
		expect((await deps.journal.tail(1))[0]).toMatchObject({
			action: "queue add",
			tasks: [{ id: 1, subject: "store licenses" }],
		});
	});

	it("takes its queued tasks back out, leaving the rest", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await new TaskEdits(deps).add("store licenses", null, { lane: 1 });
		await new TaskEdits(deps).add("check them", null, { lane: 1 });
		await new LaneCommands(deps).queue(1, true);

		const out = await new LaneCommands(deps).queue(1, false);
		expect(out.map((task) => task.id)).toEqual([1, 2]);
		expect(await stages(deps)).toEqual({ 1: "available", 2: "available" });
	});

	it("keeps a task blocked by one outside the queue queued, naming that blocker as not queued", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await new LaneCommands(deps).add("Billing");
		await new TaskEdits(deps).add("invoices", null, { lane: 2 });
		await new TaskEdits(deps).add("store licenses", null, { lane: 1 });
		await new TaskEdits(deps).add("check them", null, {
			lane: 1,
			blockedBy: [2],
		});
		await new TaskEdits(deps).add("bill for them", null, {
			lane: 1,
			blockedBy: [1],
		});
		await new LaneCommands(deps).queue(1, true);

		const all = (await deps.tasks.all()).map((task) => task.state);
		// #3 waits on #2, queued with it; #4 on #1, in a lane not queued.
		expect(
			all.filter((task) => isBlocked(task, all)).map((task) => task.id),
		).toEqual([4]);
		expect(unqueuedBlockers([3, 4], all).map((task) => task.id)).toEqual([1]);
	});

	it("reads a lane once queued whole as a plain lane", async () => {
		await using deps = await Testing.open();
		await new LaneCommands(deps).add("Licensing");
		await deps.tasks.store.records.write(
			"lanes",
			JSON.stringify([
				{ id: 0, name: "Backlog" },
				{ id: 1, name: "Licensing", queued: true, skip: [3], budget: 4 },
			]),
		);

		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
			{ id: 1, name: "Licensing", board: 1 },
		]);
	});
});
