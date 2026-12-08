import { describe, expect, it } from "bun:test";
import { Testing } from "@splates/server/testing";
import { splates } from "./splates";

describe("splates task --group", () => {
	it("stores --group on closesOn via task add and task update, and refuses --group without --closes-on", async () => {
		await using testing = await Testing.open();
		testing.ps.cd(testing.root);
		testing.proc.env.SPLATES_CONVERSATION = "agent";
		const deps = {
			log: testing.log,
			fs: testing.fs,
			ps: testing.ps,
			assets: testing.assets,
			secrets: testing.secrets,
		};

		await splates.run(deps, [
			"task",
			"add",
			"wait for pass",
			"--slug",
			"wait-pass",
			"--closes-on",
			"trial.passed",
			"--group",
			"trial-1",
		]);
		expect(testing.out()).toContain("added task 1");
		expect((await testing.tasks.find(1)).state.closesOn).toMatchObject({
			signal: "trial.passed",
			group: "trial-1",
		});

		testing.log.clear();
		await splates.run(deps, [
			"task",
			"add",
			"missing closes-on",
			"Detail text.",
			"--slug",
			"missing-closes",
			"--group",
			"trial-1",
		]);
		expect(testing.out()).toContain('"reason":"usage"');
		expect((await testing.tasks.all()).map((each) => each.id)).toEqual([1]);

		await splates.run(deps, [
			"task",
			"update",
			"1",
			"--closes-on",
			"trial.failed",
			"--group",
			"trial-2",
		]);
		expect((await testing.tasks.find(1)).state.closesOn).toMatchObject({
			signal: "trial.failed",
			group: "trial-2",
		});

		testing.log.clear();
		await splates.run(deps, ["task", "update", "1", "--group", "trial-3"]);
		expect(testing.out()).toContain('"reason":"usage"');
	});
});
