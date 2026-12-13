import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFs } from "core/system";
import { FakeFs } from "core/system/testing";
import { WorkflowLoader } from "./index";

describe("WorkflowLoader", () => {
	it("discovers templates, loads steps/*.md, discovers scripts and assets, and updates content hash on changes", async () => {
		const fs = new FakeFs();
		const root = "/repo";
		await fs.mkdir(`${root}/.agents/workflows/deploy/steps`, {
			recursive: true,
		});
		await fs.mkdir(`${root}/.agents/workflows/deploy/scripts`, {
			recursive: true,
		});
		await fs.mkdir(`${root}/.agents/workflows/deploy/assets`, {
			recursive: true,
		});
		await fs.write(
			`${root}/.agents/workflows/deploy/WORKFLOW.md`,
			[
				"---",
				"name: deploy",
				"description: Deploy service cleanly",
				"group: core",
				"paths: [core/**]",
				"---",
				"1. [Preflight](steps/preflight.md)",
				"2. Confirm rollout (external)",
			].join("\n"),
		);
		await fs.write(
			`${root}/.agents/workflows/deploy/steps/preflight.md`,
			"# Preflight\nRun health checks before deploy.",
		);
		await fs.write(
			`${root}/.agents/workflows/deploy/scripts/check.sh`,
			"#!/bin/sh\necho ok\n",
		);
		await fs.write(
			`${root}/.agents/workflows/deploy/assets/diagram.txt`,
			"a -> b",
		);

		const loader = new WorkflowLoader({ fs, root });
		const discovered = await loader.discover();
		expect(discovered).toHaveLength(1);
		const [first] = discovered;
		if (first === undefined) {
			throw new Error("expected discovered workflow");
		}
		expect(first.name).toBe("deploy");
		expect(first.group).toBe("core");
		expect(first.steps[0]?.body).toBe(
			"# Preflight\nRun health checks before deploy.",
		);
		expect(first.scripts).toEqual(["scripts/check.sh"]);
		expect(first.assets).toEqual(["assets/diagram.txt"]);

		await fs.write(
			`${root}/.agents/workflows/deploy/steps/preflight.md`,
			"# Preflight\nRun health checks AND inspect logs.",
		);
		const reloaded = await loader.load("deploy");
		expect(reloaded?.hash).not.toBe(first.hash);
		expect(await loader.catalog()).toEqual([
			{
				name: "deploy",
				description: "Deploy service cleanly",
				paths: ["core/**"],
				group: "core",
			},
		]);
	});

	it("follows symlinked per-project workflow directories under .agents/workflows/", async () => {
		const dir = mkdtempSync(join(tmpdir(), "splates-wf-symlink-"));
		try {
			const fs = new NodeFs();
			await fs.mkdir(`${dir}/encore/workflows/episode-cut/steps`, {
				recursive: true,
			});
			await fs.write(
				`${dir}/encore/workflows/episode-cut/WORKFLOW.md`,
				[
					"---",
					"name: episode-cut",
					"description: Cut an episode from script to export",
					"group: encore",
					"---",
					"1. [Rough cut](steps/rough.md)",
				].join("\n"),
			);
			await fs.write(
				`${dir}/encore/workflows/episode-cut/steps/rough.md`,
				"Assemble the rough cut timeline.",
			);
			await fs.mkdir(`${dir}/.agents/workflows`, { recursive: true });
			symlinkSync(
				`${dir}/encore/workflows/episode-cut`,
				`${dir}/.agents/workflows/episode-cut`,
			);

			const loader = new WorkflowLoader({ fs, root: dir });
			const templates = await loader.discover();
			expect(templates.map((template) => template.name)).toEqual([
				"episode-cut",
			]);
			expect(templates[0]?.steps[0]?.body).toBe(
				"Assemble the rough cut timeline.",
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("rejects step links that attempt path traversal outside the workflow directory", async () => {
		const fs = new FakeFs();
		const root = "/repo";
		await fs.mkdir(`${root}/.agents/workflows/bad`, { recursive: true });
		await fs.write(
			`${root}/.agents/workflows/bad/WORKFLOW.md`,
			"---\ndescription: Bad\n---\n1. [Escape](../../secret.md)\n",
		);
		const loader = new WorkflowLoader({ fs, root });
		let error: unknown;
		try {
			await loader.load("bad");
		} catch (caught) {
			error = caught;
		}
		expect(String(error)).toContain("cannot escape its directory");
	});
});
