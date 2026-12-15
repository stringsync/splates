import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFs } from "core/system";
import { FakePs } from "core/system/testing";
import { DecisionsStore } from "../decisions";
import { SqliteStorage } from "../storage";
import { Finished } from "./finished";

describe("Finished decision capture", () => {
	const dirs: string[] = [];
	const openResources: { dispose(): void }[] = [];

	afterEach(async () => {
		for (const resource of openResources.splice(0)) {
			resource.dispose();
		}
		for (const dir of dirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("records Decision bullets from finished task plans into the permanent DecisionsStore", async () => {
		const dir = await realpath(
			await mkdtemp(join(tmpdir(), "splates-finished-decisions-")),
		);
		dirs.push(dir);
		const fs = new NodeFs();
		const storage = SqliteStorage.open(join(dir, "state.db"), {
			fs,
			ps: new FakePs(),
			synchronous: "OFF",
		});
		const decisions = new DecisionsStore(join(dir, "decisions.db"));
		openResources.push(storage, decisions);

		const finished = new Finished(storage, fs, 50, {
			mediaDir: join(dir, "finished-media"),
			archiveDir: join(dir, "archive", "finished"),
			decisions,
			project: "/repos/mono",
		});

		await finished.record({
			id: 42,
			task: "composer-chips",
			subject: "Use inline composer chips",
			ended: "merged",
			reason: null,
			base: "main",
			commit: "abc123",
			startedAt: "2026-12-14T08:00:00.000Z",
			endedAt: "2026-12-14T09:00:00.000Z",
			conversation: "conv-42",
			took: [],
			plan: [
				"# composer-chips",
				"",
				"## After",
				"Use inline chips instead of a top tray.",
				"",
				"## Timeline",
				"- Decision: **Keep composer forehead flat.** Put media chips inline inside the text box.",
			].join("\n"),
		});

		const hits = decisions.search("composer forehead", {
			project: "/repos/mono",
		});
		expect(hits).toHaveLength(1);
		expect(hits[0]?.decision.task).toBe("composer-chips");
		expect(hits[0]?.decision.userAnswer).toContain("Put media chips inline");
	});
});
