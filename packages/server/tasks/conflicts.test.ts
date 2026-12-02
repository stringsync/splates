import { describe, expect, it } from "bun:test";
import { Testing } from "../testing";
import { add } from "./add";
import { ConflictChecks } from "./conflict-checks";
import { list } from "./list";
import { show } from "./task-details";
import { TaskOverlaps } from "./task-overlaps";

describe("early conflict checks", () => {
	it("predicts conflicts, keeps dirty files and leases untouched, and clears resolved warnings", async () => {
		await using deps = await Testing.open();
		await deps.commit(deps.root, "with spaces.txt", "seed\n", "another file");
		await add(deps, "alpha");
		const worktree = await deps.service.find("alpha");
		await deps.commit(worktree.path, "with spaces.txt", "task\n", "task edit");
		await deps.commit(deps.root, "with spaces.txt", "trunk\n", "trunk edit");
		await deps.fs.write(`${worktree.path}/dirty.txt`, "keep this\n");
		const head = await deps.gitCli(worktree.path, "rev-parse", "HEAD");
		const before = worktree.state;
		const checks = new ConflictChecks(deps.storage);

		expect(await checks.check(worktree)).toMatchObject({
			fresh: true,
			conflict: { files: ["with spaces.txt"] },
		});
		expect(await checks.check(worktree)).toMatchObject({ fresh: false });
		expect((await deps.service.find("alpha")).state).toEqual(before);
		expect(await deps.gitCli(worktree.path, "rev-parse", "HEAD")).toBe(head);
		expect(await deps.fs.read(`${worktree.path}/dirty.txt`)).toBe(
			"keep this\n",
		);
		await list(deps);
		await show(deps, "alpha");
		expect(deps.out()).toContain(
			"coming conflict (committed tips): with spaces.txt",
		);

		await deps.commit(
			worktree.path,
			"with spaces.txt",
			"trunk\n",
			"align the edit",
		);
		expect(await checks.check(await deps.service.find("alpha"))).toBeNull();
		expect((await checks.read("alpha"))?.files).toEqual([]);
	});

	it("warns when a goal names an open task's changed file, including uncommitted work", async () => {
		await using deps = await Testing.open();
		await add(deps, "alpha");
		const alpha = await deps.service.find("alpha");
		await deps.fs.write(`${alpha.path}/README.md`, "pending\n");
		await add(deps, "beta", { goal: "Update `README.md`" });
		expect(deps.out()).toContain("overlap with alpha: README.md");
		expect(
			await new TaskOverlaps(deps.service).warnings("beta", "", ["README.md"]),
		).toEqual([
			"overlap with alpha: README.md; coordinate the work or queue it with --blocked-by",
		]);
		expect(
			await new TaskOverlaps(deps.service).warnings(
				"beta",
				"Different work",
				[],
			),
		).toEqual([]);
	});

	it("skips default lockfiles and overlapIgnore globs in overlap warnings", async () => {
		await using deps = await Testing.open();
		deps.config.overlapIgnore = ["package.json"];
		await add(deps, "alpha");
		const alpha = await deps.service.find("alpha");
		await deps.fs.write(`${alpha.path}/bun.lock`, "pending\n");
		await deps.fs.write(`${alpha.path}/package.json`, "{}\n");
		expect(
			await new TaskOverlaps(deps.service).warnings("beta", "", [
				"bun.lock",
				"package.json",
			]),
		).toEqual([]);
	});
});
