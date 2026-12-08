import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { HookStore } from "@splates/server/hooks";
import { Testing } from "@splates/server/testing";
import { splates } from "./splates";

describe("splates hook signal lifecycle flags", () => {
	let env: Testing;
	let deps: Parameters<typeof splates.run>[0];

	beforeEach(async () => {
		env = await Testing.open();
		env.ps.cd(env.root);
		delete env.proc.env.SPLATES_CONVERSATION;
		deps = {
			log: env.log,
			fs: env.fs,
			ps: env.ps,
			assets: env.assets,
			secrets: env.secrets,
			fetch: Object.assign(async () => Response.json({}), {
				preconnect: () => {},
			}),
		};
	});

	afterEach(() => env.disposeAsync());

	it("defaults --signal hooks to once: true in an agent conversation unless --recurring is passed", async () => {
		env.proc.env.SPLATES_CONVERSATION = "conv-agent";

		await splates.run(deps, [
			"hook",
			"add",
			"--signal",
			"demo.ready",
			"--run",
			"echo ok",
		]);
		await splates.run(deps, [
			"hook",
			"add",
			"--signal",
			"demo.recurring",
			"--recurring",
			"--run",
			"echo ok",
		]);

		const hooks = await new HookStore(env.storage).read();
		expect(hooks[0]?.once).toBe(true);
		expect(hooks[1]).not.toHaveProperty("once");
	});

	it("keeps non-agent CLI --signal hooks recurring unless --once is passed, and accepts --expires", async () => {
		await splates.run(deps, [
			"hook",
			"add",
			"--signal",
			"demo.cli",
			"--run",
			"echo ok",
		]);
		await splates.run(deps, [
			"hook",
			"add",
			"--signal",
			"demo.once",
			"--once",
			"--expires",
			"2h",
			"--run",
			"echo ok",
		]);

		const hooks = await new HookStore(env.storage).read();
		expect(hooks[0]).not.toHaveProperty("once");
		expect(hooks[1]?.once).toBe(true);
		expect(hooks[1]?.expiresAt).toEqual(expect.any(String));
	});

	it("refuses conflicting --once + --recurring or non-signal triggers with --once or --expires", async () => {
		await splates.run(deps, [
			"hook",
			"add",
			"--signal",
			"demo.bad",
			"--once",
			"--recurring",
			"--run",
			"echo ok",
		]);
		expect(env.out()).toContain("not both");

		await splates.run(deps, [
			"hook",
			"add",
			"--every",
			"1h",
			"--once",
			"--run",
			"echo ok",
		]);
		expect(env.out()).toContain("apply only to --signal hooks");

		await splates.run(deps, [
			"hook",
			"add",
			"task.done",
			"--expires",
			"2h",
			"--run",
			"echo ok",
		]);
		expect(env.out()).toContain("apply only to --signal hooks");
		expect(await new HookStore(env.storage).read()).toEqual([]);
	});

	it("edits once, recurring, and expires on an existing signal hook", async () => {
		await splates.run(deps, [
			"hook",
			"add",
			"--signal",
			"demo.edit",
			"--run",
			"echo ok",
		]);
		await splates.run(deps, ["hook", "edit", "1", "--once", "--expires", "2h"]);
		const afterOnce = (await new HookStore(env.storage).read())[0];
		expect(afterOnce?.once).toBe(true);
		expect(afterOnce?.expiresAt).toEqual(expect.any(String));

		await splates.run(deps, [
			"hook",
			"edit",
			"1",
			"--recurring",
			"--expires",
			"none",
		]);
		const afterClear = (await new HookStore(env.storage).read())[0];
		expect(afterClear).not.toHaveProperty("once");
		expect(afterClear).not.toHaveProperty("expiresAt");
	});
});
