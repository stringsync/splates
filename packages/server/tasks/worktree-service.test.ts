import { beforeEach, describe, expect, it } from "bun:test";
import type { Resource } from "core/disposable";
import type {
	Fs,
	MkdirOptions,
	ReadStreamOptions,
	RmOptions,
	StatResult,
	WatchOptions,
} from "core/system";
import { FakeFs } from "core/system/testing";
import type { Config } from "../config";
import { Git } from "../git";
import { FakeGitPs } from "../testing";
import { WorktreeService } from "./worktree-service";

describe("WorktreeService", () => {
	const SPLATES_DIR = "/repo/.git/splates";
	let ps: FakeGitPs;
	let config: Config;

	beforeEach(() => {
		ps = new FakeGitPs();
		config = {
			trunk: "main",
			remote: null,
			worktreeRoot: "/repo-splates",
			postCheckout: null,
			postRewrite: null,
			preMerge: "true",
			preLock: null,
			preMergeTimeoutMs: 3 * 60 * 1000,
			ship: null,

			afterBump: null,
			ships: [],
			rigs: [],
			on: {},
			autoAllowBusyRuns: false,
			leaseStalenessMs: 90_000,
			mergeRetryCount: 2,
			mergeConflictCount: 3,
			removedCapacity: 50,
			finishedCapacity: 500,
			finishedRetentionMs: 30 * 24 * 60 * 60 * 1000,
			finishedMediaRetentionMs: 14 * 24 * 60 * 60 * 1000,
			finishedMediaCapacity: 500 * 1024 * 1024,
			maxUploadBytes: 2 * 1024 * 1024 * 1024,
			mediaCapacity: 5 * 1024 * 1024 * 1024,
			mediaRetentionMs: 14 * 24 * 60 * 60 * 1000,
			logCapacity: 200,
			taskStalenessMs: 30 * 24 * 60 * 60 * 1000,
			attachmentCapacity: 100 * 1024 * 1024,
			artifactFileCapacity: 50 * 1024 * 1024,
			artifactConversationCapacity: 250 * 1024 * 1024,
			artifactProjectCapacity: 2 * 1024 * 1024 * 1024,
			vet: "vet",
			tunnel: null,
			platform: null,
			replica: null,
			dictationWords: [],
			projects: null,
			shared: [],
			overlapIgnore: [],
			rec: null,
			signals: {},
		};
	});

	const git = (fs: Fs) => new Git("/repo", { ps: ps, fs: fs });

	it("lands a record by rename, never by writing in place", async () => {
		const fs = new RecordingFs(new FakeFs());
		const worktrees = new WorktreeService(git(fs), config, SPLATES_DIR, {
			fs: fs,
			ps: ps,
		});

		await (await worktrees.find("alpha")).save();

		const path = `${SPLATES_DIR}/tasks/1.md`;
		const writes = fs.ops.filter((op) => op.includes(path));
		expect(writes).toEqual([
			expect.stringMatching(/^write .*\/1\.md\.[\w-]+\.tmp$/),
			expect.stringMatching(/^rename .*\.tmp -> .*\/1\.md$/),
		]);
		expect((await worktrees.find("alpha")).state).toMatchObject({
			task: "alpha",
		});
	});

	it("leaves the previous record readable when a write dies partway", async () => {
		const fs = new CrashingFs();
		const worktrees = new WorktreeService(git(fs), config, SPLATES_DIR, {
			fs: fs,
			ps: ps,
		});
		const saved = await (await worktrees.find("alpha")).save({
			mergeAttempts: 1,
		});

		fs.crash = true;
		expect(saved.save({ mergeAttempts: 2 })).rejects.toThrow("boom");

		// The truncated bytes went to the temp path; the record itself never moved.
		expect((await worktrees.find("alpha")).state).toMatchObject({
			mergeAttempts: 1,
		});
	});

	it("passes over a record that will not parse", async () => {
		const fs = new FakeFs();
		ps.exit(1); // every spawn now fails, so git reports no such branch
		const worktrees = new WorktreeService(git(fs), config, SPLATES_DIR, {
			fs: fs,
			ps: ps,
		});
		await fs.write(`${SPLATES_DIR}/tasks/1.md`, "---\n{not json\n---\n");

		expect(await worktrees.list()).toEqual([]);
		expect((await worktrees.find("missing")).status).toBe("absent");
	});

	it("drops the oldest removed names when the memory is full", async () => {
		const fs = new FakeFs();
		config.removedCapacity = 2;
		const worktrees = new WorktreeService(git(fs), config, SPLATES_DIR, {
			fs: fs,
			ps: ps,
		});
		const removed = `${SPLATES_DIR}/removed`;
		await worktrees.init();

		// Seeded with distinct timestamps, since four discards in the same
		// millisecond would have nothing to order them by.
		await fs.write(`${removed}/oldest`, "2026-01-01T00:00:00.000Z\n");
		await fs.write(`${removed}/middle`, "2026-02-01T00:00:00.000Z\n");
		await fs.write(`${removed}/newest`, "2026-03-01T00:00:00.000Z\n");

		await worktrees.discard(await worktrees.find("alpha"), "removed");

		expect((await fs.readdir(removed)).sort()).toEqual(["alpha", "newest"]);
	});

	it("keeps as many finished tasks as the config says", async () => {
		const fs = new FakeFs();
		config.finishedCapacity = 1;
		const worktrees = new WorktreeService(git(fs), config, SPLATES_DIR, {
			fs: fs,
			ps: ps,
		});
		const ended = (id: number) => ({
			id,
			task: `task-${id}`,
			subject: "",
			ended: "merged" as const,
			reason: null,
			base: "main",
			commit: null,
			startedAt: "2026-10-01T00:00:00.000Z",
			endedAt: `2026-10-0${id}T00:00:00.000Z`,
			conversation: null,
			took: [],
			plan: "",
		});
		await worktrees.finished.record(ended(1));
		await worktrees.finished.record(ended(2));

		expect((await worktrees.finished.list()).map((each) => each.id)).toEqual([
			2,
		]);
	});
});

/** Records every filesystem call so the write path can be asserted on. */
class RecordingFs implements Fs {
	readonly ops: string[] = [];

	constructor(private readonly inner: Fs) {}

	exists(path: string): Promise<boolean> {
		return this.inner.exists(path);
	}
	mkdir(path: string, opts?: MkdirOptions): Promise<void> {
		return this.inner.mkdir(path, opts);
	}
	read(path: string): Promise<string> {
		return this.inner.read(path);
	}
	write(path: string, data: string): Promise<void> {
		this.ops.push(`write ${path}`);
		return this.inner.write(path, data);
	}
	append(path: string, data: string): Promise<void> {
		this.ops.push(`append ${path}`);
		return this.inner.append(path, data);
	}
	readBytes(path: string): Promise<Uint8Array> {
		return this.inner.readBytes(path);
	}
	readStream(
		path: string,
		opts?: ReadStreamOptions,
	): ReadableStream<Uint8Array> {
		return this.inner.readStream(path, opts);
	}
	writeBytes(path: string, data: Uint8Array): Promise<void> {
		this.ops.push(`writeBytes ${path}`);
		return this.inner.writeBytes(path, data);
	}
	appendBytes(path: string, data: Uint8Array): Promise<void> {
		this.ops.push(`appendBytes ${path}`);
		return this.inner.appendBytes(path, data);
	}
	rename(from: string, to: string): Promise<void> {
		this.ops.push(`rename ${from} -> ${to}`);
		return this.inner.rename(from, to);
	}
	readdir(path: string): Promise<string[]> {
		return this.inner.readdir(path);
	}
	stat(path: string): Promise<StatResult> {
		return this.inner.stat(path);
	}
	rm(path: string, opts?: RmOptions): Promise<void> {
		return this.inner.rm(path, opts);
	}
	chmod(path: string, mode: number): Promise<void> {
		return this.inner.chmod(path, mode);
	}
	isSymlink(path: string): Promise<boolean> {
		return this.inner.isSymlink(path);
	}
	watch(
		path: string,
		onChange: (changed: string) => void,
		opts?: WatchOptions,
	): Resource {
		return this.inner.watch(path, onChange, opts);
	}
}

/** Dies halfway through a write, leaving a truncated file behind. */
class CrashingFs extends FakeFs {
	crash = false;

	override async write(path: string, data: string): Promise<void> {
		if (!this.crash) {
			return super.write(path, data);
		}
		await super.write(path, data.slice(0, data.length / 2));
		throw new Error("boom");
	}
}
