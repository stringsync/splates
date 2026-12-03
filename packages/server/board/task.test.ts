import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { color } from "core/log";
import { merge } from "../merge";
import { PLAN_FILE } from "../plans";
import { add, defer, recommend } from "../tasks";
import { Testing } from "../testing";
import type { TaskRecord } from "./task";
import { TaskEdits } from "./task-edits";
import { decodeTask, encodeTask } from "./task-file";
import { TaskListing } from "./task-listing";

// Each test drives real git in a repo of its own, which a busy machine
// starves past bun's 5s default.
setDefaultTimeout(30_000);

const DAY = 24 * 60 * 60 * 1000;

/** Backdates a task, since `merge` offers one waiting too long for removal. */
async function age(deps: Testing, id: number, days: number): Promise<void> {
	const task = await deps.tasks.find(id);
	await deps.tasks.save({
		...task.state,
		createdAt: new Date(Date.now() - days * DAY).toISOString(),
	});
}

/** The subjects in list order. */
async function order(deps: Testing): Promise<string[]> {
	return (await deps.tasks.all()).map((task) => task.subject);
}

describe("task", () => {
	it("adds, lists and removes, never reusing a number", async () => {
		await using deps = await Testing.open();

		await new TaskEdits(deps).add("  write the docs  ", null);
		await new TaskEdits(deps).add("fix the flake", "alpha");
		await new TaskEdits(deps).remove(2);
		const third = await new TaskEdits(deps).add("third", null);

		expect(third.id).toBe(3);
		deps.log.clear();
		await new TaskListing(deps).list({ json: true });
		const listed = JSON.parse(deps.out());
		expect(
			listed.map(({ subject, position }: TaskRecord) => [subject, position]),
		).toEqual([
			["write the docs", 1],
			["third", 2],
		]);
		await expect(new TaskEdits(deps).remove(2)).toBail("not_found");
	});

	it("rewords one, keeping its number", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("write docs", "alpha", {
			text: "the CLI first",
		});

		const updated = await new TaskEdits(deps).update(1, {
			subject: "  write the splates docs ",
		});

		expect(updated.state).toMatchObject({
			id: 1,
			subject: "write the splates docs",
			text: "the CLI first",
			from: "alpha",
		});
		const detailed = await new TaskEdits(deps).update(1, {
			text: " and the page ",
		});
		expect(detailed.state).toMatchObject({
			subject: "write the splates docs",
			text: "and the page",
		});
		await expect(new TaskEdits(deps).update(1, { subject: " " })).toBail(
			"usage",
		);
		await expect(new TaskEdits(deps).update(9, { subject: "x" })).toBail(
			"not_found",
		);
	});

	it("keeps a subject to one line, the rest leading the detail", async () => {
		await using deps = await Testing.open();

		const task = await deps.tasks.add("fix the flake\nin CI\n", null, {
			text: "seen twice",
		});

		expect(task.state).toMatchObject({
			subject: "fix the flake",
			text: "in CI\n\nseen twice",
		});
	});

	it("puts a new task at the bottom, or where asked, pushing the rest down", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("one", null);
		await new TaskEdits(deps).add("two", null);

		await new TaskEdits(deps).add("urgent", null, { position: 1 });
		await new TaskEdits(deps).add("past the end", null, { position: 99 });

		expect(await order(deps)).toEqual(["urgent", "one", "two", "past the end"]);
		await expect(
			new TaskEdits(deps).add("nowhere", null, { position: 0 }),
		).toBail("usage");
	});

	it("moves one up or down, and closes the gap a removed one leaves", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("a", null);
		await new TaskEdits(deps).add("b", null);
		await new TaskEdits(deps).add("c", null);
		await new TaskEdits(deps).add("d", null);

		await new TaskEdits(deps).update(4, { position: 2 });
		expect(await order(deps)).toEqual(["a", "d", "b", "c"]);
		await new TaskEdits(deps).update(1, { position: 9 });
		expect(await order(deps)).toEqual(["d", "b", "c", "a"]);
		await new TaskEdits(deps).remove(2);

		expect(
			(await deps.tasks.all()).map(({ subject, position }) => [
				subject,
				position,
			]),
		).toEqual([
			["d", 1],
			["c", 2],
			["a", 3],
		]);
		// Written down, not only counted again on reading.
		expect(
			decodeTask((await deps.readRecord("tasks/1.md")) ?? ""),
		).toMatchObject({ position: 3 });
		// Taking one leaves it where it is.
		await (await deps.tasks.find(3)).take("alpha");
		expect(await order(deps)).toEqual(["d", "c", "a"]);
	});

	it("shows one in full, detail and files below", async () => {
		await using deps = await Testing.open();
		const shot = `${deps.root}/shot.png`;
		await deps.fs.writeBytes(shot, new Uint8Array([1]));
		await new TaskEdits(deps).add("first", null);
		await new TaskEdits(deps).add("fix the chart", "alpha", {
			text: "the bars overlap on a phone",
			files: [shot],
		});
		deps.log.clear();

		await new TaskListing(deps).show(2);

		const out = color.strip(deps.out());
		expect(out).toContain("task 2 fix the chart");
		expect(out).toContain("position:  2");
		expect(out).toContain("from:      alpha");
		expect(out).toContain(`file:      ${deps.tasks.dir}/2/0-shot.png`);
		expect(out).toEndWith("\n\nthe bars overlap on a phone");
		deps.log.clear();
		await new TaskListing(deps).show(2, { json: true });
		expect(JSON.parse(deps.out())).toMatchObject({
			id: 2,
			position: 2,
			text: "the bars overlap on a phone",
		});
		await expect(new TaskListing(deps).show(9)).toBail("not_found");
	});

	it("keeps files beside a task, adds and drops them, and removes them with it", async () => {
		await using deps = await Testing.open();
		const shot = `${deps.root}/shot.png`;
		const log = `${deps.root}/trace.log`;
		await deps.fs.writeBytes(shot, new Uint8Array([1]));
		await deps.fs.writeBytes(log, new Uint8Array([2]));

		const task = await new TaskEdits(deps).add("fix the chart", null, {
			files: [shot],
		});
		const dir = `${deps.tasks.dir}/1`;
		expect(task.files).toEqual([`${dir}/0-shot.png`]);
		expect(await deps.fs.readBytes(`${dir}/0-shot.png`)).toEqual(
			new Uint8Array([1]),
		);

		const reworded = await new TaskEdits(deps).update(1, {
			subject: "fix the bar chart",
		});
		expect(reworded.files).toEqual(task.files);

		const swapped = await new TaskEdits(deps).update(1, {
			files: [log],
			removeFiles: ["0-shot.png"],
		});
		expect(swapped.state).toMatchObject({
			subject: "fix the bar chart",
			files: [`${dir}/1-trace.log`],
		});
		expect(await deps.fs.exists(`${dir}/0-shot.png`)).toBe(false);
		await expect(
			new TaskEdits(deps).update(1, { removeFiles: ["nope.png"] }),
		).toBail("not_found", { message: "no file 'nope.png'" });

		await new TaskEdits(deps).remove(1);
		expect(await deps.fs.exists(dir)).toBe(false);
	});

	it("names a queued task's files in the Details of the task that takes it up", async () => {
		await using deps = await Testing.open();
		const shot = `${deps.root}/shot.png`;
		await deps.fs.writeBytes(shot, new Uint8Array([1]));
		await new TaskEdits(deps).add("fix the chart", null, { files: [shot] });

		await add(deps, "chart", { tasks: [1] });

		const worktree = (await deps.service.find("chart")).path;
		expect(await deps.fs.read(`${worktree}/${PLAN_FILE}`)).toContain(
			`## After\n\nfix the chart\n\n## Details\n\nAttached: \`${deps.tasks.dir}/1/0-shot.png\``,
		);
	});

	it("reads one saved before tasks took files as having none", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("old one", null);
		const { files: _, ...older } = (await deps.tasks.find(1)).state;
		await deps.writeRecord("tasks/1.md", encodeTask(older));

		expect((await deps.tasks.find(1)).state.files).toEqual([]);
	});

	it("drops the mark of one saved as queued by hand only, which lanes no longer need", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("old one", null);
		const { state } = await deps.tasks.find(1);
		await deps.writeRecord(
			"tasks/1.md",
			encodeTask({ ...state, manual: true }),
		);

		expect((await deps.tasks.find(1)).state).toEqual(state);
	});

	it("refuses one saved with tags until they move into lanes, one lane a tag", async () => {
		await using deps = await Testing.open();
		await deps.tasks.addLane("Licensing");
		await new TaskEdits(deps).add("a", null);
		await new TaskEdits(deps).add("b", null);
		await new TaskEdits(deps).add("c", null);
		await new TaskEdits(deps).add("d", null);
		await new TaskEdits(deps).add("e", null);
		await new TaskEdits(deps).add("f", null);
		await new TaskEdits(deps).update(1, { blockedBy: [6] });
		// Read first: once one has tags, none can be.
		const states = (await deps.tasks.all()).map((task) => task.state);
		const tag = async (id: number, tags: string[]) => {
			const state = states.find((each) => each.id === id);
			await deps.writeRecord(`tasks/${id}.md`, encodeTask({ ...state, tags }));
		};
		// An empty list, as every task had, is no tag at all.
		await tag(4, []);
		expect((await deps.tasks.find(4)).lane).toBe(0);
		await tag(1, ["licensing"]);
		await tag(2, ["dark-mode", "licensing"]);
		await tag(3, ["dark-mode"]);
		await tag(6, ["licensing"]);
		await expect(deps.tasks.all()).toBail("outdated", {
			message: [
				"was saved with tags, and splates now groups tasks in lanes instead",
				"Run `splates update` in this repository",
			],
		});

		const moved = await deps.tasks.moveTagsToLanes();

		expect(moved).toEqual([
			{ lane: { id: 1, name: "Licensing", board: 1 }, tasks: [2, 6, 1] },
			{ lane: { id: 2, name: "Dark mode", board: 1 }, tasks: [3] },
		]);
		const lanes = (await deps.tasks.all()).map(({ id, lane }) => [id, lane]);
		expect(lanes).toEqual([
			[2, 1],
			[3, 2],
			[4, 0],
			[5, 0],
			[6, 1],
			[1, 1],
		]);
		expect(
			decodeTask((await deps.readRecord("tasks/2.md")) ?? ""),
		).not.toHaveProperty("tags");
		expect(await deps.tasks.moveTagsToLanes()).toEqual([]);
	});

	it("reads one saved before subjects and positions, below those with them", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("older", null);
		await new TaskEdits(deps).add("newer", null);
		const {
			subject: _,
			position: __,
			...older
		} = (await deps.tasks.find(1)).state;
		await deps.writeRecord(
			"tasks/1.md",
			encodeTask({ ...older, text: "older\n\nwith more to say" }),
		);

		expect((await deps.tasks.all()).map((task) => task.state)).toMatchObject([
			{ id: 2, position: 1 },
			{ id: 1, position: 2, subject: "older", text: "with more to say" },
		]);
	});

	it("keeps the slug it is given to start under, shows it, and renames it", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("Upload retries forever on a 413", null, {
			slug: "upload-413",
		});

		expect((await deps.tasks.find(1)).state.slug).toBe("upload-413");
		expect(deps.out()).toContain("splates add upload-413 --task 1");
		deps.log.clear();
		await new TaskListing(deps).show(1);
		expect(deps.out()).toContain("slug:      upload-413");
		await new TaskEdits(deps).update(1, { slug: "stop-413-retries" });
		expect((await deps.tasks.find(1)).state.slug).toBe("stop-413-retries");
		await expect(
			new TaskEdits(deps).add("Rename the menu", null, { slug: "Rename menu" }),
		).toBail("usage", {
			data: { subject: "Rename the menu", slug: "Rename menu" },
		});
		await expect(new TaskEdits(deps).update(1, { slug: "413_" })).toBail(
			"usage",
		);
		expect(await order(deps)).toEqual(["Upload retries forever on a 413"]);
	});

	it("refuses a task with no subject", async () => {
		await using deps = await Testing.open();

		await expect(new TaskEdits(deps).add("   ", null)).toBail("usage");
	});

	it("lists only the queued tasks no task has taken when asked", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("taken", null);
		await new TaskEdits(deps).add("free", null);
		await add(deps, "busy", { tasks: [1] });

		deps.log.clear();
		await new TaskListing(deps).list({ json: true, open: true });

		expect(
			JSON.parse(deps.out()).map(({ subject }: TaskRecord) => subject),
		).toEqual(["free"]);
		await add(deps, "idle", { tasks: [2] });
		deps.log.clear();
		await new TaskListing(deps).list({ open: true });
		expect(deps.out()).toContain("no open tasks");
	});

	it("says so plainly when there is nothing to do", async () => {
		await using deps = await Testing.open();

		await new TaskListing(deps).list({ open: true });

		expect(deps.out()).toContain("no tasks");
	});

	it("seeds the plan's Goal from the queued task a task takes up", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("support dark mode", null, {
			text: "charts too",
		});

		await add(deps, "dark", { tasks: [1] });

		const worktree = (await deps.service.find("dark")).path;
		expect(await deps.fs.read(`${worktree}/${PLAN_FILE}`)).toContain(
			"## After\n\nsupport dark mode\n\n## Details\n\ncharts too\n",
		);
		expect((await deps.tasks.find(1)).takenBy).toBe("dark");
		await expect(add(deps, "other", { tasks: [1] })).toBail("exists", {
			message: "already taken by 'dark'",
		});
		// Refused before anything was made.
		expect((await deps.service.find("other")).gone).toBe(true);
		await expect(add(deps, "missing", { tasks: [9] })).toBail("not_found");
	});

	it("is available whether it names an agent or not, and groomed once it sits in a lane", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("untriaged", null);
		await new TaskEdits(deps).add("in a lane", null, { lane: "new" });
		await new TaskEdits(deps).update(1, { assignee: { agent: "claude" } });
		const stages = async () =>
			(await deps.tasks.all()).map((task) => task.state.stage);
		expect(await stages()).toEqual(["available", "available"]);

		deps.log.clear();
		await new TaskListing(deps).show(1);
		expect(deps.out()).toContain("groomed:   no");
		deps.log.clear();
		await new TaskListing(deps).show(2);
		expect(deps.out()).toContain("groomed:   yes");

		await new TaskEdits(deps).update(1, { lane: "new" });
		deps.log.clear();
		await new TaskListing(deps).show(1);
		expect(deps.out()).toContain("groomed:   yes");
	});

	it("reports any untaken task in Backlog as ungroomed", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("awaiting grooming", null);
		await deps.tasks.add("named Backlog", null, { lane: 0 });

		await new TaskListing(deps).show(1);
		await new TaskListing(deps).show(2);
		expect(
			deps.out().match(/groomed: {3}no, groom it before work on it/g),
		).toHaveLength(2);
	});

	it("puts a deferred task's queued task back on the list", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("support dark mode", null);
		await add(deps, "dark", { tasks: [1] });
		const blocker = await deps.tasks.add("Build the client", null);

		await defer(deps, "dark", {
			why: "It needs the client.",
			blockedBy: [blocker.id],
		});

		expect((await deps.tasks.find(1)).takenBy).toBeNull();
		expect(deps.out()).toContain("task 1, queued until its blockers land");
	});

	it("removes a merged task's queued task and recommends the next", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("support dark mode", null);
		await new TaskEdits(deps).add("older, from elsewhere", "beta");
		await new TaskEdits(deps).add("follow-up from dark", "dark", {
			position: 2,
		});
		await add(deps, "dark", { tasks: [1] });
		const worktree = (await deps.service.find("dark")).path;
		await deps.commit(worktree, "dark.txt", "dark\n", "add dark");
		deps.log.clear();

		await deps.finish(worktree);
		await merge(deps, worktree);

		await expect(deps.tasks.find(1)).toBail("not_found");
		const out = color.strip(deps.out());
		expect(out).toContain("next in lane 0 Backlog task 3: follow-up from dark");
		expect(out).toContain("splates add <slug> --task 3");
	});

	it("keeps on each task it blocked the commit a merged blocker landed as", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("support dark mode", null);
		await new TaskEdits(deps).add("dark charts", null, { blockedBy: [1] });
		await add(deps, "dark", { tasks: [1] });
		const worktree = (await deps.service.find("dark")).path;
		await deps.commit(worktree, "dark.txt", "dark\n", "add dark");

		await deps.finish(worktree);
		await merge(deps, worktree);

		const head = (
			await deps.git.out(deps.git.root, "rev-parse", "--short", "HEAD")
		).trim();
		const next = await deps.tasks.find(2);
		expect(next.state).toMatchObject({
			blockedBy: [],
			blockersLanded: [{ id: 1, subject: "support dark mode", commit: head }],
		});
		expect(next.state.blockersLost).toBeUndefined();
		deps.log.clear();
		await new TaskListing(deps).show(2);
		expect(color.strip(deps.out())).toContain(
			`landed:    #1 support dark mode, as ${head}`,
		);
	});

	it("removes what declared a removed blocker, and what declared those", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("support dark mode", null);
		await new TaskEdits(deps).add("chart data", null);
		await new TaskEdits(deps).add("dark charts", null, { blockedBy: [1] });
		await new TaskEdits(deps).add("chart legend", null, { blockedBy: [3] });

		await new TaskEdits(deps).remove(1);

		expect(await order(deps)).toEqual(["chart data"]);
	});

	it("keeps and unblocks dependents when removed with keepDependents", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("Design: dark mode", null);
		await new TaskEdits(deps).add("Build dark mode", null, { blockedBy: [1] });

		await (await deps.tasks.find(1)).remove(undefined, {
			keepDependents: true,
		});

		expect(await order(deps)).toEqual(["Build dark mode"]);
		expect((await deps.tasks.find(2)).state).toMatchObject({
			blockedBy: [],
			blockersLost: [{ id: 1, subject: "Design: dark mode" }],
		});
	});

	it("recommends the highest open task, and sets stale ones aside", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("taken", null);
		await new TaskEdits(deps).add("ancient", null);
		await new TaskEdits(deps).add("lower", null);
		await new TaskEdits(deps).add("higher", null, { position: 3 });
		await (await deps.tasks.find(1)).take("alpha");
		await age(deps, 2, 90);

		const { next, stale } = await recommend(deps.tasks, null, 30 * DAY);

		expect(next?.subject).toBe("higher");
		expect(stale.map((task) => task.subject)).toEqual(["ancient"]);
	});

	it("recommends what came up in the task that landed before the rest", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("top", null);
		await new TaskEdits(deps).add("from alpha, lower", "alpha");
		await new TaskEdits(deps).add("from alpha, higher", "alpha", {
			position: 2,
		});

		const { next } = await recommend(deps.tasks, "alpha", 30 * DAY);

		expect(next?.subject).toBe("from alpha, higher");
	});

	it("recommends nothing once every task is taken or stale", async () => {
		await using deps = await Testing.open();
		await new TaskEdits(deps).add("taken", null);
		await (await deps.tasks.find(1)).take("alpha");

		const { next, stale } = await recommend(deps.tasks, null, 30 * DAY);

		expect(next).toBeNull();
		expect(stale).toEqual([]);
	});
});
