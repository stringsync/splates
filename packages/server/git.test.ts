import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Git } from "./git";
import { Testing } from "./testing";

describe("Git", () => {
	let env: Testing;

	beforeEach(async () => {
		env = await Testing.open();
	});

	afterEach(() => env.disposeAsync());

	it("does not refresh the index during background status reads", async () => {
		const { readFile, utimes } = await import("node:fs/promises");
		const index = join(env.root, ".git", "index");
		const before = await readFile(index);
		// Change only stat data: ordinary status would rewrite the cached entry.
		await utimes(join(env.root, "README.md"), new Date(0), new Date(0));
		expect(await env.git.porcelain(env.root)).toEqual([]);
		expect(await readFile(index)).toEqual(before);
		await env.git.run(env.root, "status", "--porcelain=v2");
		expect(await readFile(index)).toEqual(before);
		await env.gitCli(env.root, "status", "--porcelain");
		expect(await readFile(index)).not.toEqual(before);
	});

	it("commits as splates on a machine with no identity, and keeps one that is set", async () => {
		await env.gitCli(env.root, "config", "--unset-all", "user.name");
		await env.gitCli(env.root, "config", "--unset-all", "user.email");
		await writeFile(join(env.root, "a.txt"), "a");
		expect((await env.git.commitAll(env.root, "first")).code).toBe(0);

		await env.gitCli(env.root, "config", "user.name", "Someone");
		await env.gitCli(env.root, "config", "user.email", "someone@example.com");
		await writeFile(join(env.root, "b.txt"), "b");
		expect((await env.git.commitAll(env.root, "second")).code).toBe(0);
		expect(
			await env.git.run(env.root, "log", "-1", "--format=%an <%ae>"),
		).toMatchObject({ stdout: "Someone <someone@example.com>" });
	});

	it("commits as the identity it is given on a machine with none, and reads its own as one", async () => {
		await env.gitCli(env.root, "config", "user.name", "Someone");
		await env.gitCli(env.root, "config", "user.email", "someone@example.com");
		expect(await env.git.author()).toEqual({
			name: "Someone",
			email: "someone@example.com",
		});

		await env.gitCli(env.root, "config", "--unset-all", "user.name");
		await env.gitCli(env.root, "config", "--unset-all", "user.email");
		// Nor one in the user's or the system's config, as on a fresh machine.
		env.proc.env.GIT_CONFIG_GLOBAL = "/dev/null";
		env.proc.env.GIT_CONFIG_NOSYSTEM = "1";
		expect(await env.git.author()).toBeNull();
		const signed = env.git.at(env.root);
		const given = new Git(env.root, {
			ps: env.ps,
			identity: {
				author: async () => ({ name: "Given", email: "g@example.com" }),
			},
		});
		await writeFile(join(env.root, "c.txt"), "c");
		expect((await given.commitAll(env.root, "third")).code).toBe(0);
		expect(
			await signed.run(env.root, "log", "-1", "--format=%an <%ae>"),
		).toMatchObject({
			stdout: "Given <g@example.com>",
		});
	});

	it("names the branch checked out", async () => {
		expect(await env.git.currentBranch(env.root)).toBe("main");
	});

	it("names no branch on a detached HEAD", async () => {
		await env.gitCli(env.root, "checkout", "--detach");

		expect(await env.git.currentBranch(env.root)).toBeNull();
	});

	it("names no branch outside any repository", async () => {
		expect(await env.git.currentBranch(dirname(env.root))).toBeNull();
	});

	it("throws when git fails for another reason, rather than naming no branch", async () => {
		expect(env.git.currentBranch(join(env.root, "gone"))).rejects.toThrow(
			"git symbolic-ref HEAD",
		);
	});

	it("diffs a landed commit against its parent, and null for an unknown one", async () => {
		await env.commit(env.root, "a.txt", "one\n", "a");
		await env.commit(env.root, "a.txt", "two\n", "change a");
		const sha = (await env.gitCli(env.root, "rev-parse", "HEAD")).trim();

		expect(await env.git.commitDiff(sha)).toContain("-one\n+two\n");
		expect(await env.git.commitDiff("deadbeef")).toBeNull();
	});

	it("diffs a branch against where it left trunk, with its worktree's uncommitted edits", async () => {
		await env.commit(env.root, "a.txt", "one\ntwo\n", "a");
		const tree = join(dirname(env.root), "feature");
		await env.gitCli(env.root, "worktree", "add", "-b", "feature", tree);
		await env.commit(tree, "a.txt", "one\n2\n", "change a");
		// Trunk moving on is not the branch's change.
		await env.commit(env.root, "b.txt", "trunk\n", "b");
		await env.fs.write(join(tree, "a.txt"), "  one\n2\n");
		await env.fs.write(join(tree, "new.txt"), "fresh\n");

		const committed = await env.git.diff("main", "feature", null);
		const all = await env.git.diff("main", "feature", tree);

		expect(committed?.text).toContain("-two\n+2\n");
		expect(committed?.text).not.toContain("b.txt");
		expect(committed?.uncommitted).toEqual([]);
		expect(all?.text).toContain("+  one\n");
		expect(all?.text).toContain("diff --git a/new.txt b/new.txt");
		expect(all?.text).toContain("+fresh\n");
		expect(all?.uncommitted).toEqual(["a.txt", "new.txt"]);
		expect(await env.git.diff("main", "gone", null)).toBeNull();
		await env.gitCli(env.root, "worktree", "remove", "--force", tree);
		expect(await env.git.diff("main", "feature", tree)).toBeNull();
	});

	it("excludes unrelated trunk commits from diff while a rebase is in progress", async () => {
		await env.commit(env.root, "shared.txt", "base\n", "base");
		const tree = join(dirname(env.root), "feature");
		await env.gitCli(env.root, "worktree", "add", "-b", "feature", tree);
		await env.commit(tree, "shared.txt", "feature\n", "feature edit");
		await env.commit(env.root, "unrelated.txt", "a\nb\nc\n", "unrelated main");
		await env.commit(env.root, "shared.txt", "main\n", "conflicting main");

		const rebased = await env.git.rebase(tree, "main");
		expect(rebased.code).not.toBe(0);

		const during = await env.git.diff("main", "feature", tree);
		expect(during).not.toBeNull();
		expect(during?.text).not.toContain("unrelated.txt");
		expect(during?.text).toContain("shared.txt");
	});

	it("names every path a branch and its worktree touch, a rename as both its paths", async () => {
		await env.commit(env.root, "old name.txt", "kept\n", "add old");
		const tree = join(dirname(env.root), "feature");
		await env.gitCli(env.root, "worktree", "add", "-b", "feature", tree);
		await env.commit(tree, "committed.txt", "c\n", "commit one");
		await env.gitCli(tree, "mv", "old name.txt", "new name.txt");
		await env.fs.write(join(tree, "README.md"), "edited\n");
		await env.fs.mkdir(join(tree, "dir"));
		await env.fs.write(join(tree, "dir/fresh.txt"), "fresh\n");

		expect(await env.git.changedFiles("main", "feature", tree)).toEqual([
			"README.md",
			"committed.txt",
			"dir/fresh.txt",
			"new name.txt",
			"old name.txt",
		]);
		expect(await env.git.changedFiles("main", "feature", null)).toEqual([
			"committed.txt",
		]);
		await env.gitCli(env.root, "worktree", "remove", "--force", tree);
		expect(await env.git.changedFiles("main", "feature", tree)).toEqual([
			"committed.txt",
		]);
	});
});
