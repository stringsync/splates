import { describe, expect, it } from "bun:test";
import { Testing } from "../testing";
import { add } from "./add";
import { landingNotices } from "./landings";

describe("landings overlapping an open task", () => {
	it("names a landed task's shared files until the branch rebases past it", async () => {
		await using deps = await Testing.open();
		await add(deps, "alpha");
		const worktree = await deps.service.find("alpha");
		await deps.commit(worktree.path, "README.md", "task\n", "task edit");
		await deps.commit(deps.root, "README.md", "trunk\n", "another landing");
		const commit = (await deps.git.run(deps.root, "rev-parse", "HEAD")).stdout;
		await deps.service.finished.record({
			id: 99,
			task: "beta",
			subject: "beta",
			ended: "merged",
			reason: null,
			base: worktree.base,
			commit,
			startedAt: new Date(0).toISOString(),
			endedAt: new Date().toISOString(),
			conversation: null,
			took: [],
			plan: "",
		});

		const notices = await landingNotices(await deps.service.find("alpha"));
		expect(notices).toEqual([
			`beta landed as ${commit.slice(0, 8)}, changing README.md you also changed: rebase onto main and rerun the tests that cover them`,
		]);

		await deps.git.run(worktree.path, "merge", "-s", "ours", "main", "-m", "m");
		expect(await landingNotices(await deps.service.find("alpha"))).toEqual([]);
	});

	it("reuses precomputed changed files without calling worktree.changedFiles", async () => {
		await using deps = await Testing.open();
		await add(deps, "alpha");
		const worktree = await deps.service.find("alpha");
		let called = false;
		worktree.changedFiles = async () => {
			called = true;
			return [];
		};

		expect(await landingNotices(worktree, ["README.md"])).toEqual([]);
		expect(called).toBe(false);
	});

	it("ignores default lockfiles and paths matching overlapIgnore", async () => {
		await using deps = await Testing.open();
		deps.config.overlapIgnore = ["package.json"];
		await add(deps, "alpha");
		const worktree = await deps.service.find("alpha");
		await deps.commit(worktree.path, "bun.lock", "task-lock\n", "task lock");
		await deps.commit(worktree.path, "package.json", "{}\n", "task pkg");
		await deps.commit(deps.root, "bun.lock", "trunk-lock\n", "trunk lock");
		await deps.commit(deps.root, "package.json", '{"a":1}\n', "trunk pkg");
		const commit = (await deps.git.run(deps.root, "rev-parse", "HEAD")).stdout;
		await deps.service.finished.record({
			id: 99,
			task: "beta",
			subject: "beta",
			ended: "merged",
			reason: null,
			base: worktree.base,
			commit,
			startedAt: new Date(0).toISOString(),
			endedAt: new Date().toISOString(),
			conversation: null,
			took: [],
			plan: "",
		});

		expect(await landingNotices(await deps.service.find("alpha"))).toEqual([]);
	});
});
