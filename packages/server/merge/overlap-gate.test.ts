import { describe, expect, it } from "bun:test";
import { add } from "../tasks";
import { Testing } from "../testing";
import { merge } from "./merge";

describe("merge overlap gate", () => {
	it("rebases and refuses once on overlapping landings without spending an attempt, then clears on retry and re-arms on new overlap", async () => {
		await using deps = await Testing.open();
		const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
		await deps.commit(
			deps.root,
			"shared.txt",
			`${lines.join("\n")}\n`,
			"seed shared file",
		);
		await add(deps, "alpha");
		const worktree = (await deps.service.find("alpha")).path;

		// Task edits line 20; trunk edits line 1 (non-conflicting).
		const taskLines = [...lines];
		taskLines[19] = "line 20 from task";
		await deps.commit(
			worktree,
			"shared.txt",
			`${taskLines.join("\n")}\n`,
			"task edit",
		);

		const trunkLines = [...lines];
		trunkLines[0] = "line 1 from trunk";
		await deps.commit(
			deps.root,
			"shared.txt",
			`${trunkLines.join("\n")}\n`,
			"first trunk edit",
		);

		// Set a failing preMerge gate to prove the overlap refusal stops before running it.
		deps.config.preMerge = "exit 1";
		await expect(merge(deps, worktree)).toBail("blocked", {
			message: "first trunk edit (shared.txt)",
		});
		expect((await deps.service.find("alpha")).mergeAttempts).toBe(0);
		expect((await deps.service.find("alpha")).conflictAttempts).toBe(0);
		// Worktree is already rebased onto main, so both edits are present.
		const combined = await deps.fs.read(`${worktree}/shared.txt`);
		expect(combined).toContain("line 1 from trunk");
		expect(combined).toContain("line 20 from task");

		// A second overlapping landing on trunk re-arms the switch.
		const trunkLines2 = [...trunkLines];
		trunkLines2[1] = "line 2 from trunk";
		await deps.commit(
			deps.root,
			"shared.txt",
			`${trunkLines2.join("\n")}\n`,
			"second trunk edit",
		);
		await expect(merge(deps, worktree)).toBail("blocked", {
			message: "second trunk edit (shared.txt)",
		});
		expect((await deps.service.find("alpha")).mergeAttempts).toBe(0);

		// With no further overlapping landing, retrying merges cleanly.
		deps.config.preMerge = null;
		await merge(deps, worktree);
		const landed = await deps.fs.read(`${deps.root}/shared.txt`);
		expect(landed).toContain("line 1 from trunk");
		expect(landed).toContain("line 2 from trunk");
		expect(landed).toContain("line 20 from task");
	});

	it("ignores default lockfiles and overlapIgnore globs during merge", async () => {
		await using deps = await Testing.open();
		const lines = Array.from({ length: 20 }, (_, i) => `entry ${i + 1}`);
		await deps.commit(
			deps.root,
			"bun.lock",
			`${lines.join("\n")}\n`,
			"seed lockfile",
		);
		await deps.commit(
			deps.root,
			"package.json",
			`${lines.join("\n")}\n`,
			"seed manifest",
		);
		deps.config.overlapIgnore = ["package.json"];

		await add(deps, "alpha");
		const worktree = (await deps.service.find("alpha")).path;

		const taskLines = [...lines];
		taskLines[19] = "entry 20 from task";
		await deps.commit(
			worktree,
			"bun.lock",
			`${taskLines.join("\n")}\n`,
			"task lock",
		);
		await deps.commit(
			worktree,
			"package.json",
			`${taskLines.join("\n")}\n`,
			"task manifest",
		);

		const trunkLines = [...lines];
		trunkLines[0] = "entry 1 from trunk";
		await deps.commit(
			deps.root,
			"bun.lock",
			`${trunkLines.join("\n")}\n`,
			"trunk lock",
		);
		await deps.commit(
			deps.root,
			"package.json",
			`${trunkLines.join("\n")}\n`,
			"trunk manifest",
		);

		// Both files are ignored, so merge succeeds on the first try.
		await merge(deps, worktree);
		expect(await deps.fs.read(`${deps.root}/bun.lock`)).toContain(
			"entry 20 from task",
		);
		expect(await deps.fs.read(`${deps.root}/package.json`)).toContain(
			"entry 20 from task",
		);
	});

	it("merges on the first try when trunk only changed unrelated files", async () => {
		await using deps = await Testing.open();
		await add(deps, "alpha");
		const worktree = (await deps.service.find("alpha")).path;
		await deps.commit(worktree, "alpha.txt", "alpha\n", "alpha change");
		await deps.commit(deps.root, "other.txt", "other\n", "unrelated trunk");

		await merge(deps, worktree);
		expect(await deps.fs.read(`${deps.root}/alpha.txt`)).toBe("alpha\n");
		expect(await deps.fs.read(`${deps.root}/other.txt`)).toBe("other\n");
	});

	it("still refuses with conflict and leaves conflict markers when overlapping edits conflict", async () => {
		await using deps = await Testing.open();
		await add(deps, "alpha");
		const worktree = (await deps.service.find("alpha")).path;
		await deps.commit(worktree, "README.md", "task version\n", "task edit");
		await deps.commit(deps.root, "README.md", "trunk version\n", "trunk edit");

		await expect(merge(deps, worktree)).toBail("conflict", {
			message: "README.md",
		});
		expect((await deps.service.find("alpha")).conflictAttempts).toBe(1);
	});
});
