import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodePs } from "core/system";
import { SourceCheckout } from "./source-checkout";

describe("SourceCheckout.version", () => {
	it("returns the highest @stringsync/splates@* tag merged into HEAD, preferring it over v* tags", async () => {
		await withRepo(async (dir, ps) => {
			await commitFile(ps, dir, "a.txt", "one\n");
			await git(ps, dir, ["tag", "@stringsync/splates@2.9.0"]);
			await git(ps, dir, ["tag", "v9.9.9"]);

			await commitFile(ps, dir, "b.txt", "two\n");
			await git(ps, dir, ["tag", "@stringsync/splates@2.10.0"]);
			await git(ps, dir, ["tag", "@stringsync/splates@2.11.0-beta.1"]);

			// Tag on an unmerged branch must not be reported for HEAD.
			await git(ps, dir, ["checkout", "-b", "other"]);
			await commitFile(ps, dir, "c.txt", "three\n");
			await git(ps, dir, ["tag", "@stringsync/splates@2.12.0"]);
			await git(ps, dir, ["checkout", "main"]);

			// Commits past the latest tag still report that release tag cleanly.
			await commitFile(ps, dir, "d.txt", "four\n");

			const checkout = new SourceCheckout(ps, [dir]);
			expect(await checkout.version()).toBe("2.10.0");
		});
	});

	it("falls back to v* tags on a mirror checkout without @stringsync/splates@* tags", async () => {
		await withRepo(async (dir, ps) => {
			await commitFile(ps, dir, "a.txt", "one\n");
			await git(ps, dir, ["tag", "v2.9.0"]);
			await commitFile(ps, dir, "b.txt", "two\n");
			await git(ps, dir, ["tag", "v2.10.0"]);
			await git(ps, dir, ["tag", "vnot-a-semver"]);

			const checkout = new SourceCheckout(ps, [dir]);
			expect(await checkout.version()).toBe("2.10.0");
		});
	});

	it("returns null outside a tracked checkout (such as an npm install inside a git repo)", async () => {
		await withRepo(async (dir, ps) => {
			await commitFile(ps, dir, "a.txt", "one\n");
			await git(ps, dir, ["tag", "v5.0.0"]);

			// A gitignored subdirectory has no tracked commits, mirroring node_modules/.
			await writeFile(join(dir, ".gitignore"), "node_modules/\n");
			await git(ps, dir, ["add", ".gitignore"]);
			await git(ps, dir, ["commit", "-m", "ignore node_modules"]);
			const pkg = join(dir, "node_modules", "@stringsync", "splates");
			await ps.spawnCapture(["mkdir", "-p", pkg]);
			await writeFile(join(pkg, "index.js"), "");

			const checkout = new SourceCheckout(ps, [pkg]);
			expect(await checkout.version()).toBeNull();
		});
	});

	it("returns null when a checkout has no release tags", async () => {
		await withRepo(async (dir, ps) => {
			await commitFile(ps, dir, "a.txt", "one\n");

			const checkout = new SourceCheckout(ps, [dir]);
			expect(await checkout.version()).toBeNull();
		});
	});
});

async function withRepo(
	body: (dir: string, ps: NodePs) => Promise<void>,
): Promise<void> {
	const ps = new NodePs();
	const dir = await mkdtemp(join(tmpdir(), "splates-source-checkout-"));
	try {
		await git(ps, dir, ["init", "-b", "main"]);
		await git(ps, dir, ["config", "user.email", "test@example.com"]);
		await git(ps, dir, ["config", "user.name", "Test"]);
		await body(dir, ps);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function git(ps: NodePs, dir: string, args: string[]): Promise<void> {
	const result = await ps.spawnCapture(["git", "-C", dir, ...args]);
	if (result.exitCode !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	}
}

async function commitFile(
	ps: NodePs,
	dir: string,
	name: string,
	content: string,
): Promise<void> {
	await writeFile(join(dir, name), content);
	await git(ps, dir, ["add", name]);
	await git(ps, dir, ["commit", "-m", `add ${name}`]);
}
