import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryLogger } from "core/log";
import { NodeFs } from "core/system";
import { FakePs } from "core/system/testing";
import { Duration, SystemTimer, SystemWallClock } from "core/time";
import { Replicator } from "../replica";
import { DirReplica } from "../replica/testing";
import { SqliteStorage } from "../storage";
import { Finished, type FinishedPlan } from "./finished";

const DAY = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;

describe("Finished retention and archiving", () => {
	const dirs: string[] = [];
	const openStorages: SqliteStorage[] = [];

	afterEach(async () => {
		for (const storage of openStorages.splice(0)) {
			storage.dispose();
		}
		for (const dir of dirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	async function makeEnv() {
		const dir = await realpath(
			await mkdtemp(join(tmpdir(), "splates-finished-retention-")),
		);
		dirs.push(dir);
		const fs = new NodeFs();
		const dbPath = join(dir, "state.db");
		const storage = SqliteStorage.open(dbPath, {
			fs,
			ps: new FakePs(),
			synchronous: "OFF",
		});
		openStorages.push(storage);
		return {
			dir,
			dbPath,
			fs,
			storage,
			mediaDir: join(dir, "finished-media"),
			archiveDir: join(dir, "archive", "finished"),
		};
	}

	it("stores new finished screenshots only on local disk and never inside state.db", async () => {
		const env = await makeEnv();
		const shot = join(env.dir, "held.png");
		await env.fs.writeBytes(shot, new Uint8Array([1, 2, 3, 4]));
		const finished = new Finished(env.storage, env.fs, 500, {
			mediaDir: env.mediaDir,
			archiveDir: env.archiveDir,
		});

		await finished.record(
			ended(1, "2026-12-01T12:00:00.000Z", { plan: `![shot](${shot})` }),
			(path) => path === shot,
		);

		const [entry] = await finished.list();
		expect(entry).toBeDefined();
		const keys = await env.storage.keys("finished");
		expect(keys).toEqual([`finished/${entry?.key}.md`]);
		const localCopy = join(env.mediaDir, entry?.key ?? "", "held.png");
		expect(await env.fs.readBytes(localCopy)).toEqual(
			new Uint8Array([1, 2, 3, 4]),
		);
		expect(finished.owns(localCopy)).toBe(true);
	});

	it("archives finished plans older than the retention window and still resolves them by key and task name", async () => {
		const env = await makeEnv();
		const now = Date.parse("2026-12-01T12:00:00.000Z");
		const finished = new Finished(env.storage, env.fs, 500, {
			mediaDir: env.mediaDir,
			archiveDir: env.archiveDir,
			planRetentionMs: 30 * DAY,
			now: () => now,
		});
		await finished.record(ended(1, "2026-10-15T12:00:00.000Z"));
		await finished.record(ended(2, "2026-11-05T12:00:00.000Z"));
		expect((await finished.list()).map((each) => each.id)).toEqual([2, 1]);

		const result = await finished.sweep({ now });

		expect(result.archivedPlans).toBe(1);
		expect((await finished.list()).map((each) => each.id)).toEqual([2]);
		const oldKey = `1-${Date.parse("2026-10-15T12:00:00.000Z")}`;
		expect(await env.storage.keys("finished")).toEqual([
			`finished/2-${Date.parse("2026-11-05T12:00:00.000Z")}.md`,
		]);
		expect(await env.fs.exists(join(env.archiveDir, `${oldKey}.md`))).toBe(
			true,
		);
		expect((await finished.read(oldKey))?.task).toBe("task-1");
		expect((await finished.findByTask("task-1"))?.commit).toBe("abc1234");

		// Even if index.jsonl is missing, findByTask still finds the archived .md file.
		await env.fs.rm(join(env.archiveDir, "index.jsonl"), { force: true });
		expect((await finished.findByTask("task-1"))?.key).toBe(oldKey);
	});

	it("prunes local finished media past age and byte budgets, oldest first", async () => {
		const env = await makeEnv();
		const now = Date.parse("2026-12-01T12:00:00.000Z");
		const finished = new Finished(env.storage, env.fs, 500, {
			mediaDir: env.mediaDir,
			archiveDir: env.archiveDir,
			mediaRetentionMs: 14 * DAY,
			mediaCapacity: 150,
			now: () => now,
		});
		const file = join(env.dir, "shot.png");
		await env.fs.writeBytes(file, new Uint8Array(100));

		// Task 1: 20 days old (pruned by age).
		await finished.record(
			ended(1, "2026-11-11T12:00:00.000Z", { plan: `![a](${file})` }),
			(path) => path === file,
		);
		// Task 2: 5 days old (100 bytes).
		await finished.record(
			ended(2, "2026-11-26T12:00:00.000Z", { plan: `![a](${file})` }),
			(path) => path === file,
		);
		// Task 3: 1 day old (100 bytes -> pushes total to 200 > 150, pruning task 2).
		await finished.record(
			ended(3, "2026-11-30T12:00:00.000Z", { plan: `![a](${file})` }),
			(path) => path === file,
		);

		const key1 = `1-${Date.parse("2026-11-11T12:00:00.000Z")}`;
		const key2 = `2-${Date.parse("2026-11-26T12:00:00.000Z")}`;
		const key3 = `3-${Date.parse("2026-11-30T12:00:00.000Z")}`;
		expect(await env.fs.exists(join(env.mediaDir, key1, "shot.png"))).toBe(
			false,
		);
		expect(await env.fs.exists(join(env.mediaDir, key2, "shot.png"))).toBe(
			false,
		);
		expect(await env.fs.exists(join(env.mediaDir, key3, "shot.png"))).toBe(
			true,
		);
	});

	it("migrates legacy media blobs out of state.db, resolves legacy paths, compacts the database, and mirrors deletions to the replica", async () => {
		const env = await makeEnv();
		const now = Date.parse("2026-12-01T12:00:00.000Z");
		const recentKey = `10-${Date.parse("2026-11-29T12:00:00.000Z")}`;
		const expiredKey = `11-${Date.parse("2026-10-01T12:00:00.000Z")}`;
		const bigBlob = new Uint8Array(6 * MB);
		bigBlob.fill(7);

		// Seed legacy layout: finished plans + large media blobs directly inside kv.
		const legacyFinished = new Finished(env.storage, env.fs, 500);
		await legacyFinished.record(ended(10, "2026-11-29T12:00:00.000Z"));
		await legacyFinished.record(ended(11, "2026-10-01T12:00:00.000Z"));
		await env.storage
			.collection(`finished/${recentKey}`)
			.writeBytes("after.png", bigBlob);
		await env.storage.materialize(`finished/${recentKey}/after.png`);
		await env.storage
			.collection(`finished/${expiredKey}`)
			.writeBytes("old.png", bigBlob);
		await env.storage.materialize(`finished/${expiredKey}/old.png`);

		const replica = new DirReplica(join(env.dir, "replica"), env.fs);
		const replicator = new Replicator({
			storage: env.storage,
			replica,
			timer: new SystemTimer(),
			clock: new SystemWallClock(),
			log: new MemoryLogger(),
			host: "mac",
			batch: Duration.ms(10),
		});
		try {
			await replicator.start();
			const beforeReplicaKeys = (await replica.list("")).map(
				(item) => item.key,
			);
			expect(beforeReplicaKeys).toContain(
				`values/finished/${recentKey}/after.png`,
			);
			expect(beforeReplicaKeys).toContain(
				`values/finished/${expiredKey}/old.png`,
			);

			const sizeBefore = Bun.file(env.dbPath).size;
			const finished = new Finished(env.storage, env.fs, 500, {
				mediaDir: env.mediaDir,
				archiveDir: env.archiveDir,
				planRetentionMs: 30 * DAY,
				mediaRetentionMs: 14 * DAY,
				mediaCapacity: 50 * MB,
				now: () => now,
			});

			const swept = await finished.sweep({ now });
			await replicator.flush();

			expect(swept).toEqual({
				migratedMedia: 2,
				archivedPlans: 1,
				prunedMedia: 0,
				compacted: true,
			});
			// Database shrank substantially once the 12 MB of media blobs were removed.
			expect(sizeBefore).toBeGreaterThan(12 * MB);
			expect(Bun.file(env.dbPath).size).toBeLessThan(MB);

			// Recent media was moved to local mediaDir and legacy path still resolves to it.
			const migratedPath = join(env.mediaDir, recentKey, "after.png");
			const legacyPath = `${env.storage.locate("finished")}/${recentKey}/after.png`;
			expect(await env.fs.exists(migratedPath)).toBe(true);
			expect(await env.fs.exists(legacyPath)).toBe(false);
			expect(await finished.resolveMedia(legacyPath)).toBe(migratedPath);

			// Expired media was not copied to mediaDir, and expired plan was archived.
			expect(await env.fs.exists(join(env.mediaDir, expiredKey))).toBe(false);
			expect((await finished.findByTask("task-11"))?.key).toBe(expiredKey);

			// Replica mirrored deletions: media blobs and archived plan are gone, recent plan stays.
			const afterReplicaKeys = (await replica.list("")).map((item) => item.key);
			expect(afterReplicaKeys).toContain(`values/finished/${recentKey}.md`);
			expect(afterReplicaKeys).not.toContain(
				`values/finished/${recentKey}/after.png`,
			);
			expect(afterReplicaKeys).not.toContain(
				`values/finished/${expiredKey}/old.png`,
			);
			expect(afterReplicaKeys).not.toContain(
				`values/finished/${expiredKey}.md`,
			);
		} finally {
			replicator.dispose();
		}
	});
});

function ended(
	id: number,
	endedAt: string,
	more: Partial<FinishedPlan> = {},
): Omit<FinishedPlan, "key"> {
	return {
		id,
		task: `task-${id}`,
		subject: `do ${id}`,
		ended: "merged",
		reason: null,
		base: "main",
		commit: "abc1234",
		startedAt: "2026-10-01T00:00:00.000Z",
		endedAt,
		conversation: null,
		took: [],
		plan: `# task-${id}\n\n## Goal\n\ndo ${id}\n`,
		...more,
	};
}
