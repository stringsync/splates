import { expect, it } from "bun:test";
import { Testing } from "@splates/server/testing";
import { splates } from "./splates";

it("runs templates, prints fresh active-step Markdown, supports detours, loops, notes, link-task, and one-off promotion via CLI", async () => {
	await using testing = await Testing.open();
	testing.ps.cd(testing.root);
	testing.proc.env.SPLATES_CONVERSATION = "conv-owner";
	const deps = {
		log: testing.log,
		fs: testing.fs,
		ps: testing.ps,
		assets: testing.assets,
		secrets: testing.secrets,
	};

	await testing.fs.mkdir(`${testing.root}/.agents/workflows/release/steps`, {
		recursive: true,
	});
	await testing.fs.write(
		`${testing.root}/.agents/workflows/release/WORKFLOW.md`,
		[
			"---",
			"name: release",
			"description: Ship a release safely",
			"group: splates",
			"paths: [splates/**]",
			"---",
			"1. [Verify build](steps/verify.md) (loop)",
			"2. [Publish tag](steps/publish.md) (external)",
		].join("\n"),
	);
	await testing.fs.write(
		`${testing.root}/.agents/workflows/release/steps/verify.md`,
		"# Verify Build\nRun `bun test` and inspect output.",
	);
	await testing.fs.write(
		`${testing.root}/.agents/workflows/release/steps/publish.md`,
		"# Publish Tag\nConfirm release from Ships page.",
	);

	testing.log.clear();
	await splates.run(deps, ["workflow", "list"]);
	expect(testing.out()).toContain("release");
	expect(testing.out()).toContain("Ship a release safely");

	testing.log.clear();
	await splates.run(deps, ["workflow", "start", "release"]);
	const startOut = testing.out();
	expect(startOut).toContain("release [v1]");
	expect(startOut).toContain("# Verify Build");
	expect(startOut).toContain("Run `bun test` and inspect output.");

	testing.log.clear();
	await splates.run(deps, [
		"workflow",
		"next",
		"--note",
		"Fixed flake in round 1",
	]);
	const roundOut = testing.out();
	expect(roundOut).toContain("[round 2]");
	expect(roundOut).toContain("round 1: Fixed flake in round 1");
	expect(roundOut).toContain("# Verify Build");

	testing.log.clear();
	await splates.run(deps, [
		"workflow",
		"detour",
		"Quick lint check",
		"--step",
		"Run vet",
		"--step",
		"Confirm zero warnings",
	]);
	expect(testing.out()).toContain(
		"Active detour (Quick lint check) step 1/2: Run vet",
	);

	testing.log.clear();
	await splates.run(deps, ["workflow", "next", "--note", "vet clean"]);
	expect(testing.out()).toContain(
		"Active detour (Quick lint check) step 2/2: Confirm zero warnings",
	);

	testing.log.clear();
	await splates.run(deps, ["workflow", "next", "--note", "Zero warnings"]);
	const returnedOut = testing.out();
	expect(returnedOut).toContain("detour [x] Quick lint check - Zero warnings");
	expect(returnedOut).toContain("# Verify Build");

	testing.log.clear();
	await splates.run(deps, ["workflow", "current", "--json"]);
	const currentJson = JSON.parse(testing.out()) as { run: { id: string } };
	const runId = currentJson.run.id;

	// Child conversations must be able to link tasks without stealing the single-owner lease.
	testing.proc.env.SPLATES_CONVERSATION = "conv-child";
	testing.log.clear();
	await splates.run(deps, ["workflow", "link-task", runId, "fix-lint"]);
	expect(testing.out()).toContain("linked");

	testing.log.clear();
	await splates.run(deps, [
		"workflow",
		"next",
		runId,
		"--done",
		"--note",
		"unauthorized",
	]);
	expect(testing.out()).toContain('"reason":"conflict"');

	testing.proc.env.SPLATES_CONVERSATION = "conv-owner";
	testing.log.clear();
	await splates.run(deps, [
		"workflow",
		"next",
		runId,
		"--done",
		"--note",
		"Build green",
	]);
	const step2Out = testing.out();
	expect(step2Out).toContain(
		"[x] 1. Verify build (loop) [round 2] - Build green",
	);
	expect(step2Out).toContain("# Publish Tag");

	testing.log.clear();
	await splates.run(deps, [
		"workflow",
		"note",
		"release",
		"Always verify fresh build first",
		"--version",
		"1",
	]);
	expect(testing.out()).toContain("release@v1");

	testing.log.clear();
	await splates.run(deps, ["workflow", "show", "release"]);
	expect(testing.out()).toContain("Always verify fresh build first");

	testing.log.clear();
	await splates.run(deps, [
		"workflow",
		"start",
		"--title",
		"One-off cleanup",
		"--description",
		"Clean old flags",
		"--step",
		"Audit flags",
		"--step",
		"Delete dead flags",
		"--json",
	]);
	const oneOffId = (JSON.parse(testing.out()) as { run: { id: string } }).run
		.id;

	testing.log.clear();
	await splates.run(deps, ["workflow", "search", "cleanup", "--one-offs"]);
	expect(testing.out()).toContain(oneOffId);

	testing.log.clear();
	await splates.run(deps, ["workflow", "promote", oneOffId, "flag-cleanup"]);
	expect(testing.out()).toContain("promoted");
	expect(
		await testing.fs.exists(
			`${testing.root}/.agents/workflows/flag-cleanup/WORKFLOW.md`,
		),
	).toBe(true);
});
