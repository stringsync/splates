import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Testing } from "../testing";
import { AutomationCheckouts } from "./automation-checkouts";

describe("AutomationCheckouts", () => {
	let env: Testing;

	beforeEach(async () => {
		env = await Testing.open();
	});

	afterEach(() => env.disposeAsync());

	function checkouts(
		postCheckout: string | null = "touch readied",
		remote: string | null = null,
	) {
		return new AutomationCheckouts(
			env.git,
			env.ps,
			env.config.worktreeRoot,
			postCheckout,
			{ branch: "main", remote },
		);
	}

	async function commit(file: string, text: string): Promise<string> {
		await writeFile(join(env.root, file), text);
		await env.gitCli(env.root, "add", file);
		await env.gitCli(env.root, "commit", "-qm", file);
		return (await env.gitCli(env.root, "rev-parse", "HEAD")).trim();
	}

	it("makes a readied detached checkout on trunk's tip, and removes it", async () => {
		const made = checkouts();
		const tip = await commit("a.txt", "one");
		const path = await made.ready("r1");
		expect(path).toBe(join(env.config.worktreeRoot, ".automations", "r1"));
		expect(await env.fs.exists(join(path, "readied"))).toBe(true);
		expect((await env.gitCli(path, "rev-parse", "HEAD")).trim()).toBe(tip);
		expect(
			(
				await env.gitCli(path, "symbolic-ref", "-q", "HEAD").catch(() => "")
			).trim(),
		).toBe("");
		expect(await made.names()).toEqual(["r1"]);
		await made.release("r1");
		expect(await env.fs.exists(path)).toBe(false);
		expect(await made.names()).toEqual([]);
		await made.release("r1");
	});

	it("keeps the main tree clean when a run changes tracked files in its checkout", async () => {
		await commit("tracked.txt", "as committed");
		const made = checkouts(null);
		const path = await made.ready("r1");
		await writeFile(join(path, "tracked.txt"), "changed by a hook");
		await writeFile(join(path, "new.txt"), "made by a hook");
		expect((await env.gitCli(env.root, "status", "--porcelain")).trim()).toBe(
			"",
		);
		await made.release("r1");
		expect((await env.gitCli(env.root, "status", "--porcelain")).trim()).toBe(
			"",
		);
	});

	it("starts on the remote's trunk when the project has one, not a lagging local branch", async () => {
		const ahead = await commit("ahead.txt", "landed");
		await env.gitCli(env.root, "update-ref", "refs/remotes/origin/main", ahead);
		await env.gitCli(env.root, "reset", "-q", "--hard", "HEAD~1");
		const path = await checkouts(null, "origin").ready("r1");
		expect((await env.gitCli(path, "rev-parse", "HEAD")).trim()).toBe(ahead);
	});

	it("falls back to the local branch when the remote's trunk is not known", async () => {
		const tip = (await env.gitCli(env.root, "rev-parse", "HEAD")).trim();
		const path = await checkouts(null, "origin").ready("r1");
		expect((await env.gitCli(path, "rev-parse", "HEAD")).trim()).toBe(tip);
	});

	it("fails to ready a checkout whose postCheckout fails, leaving none", async () => {
		const made = checkouts("exit 3");
		expect(made.ready("r1")).rejects.toThrow("exited 3");
		expect(await env.fs.exists(made.path("r1"))).toBe(false);
		expect(await made.names()).toEqual([]);
	});

	it("replaces a checkout a crash left behind", async () => {
		const made = checkouts(null);
		const path = await made.ready("r1");
		await writeFile(join(path, "left.txt"), "from the crashed run");
		await made.ready("r1");
		expect(await env.fs.exists(join(path, "left.txt"))).toBe(false);
	});

	it("removes a run's checkout once its work settles, passed or thrown", async () => {
		const made = checkouts(null);
		expect(
			await made.within("r1", async (path) => {
				await writeFile(join(path, "tracked.txt"), "dirtied");
				return "ran";
			}),
		).toBe("ran");
		expect(await made.names()).toEqual([]);
		const thrown = await made
			.within("r2", async () => {
				throw new Error("hook failed");
			})
			.catch((error: unknown) => error);
		expect(String(thrown)).toContain("hook failed");
		expect(await made.names()).toEqual([]);
	});

	it("sweeps the checkouts not kept", async () => {
		const made = checkouts(null);
		await made.ready("keep");
		await made.ready("drop");
		expect(await made.sweep(async (name) => name === "keep")).toEqual(["drop"]);
		expect((await made.names()).sort()).toEqual(["keep"]);
	});
});
