import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryLogger } from "core/log";
import { serve, view } from "core/ship";
import { stampSkill } from "core/skills";
import { FakePs } from "core/system/testing";
import { splatesShip } from "./ship";

test("splates ships to npm through its mirror, at the bump asked for", () => {
	const plan = view(splatesShip, { bump: "minor" });
	expect(plan.name).toBe("@stringsync/splates");
	expect(plan.bump).toBe("minor");
	expect(plan.dependencies).toEqual([]);
	expect(splatesShip.changelog).toBe("splates/changelog");
	expect(plan.steps.map((each) => each.id)).toEqual([
		"login",
		"test",
		"version",
		"workflow",
		"mirror",
		"first-publish",
		"trust",
		"publish",
		"tag",
		"stamp",
	]);
	expect(plan.steps.find((each) => each.id === "stamp")?.dependencies).toEqual([
		"tag",
	]);
});

test("the skill is stamped at the release's version, its body untouched", () => {
	const doc = "---\nname: splates\nversion: 2.0.11\n---\n\nversion: kept\n";
	expect(stampSkill(doc, "2.1.0")).toBe(
		"---\nname: splates\nversion: 2.1.0\n---\n\nversion: kept\n",
	);
});

test("a skill with no version to stamp is refused", () => {
	expect(() => stampSkill("---\nname: splates\n---\n", "2.1.0")).toThrow(
		'no "version:" line',
	);
});

test("splates counts unshipped commits since its newest release tag", async () => {
	const commands: string[] = [];
	const count = await splatesShip.unshipped?.({
		sh: async (command: string) => {
			commands.push(command);
			return "5\n";
		},
	});
	expect(count).toBe(5);
	expect(commands[0]).toContain("'refs/tags/@stringsync/splates@*'");
	expect(commands[0]).toContain(
		"'splates/packages/splates' 'splates/packages/server' 'splates/packages/web'",
	);
	expect(commands[0]).toContain("'core/packages/core'");
});

test("splates suggests a bump from pending changelog entries or falls back to unshipped commits", async () => {
	const root = await mkdtemp(join(tmpdir(), "splates-ship-suggest-"));
	const prev = process.cwd();
	try {
		const unreleased = join(root, "splates/changelog/unreleased");
		await mkdir(unreleased, { recursive: true });
		await writeFile(join(unreleased, ".gitkeep"), "");
		process.chdir(root);

		const emptyCommands: string[] = [];
		const none = await splatesShip.suggest?.({
			sh: async (command) => {
				emptyCommands.push(command);
				return "0\n";
			},
		});
		expect(none).toBeUndefined();
		expect(emptyCommands[0]).toContain("'refs/tags/@stringsync/splates@*'");

		const internal = await splatesShip.suggest?.({
			sh: async () => "3\n",
		});
		expect(internal).toMatchObject({
			bump: "patch",
			reason: "internal changes only",
			entries: [],
		});

		await writeFile(
			join(unreleased, "add-changelogs.md"),
			"---\nbump: minor\ncategory: added\n---\nSuggest next version from unreleased changelog entries.\n",
		);
		const suggested = await splatesShip.suggest?.({
			sh: async () => "0\n",
		});
		expect(suggested?.bump).toBe("minor");
		expect(suggested?.reason).toBe("1 added");
		expect(suggested?.entries).toHaveLength(1);
		expect(suggested?.notes).toContain(
			"Suggest next version from unreleased changelog entries.",
		);
	} finally {
		process.chdir(prev);
		await rm(root, { recursive: true, force: true });
	}
});

test("splates serves bounded changelog queries against its changelog directory", async () => {
	const root = await mkdtemp(join(tmpdir(), "splates-ship-changelog-"));
	try {
		await mkdir(join(root, "splates/changelog/unreleased"), {
			recursive: true,
		});
		await mkdir(join(root, "splates/changelog/releases"), { recursive: true });
		await mkdir(join(root, "splates/changelog/internal"), { recursive: true });
		await writeFile(
			join(root, "splates/changelog/unreleased/add-suggest.md"),
			"---\nbump: minor\ncategory: added\n---\nAdd changelog bump suggestions.\n",
		);
		await writeFile(
			join(root, "splates/changelog/releases/2.1.0.md"),
			"## 2.1.0 (2026-12-01)\n\n### Fixed\n\n- Keep merge output tidy.\n",
		);
		await writeFile(
			join(root, "splates/changelog/internal/2.1.1.md"),
			"## 2.1.1 (2026-12-02)\n\n- Refactor release wiring (abc1234)\n",
		);

		const recentLog = new MemoryLogger();
		await serve(splatesShip, ["changelog"], {
			log: recentLog,
			ps: new FakePs(),
			root,
		});
		const recent = recentLog.entries.map((entry) => entry.message).join("\n");
		expect(recent).toContain("## Unreleased (suggested: minor, 1 added)");
		expect(recent).toContain("## 2.1.0 (2026-12-01)");

		const listLog = new MemoryLogger();
		await serve(splatesShip, ["changelog", "--list"], {
			log: listLog,
			ps: new FakePs(),
			root,
		});
		expect(listLog.entries.map((entry) => entry.message).join("\n")).toContain(
			"2.1.0  2026-12-01  1 fixed",
		);

		const internalLog = new MemoryLogger();
		await serve(splatesShip, ["changelog", "--internal", "--json"], {
			log: internalLog,
			ps: new FakePs(),
			root,
		});
		const parsed = JSON.parse(String(internalLog.entries[0]?.message ?? "{}"));
		expect(parsed.kind).toBe("internal");
		expect(parsed.releases).toEqual([
			expect.objectContaining({ version: "2.1.1" }),
		]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
