import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { LIVE_PID, Testing } from "../testing";
import { add } from "./add";
import { remove } from "./remove";

describe("remove", () => {
	let deps: Testing;

	beforeEach(async () => {
		deps = await Testing.open();
	});

	afterEach(() => deps.disposeAsync());

	describe("with a task started", () => {
		beforeEach(async () => {
			await add(deps, "alpha");
		});

		it("removes everything and says what was thrown away", async () => {
			const worktree = (await deps.service.find("alpha")).path;
			await deps.commit(worktree, "alpha.txt", "alpha\n", "unlanded work");
			const record = await deps.recordOf("alpha");

			await remove(deps, "alpha");

			expect(deps.out()).toContain("discarded 1 commit(s)");
			expect(await deps.fs.exists(worktree)).toBe(false);
			expect(
				await deps.storage
					.collection("tasks")
					.read(record.slice("tasks/".length)),
			).toBeNull();
			expect(
				await deps.gitCli(deps.root, "branch", "--list", "task/alpha"),
			).toBe("");
		});

		it("releases the slot server before deleting its worktree", async () => {
			const worktree = (await deps.service.find("alpha")).path;
			const release = deps.slots.release.bind(deps.slots);
			const existsAtRelease: boolean[] = [];
			deps.slots.release = async (tree) => {
				existsAtRelease.push(await deps.fs.exists(worktree));
				return release(tree);
			};

			await remove(deps, "alpha");

			expect(existsAtRelease).toEqual([true]);
		});

		it("keeps the removed task, and why, among the finished", async () => {
			await remove(deps, "alpha", { reason: "moot" });

			expect(await deps.service.finished.list()).toEqual([
				expect.objectContaining({
					task: "alpha",
					ended: "removed",
					reason: "moot",
					commit: null,
				}),
			]);
		});

		it("keeps the screenshots its plan shows past its conversation and record", async () => {
			const shots = [
				...((await (
					await deps.service.files("alpha")
				)?.store([{ name: "own.png", bytes: new Uint8Array([1]) }])) ?? []),
				...(await deps.service
					.attached("c1", "alpha")
					.store([{ name: "shot.png", bytes: new Uint8Array([2]) }])),
			];
			await deps.fs.write(
				`${(await deps.service.find("alpha")).path}/SPLATES.md`,
				shots.map((path) => `![shot](${path})`).join("\n"),
			);

			await remove(deps, "alpha");
			await deps.storage.remove("conversations/c1");

			const plan =
				(
					await deps.service.finished.read(
						(await deps.service.finished.list())[0]?.key ?? "",
					)
				)?.plan ?? "";
			expect(await deps.fs.exists(shots[0] ?? "")).toBe(false);
			expect(plan).not.toContain(shots[0] ?? "");
			expect(plan).not.toContain(shots[1] ?? "");
			const shown = plan.split("\n").map((line) => line.slice(8, -1));
			expect(shown.every((path) => deps.service.finished.owns(path))).toBe(
				true,
			);
			expect(
				await Promise.all(shown.map((path) => deps.fs.readBytes(path))),
			).toEqual([new Uint8Array([1]), new Uint8Array([2])]);
		});

		it("returns the tasks it put back", async () => {
			expect(await remove(deps, "alpha")).toEqual({
				released: [],
				reapedCreds: [],
			});
		});

		it("rejects blocked and redo reasons with a pointer to splates defer, keeping the tree", async () => {
			await expect(remove(deps, "alpha", { reason: "blocked" })).toBail(
				"usage",
				{
					message: "splates defer",
				},
			);
			await expect(remove(deps, "alpha", { reason: "redo" })).toBail("usage", {
				message: "splates defer",
			});
			await expect(remove(deps, "alpha", { reason: "unknown" })).toBail(
				"usage",
				{
					message: "done, nothing, moot, superseded",
				},
			);

			expect((await deps.service.find("alpha")).status).not.toBe("removed");
		});

		it("cleans up leftovers when the worktree directory is already gone", async () => {
			const worktree = (await deps.service.find("alpha")).path;
			await deps.fs.rm(worktree, { recursive: true, force: true });

			await remove(deps, "alpha");

			expect(deps.out()).toContain("already gone");
			expect(
				await deps.gitCli(deps.root, "branch", "--list", "task/alpha"),
			).toBe("");
		});

		it("cleans up leftovers when the worktree registration is already gone", async () => {
			const worktree = (await deps.service.find("alpha")).path;
			const record = await deps.recordOf("alpha");
			const registration = (await deps.fs.read(`${worktree}/.git`))
				.slice("gitdir: ".length)
				.trim();
			await deps.fs.rm(registration, { recursive: true, force: true });

			await remove(deps, "alpha");

			expect(await deps.fs.exists(worktree)).toBe(false);
			expect(
				await deps.gitCli(deps.root, "branch", "--list", "task/alpha"),
			).toBe("");
			expect(
				await deps.storage
					.collection("tasks")
					.read(record.slice("tasks/".length)),
			).toBeNull();
		});

		it("refuses a tree another agent is driving, unless forced", async () => {
			const worktree = await (await deps.service.find("alpha")).save({
				lease: {
					pid: LIVE_PID,
					hostname: deps.ps.hostname,
					heartbeatAt: new Date().toISOString(),
				},
			});

			await expect(remove(deps, "alpha")).toBail("lease_held", {
				message: "--force",
			});

			await remove(deps, "alpha", { force: true });
			expect(await deps.fs.exists(worktree.path)).toBe(false);
		});
	});

	describe("with a board task taken", () => {
		it("removes the board task when no removal reason is given", async () => {
			const task = await deps.tasks.add("Retry on 413", null);
			await add(deps, "alpha", { tasks: [task.id] });
			await remove(deps, "alpha");

			expect(await deps.tasks.all()).toEqual([]);
			expect((await deps.service.find("alpha")).status).toBe("removed");
		});
	});

	it("keeps the board its lane is on with how it ended, and none for one off the list", async () => {
		const board = await deps.tasks.addBoard("Audio");
		const lane = await deps.tasks.addLane("Fixes", board.id);
		const queued = await deps.tasks.add("Retry on 413", null, {
			lane: lane.id,
		});
		await add(deps, "alpha", { tasks: [queued.id] });
		await add(deps, "beta");

		await remove(deps, "alpha", { reason: "moot" });
		await remove(deps, "beta", { reason: "moot" });

		const outcomes = await deps.outcomes.list();
		expect(outcomes.find((each) => each.task === "alpha")?.board).toEqual({
			id: board.id,
			name: "Audio",
		});
		expect(outcomes.find((each) => each.task === "beta")?.board).toBeNull();
	});

	it("removes every board task it took and the tasks that depended on them", async () => {
		const lane = await deps.tasks.addLane("Fixes");
		const first = await deps.tasks.add("Retry on 413", null, { lane: lane.id });
		const second = await deps.tasks.add("Log retries", null, { lane: lane.id });
		const dependent = await deps.tasks.add("Ship retries", null);
		await deps.tasks.link(dependent.id, { add: [first.id, second.id] });
		await add(deps, "alpha", { tasks: [first.id] });
		await (await deps.tasks.find(second.id)).take("alpha");

		expect(await remove(deps, "alpha", { reason: "moot" })).toEqual({
			released: [],
			reapedCreds: [],
		});

		expect(await deps.tasks.all()).toEqual([]);
		expect(await deps.tasks.lanes()).toEqual([
			{ id: 0, name: "Backlog", board: 1 },
		]);
		expect((await deps.service.finished.list())[0]?.took).toEqual([
			{ id: first.id, subject: first.subject },
			{ id: second.id, subject: second.subject },
		]);
	});

	it.each(["done", "nothing"] as const)(
		"keeps and unblocks dependent tasks and their lane when closed with --reason %s",
		async (reason) => {
			const lane = await deps.tasks.addLane(`Design ${reason}`);
			const design = await deps.tasks.add(`Design: ${reason}`, null, {
				lane: lane.id,
			});
			const build = await deps.tasks.add(`Build: ${reason}`, null, {
				lane: lane.id,
				blockedBy: [design.id],
			});
			await add(deps, `design-${reason}`, { tasks: [design.id] });

			await remove(deps, `design-${reason}`, { reason });

			const remaining = await deps.tasks.find(build.id);
			expect(remaining.state).toMatchObject({
				id: build.id,
				blockedBy: [],
				blockersLost: [{ id: design.id, subject: design.subject }],
			});
			expect(
				(await deps.tasks.lanes()).some((each) => each.id === lane.id),
			).toBe(true);
		},
	);

	it("tells 'already removed' apart from 'never existed'", async () => {
		await add(deps, "alpha");
		await remove(deps, "alpha");

		await expect(remove(deps, "alpha")).toBail("already_removed");
		await expect(remove(deps, "never")).toBail("not_found");
	});

	it("removes the board task before deleting any remote branch", async () => {
		const queued = await deps.tasks.add("Drop alpha", null);
		await add(deps, "alpha", { tasks: [queued.id] });

		const removeBranch = deps.branches.delete.bind(deps.branches);
		const remainingAtDelete: number[] = [];
		deps.branches.delete = async (task) => {
			remainingAtDelete.push((await deps.tasks.all()).length);
			return removeBranch(task);
		};

		await remove(deps, "alpha");

		expect(remainingAtDelete).toEqual([0]);
	});
});
