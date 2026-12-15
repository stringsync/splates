import { basename, dirname } from "node:path";
import type { Fs } from "core/system";
import { SystemWallClock } from "core/time";
import {
	capturedFileName,
	findInlineMedia,
	readValidatedMedia,
	rewriteInlineMedia,
	validateMedia,
} from "../artifacts";
import { encodeTask } from "../board";
import { ARTIFACT_LIMITS } from "../config";
import {
	type DecisionRecorder,
	extractFinishedTaskDecisions,
} from "../decisions";
import type { Collection, Storage } from "../storage";
import {
	FINISHED_KEY,
	FINISHED_KEY_FILE,
	FINISHED_MEDIA_CAPACITY,
	FINISHED_MEDIA_RETENTION_MS,
	FINISHED_PLAN_RETENTION_MS,
	FinishedArchive,
	keyTimestamp,
	newestKeyFirst,
	parseFinishedPlan,
} from "./finished-archive";
import type { RemoveReason } from "./worktree";

/**
 * Keeps what a finished task did so the page and CLI can still show it: recent
 * `SPLATES.md` plans live in project storage, older plans archive to plain
 * files beside the database, and finished screenshots stay on local disk under
 * age and byte budgets so they never bloat the database or replica.
 */
export class Finished {
	private readonly records: Collection;
	private readonly archive: FinishedArchive;
	private readonly attachmentCapacity: number;
	private readonly planRetentionMs: number;
	private readonly mediaRetentionMs: number;
	private readonly mediaCapacity: number;
	private readonly now: () => number;
	private readonly decisions: DecisionRecorder | null;
	private readonly project: string | null;
	/** What `list` last read, keyed by `<id>-<ms>`, synced against storage on each `list`. */
	readonly #byKey = new Map<string, FinishedTask>();
	/** Sorted view of `#byKey`, cleared whenever `#byKey` changes. */
	#listed: FinishedTask[] | null = null;
	/** Active sweep promise, so concurrent sweeps share one pass. */
	#sweeping: Promise<FinishedSweepResult> | null = null;
	/** Where kept finished media files are written on local disk. */
	readonly dir: string;

	constructor(
		/** The project's storage, holding hot `finished/` plans. */
		private readonly storage: Storage,
		/** Reads and writes local media and archived plans by absolute path. */
		private readonly fs: Fs,
		/** How many recent finished task plans stay in hot storage, oldest archiving first. */
		private readonly capacity: number,
		opts: FinishedOptions = {},
	) {
		this.records = storage.collection("finished");
		const legacyDir = storage.locate("finished");
		const mediaDir = opts.mediaDir ?? legacyDir;
		const archiveDir =
			opts.archiveDir ?? `${dirname(legacyDir)}/archive/finished`;
		this.archive = new FinishedArchive(fs, mediaDir, legacyDir, archiveDir);
		this.dir = mediaDir;
		this.attachmentCapacity =
			opts.attachmentCapacity ?? FINISHED_ATTACHMENT_CAPACITY;
		this.planRetentionMs = opts.planRetentionMs ?? FINISHED_PLAN_RETENTION_MS;
		this.mediaRetentionMs =
			opts.mediaRetentionMs ?? FINISHED_MEDIA_RETENTION_MS;
		this.mediaCapacity = opts.mediaCapacity ?? FINISHED_MEDIA_CAPACITY;
		this.now = opts.now ?? (() => new SystemWallClock().now());
		this.decisions = opts.decisions ?? null;
		this.project = opts.project ?? null;
	}

	/**
	 * Keeps `finished`, copying attached and inline media to local disk under
	 * `dir` (never into the database), rewriting the plan to point at those
	 * copies, and archiving expired plans and pruning old local media.
	 */
	async record(
		finished: Omit<FinishedPlan, "key">,
		attached: (path: string) => boolean = () => false,
		/** Attached files the task held, kept whether or not the plan names them. */
		held: string[] = [],
		opts: FinishedRecordOptions = {},
	): Promise<string> {
		const endedMs = Date.parse(finished.endedAt) || 0;
		const key = `${finished.id}-${endedMs}`;
		const { plan: ended, ...facts } = finished;
		const plan = await this.keep(key, ended, attached, held, opts);
		await this.records.write(
			recordName(key),
			encodeTask({ ...facts, key, text: plan }),
		);
		const saved = await this.read(key);
		if (saved !== null) {
			const { plan: _, ...savedFacts } = saved;
			this.#byKey.set(key, savedFacts);
			this.#listed = null;
		}
		if (this.decisions !== null && plan.trim() !== "") {
			try {
				const extracted = extractFinishedTaskDecisions({
					project: this.project ?? "unknown",
					key,
					task: finished.task,
					endedAt: finished.endedAt,
					planText: plan,
				});
				if (extracted.length > 0) {
					this.decisions.record(extracted);
					await this.decisions.flush?.();
				}
			} catch {
				// Recording prior art is best-effort and never blocks task completion.
			}
		}
		// Anchor expiration at the recorded task's end time so historical test
		// timestamps do not immediately expire the record just written.
		const referenceNow = endedMs > 0 ? endedMs : this.now();
		await this.archiveExpired(referenceNow);
		await this.archive.pruneMedia(referenceNow, {
			retentionMs: this.mediaRetentionMs,
			capacity: this.mediaCapacity,
			maxFolders: this.attachmentCapacity,
		});
		return plan;
	}

	/**
	 * Migrates any legacy `finished/<key>/*` media blobs out of project storage
	 * onto local disk, archives expired plans, prunes local media past age or
	 * byte limits, and compacts the database once when pages are freed.
	 */
	sweep(opts: FinishedSweepOptions = {}): Promise<FinishedSweepResult> {
		if (this.#sweeping !== null) {
			return this.#sweeping;
		}
		const running = this.runSweep(opts).finally(() => {
			if (this.#sweeping === running) {
				this.#sweeping = null;
			}
		});
		this.#sweeping = running;
		return running;
	}

	/**
	 * Whether `path` is a media file kept with a finished task, one level
	 * inside its `<key>/`, and not a way out of here.
	 */
	owns(path: string): boolean {
		return this.archive.owns(path);
	}

	/**
	 * Resolves an owned finished media path to an existing file on disk,
	 * mapping legacy cache paths to migrated files under `dir`.
	 */
	resolveMedia(path: string): Promise<string | null> {
		return this.archive.resolveMedia(path);
	}

	/**
	 * Where the copy of a file `task` held now is, by started task name or
	 * numbered board task, so a reply naming its old path still shows it.
	 */
	async copyOf(task: string | number, name: string): Promise<string | null> {
		const keys = (await this.list())
			.filter((each) =>
				typeof task === "string"
					? each.task === task
					: each.took.some((taken) => taken.id === task),
			)
			.sort((later, earlier) => earlier.endedAt.localeCompare(later.endedAt))
			.map((each) => each.key);
		return this.archive.copyOf(keys, name);
	}

	/** Every recent finished task in hot storage, newest first, without plans. */
	async list(): Promise<FinishedTask[]> {
		const entries = (await this.records.list())
			.filter((each) => FINISHED_KEY_FILE.test(each))
			.map((each) => each.slice(0, -".md".length));
		const current = new Set(entries);
		let changed = this.#listed === null;
		for (const key of this.#byKey.keys()) {
			if (!current.has(key)) {
				this.#byKey.delete(key);
				changed = true;
			}
		}
		for (const key of entries) {
			if (this.#byKey.has(key)) {
				continue;
			}
			const found = await this.readHot(key);
			if (found !== null) {
				const { plan: _, ...facts } = found;
				this.#byKey.set(key, facts);
				changed = true;
			}
		}
		if (changed || this.#listed === null) {
			this.#listed = [...this.#byKey.values()].sort(newestFirst);
		}
		return [...this.#listed];
	}

	/** The finished task kept as `key`, checking hot storage then local archive. */
	async read(key: string): Promise<FinishedPlan | null> {
		if (!FINISHED_KEY.test(key)) {
			return null;
		}
		return (await this.readHot(key)) ?? (await this.archive.readPlan(key));
	}

	/**
	 * The newest finished task named `task` with its plan, checking hot storage
	 * first and falling back to archived local files so `splates show` works
	 * for old tasks.
	 */
	async findByTask(task: string): Promise<FinishedPlan | null> {
		const hot = (await this.list()).find((each) => each.task === task);
		if (hot !== undefined) {
			return this.read(hot.key);
		}
		return this.archive.findByTask(task);
	}

	private async readHot(key: string): Promise<FinishedPlan | null> {
		const raw = await this.records.read(recordName(key)).catch(() => null);
		return raw === null ? null : parseFinishedPlan(raw);
	}

	private async runSweep(
		opts: FinishedSweepOptions,
	): Promise<FinishedSweepResult> {
		const nowMs = opts.now ?? this.now();
		const { signal } = opts;
		const migratedMedia = await this.migrateLegacyMedia(nowMs, signal);
		if (signal?.aborted) {
			return {
				migratedMedia,
				archivedPlans: 0,
				prunedMedia: 0,
				compacted: false,
			};
		}
		const archivedPlans = await this.archiveExpired(nowMs, signal);
		if (signal?.aborted) {
			return {
				migratedMedia,
				archivedPlans,
				prunedMedia: 0,
				compacted: false,
			};
		}
		const prunedMedia = await this.archive.pruneMedia(nowMs, {
			retentionMs: this.mediaRetentionMs,
			capacity: this.mediaCapacity,
			maxFolders: this.attachmentCapacity,
		});
		const compacted =
			signal?.aborted || this.storage.compact === undefined
				? false
				: await this.storage.compact(signal);
		return { migratedMedia, archivedPlans, prunedMedia, compacted };
	}

	/**
	 * Moves legacy `finished/<key>/*` media blobs out of project storage into
	 * local `mediaDir` (skipping copies for folders already past retention or
	 * byte limits), then removes them from storage so the database and replica
	 * stop carrying media blobs.
	 */
	private async migrateLegacyMedia(
		nowMs: number,
		signal?: AbortSignal,
	): Promise<number> {
		if (!this.archive.hasSeparateMediaDir) {
			return 0;
		}
		const folders = (await this.storage.children("finished"))
			.filter((each) => FINISHED_KEY.test(each))
			.sort(newestKeyFirst);
		if (folders.length === 0) {
			return 0;
		}
		let keptBytes = await this.archive.mediaBytes();
		let migrated = 0;
		for (let i = 0; i < folders.length; i += 1) {
			if (signal?.aborted) {
				break;
			}
			const key = folders[i] as string;
			const ts = keyTimestamp(key);
			const withinAge = ts === 0 || nowMs - ts <= this.mediaRetentionMs;
			const withinCount = i < this.attachmentCapacity;
			if (withinAge && withinCount && keptBytes < this.mediaCapacity) {
				const collection = this.storage.collection(this.filesKey(key));
				const entries = await collection.entries();
				const folderBytes = entries.reduce((sum, each) => sum + each.size, 0);
				if (keptBytes + folderBytes <= this.mediaCapacity) {
					for (const entry of entries) {
						if (!(await this.archive.hasMediaFile(key, entry.name))) {
							const bytes = await collection.readBytes(entry.name);
							if (bytes !== null) {
								await this.archive.saveMedia(key, entry.name, bytes);
							}
						}
					}
					keptBytes += folderBytes;
				}
			}
			await this.storage.remove(this.filesKey(key));
			migrated += 1;
			await yieldTurn();
		}
		return migrated;
	}

	/**
	 * Archives finished plans older than `planRetentionMs` or past `capacity`
	 * to local files and removes them from hot storage.
	 */
	private async archiveExpired(
		nowMs: number,
		signal?: AbortSignal,
	): Promise<number> {
		// Trimmed by the names alone, which hold each one's end time, so a
		// finish does not read every record kept.
		const newest = (await this.records.list())
			.filter((each) => FINISHED_KEY_FILE.test(each))
			.map((each) => each.slice(0, -".md".length))
			.sort(newestKeyFirst);
		let archived = 0;
		for (let i = 0; i < newest.length; i += 1) {
			if (signal?.aborted) {
				break;
			}
			const key = newest[i] as string;
			const overCapacity = i >= this.capacity;
			const ts = keyTimestamp(key);
			const expired = ts > 0 && nowMs - ts > this.planRetentionMs;
			if (!overCapacity && !expired) {
				if (i >= this.attachmentCapacity) {
					await this.archive.removeMedia(key);
				}
				continue;
			}
			const raw = await this.records.read(recordName(key)).catch(() => null);
			if (raw !== null) {
				const parsed = parseFinishedPlan(raw);
				if (parsed !== null) {
					await this.archive.archivePlan(key, raw, parsed);
				}
			}
			await this.records.remove(recordName(key));
			if (overCapacity) {
				await this.archive.removeMedia(key);
				if (this.archive.hasSeparateMediaDir) {
					await this.storage.remove(this.filesKey(key));
				}
			}
			this.#byKey.delete(key);
			this.#listed = null;
			archived += 1;
			if (archived % 20 === 0) {
				await yieldTurn();
			}
		}
		return archived;
	}

	/**
	 * `plan` naming local copies, kept under `key`, of the attached files it
	 * named, which go on to show once their conversation or task is gone. A
	 * file that can no longer be read is left named as it was.
	 */
	private async keep(
		key: string,
		plan: string,
		attached: (path: string) => boolean,
		held: string[] = [],
		opts: FinishedRecordOptions = {},
	): Promise<string> {
		const keptPlain = new Map<string, string>();
		const mdReplacements = new Map<string, string>();
		const taken = new Set<string>();
		const copiedSource = new Map<string, string>();
		const copiedHash = new Map<string, string>();
		const maxFileBytes = opts.maxFileBytes ?? ARTIFACT_LIMITS.file;
		const maxTotalBytes = opts.maxTotalBytes ?? ARTIFACT_LIMITS.conversation;
		let autoCapturedBytes = 0;

		const saveCopy = async (
			sourceName: string,
			bytes: Uint8Array,
		): Promise<string> => {
			const base = basename(sourceName);
			let name = base;
			for (let copies = 2; taken.has(name); copies++) {
				name = `${copies}-${base}`;
			}
			taken.add(name);
			return this.archive.saveMedia(key, name, bytes);
		};

		// Map held files by basename so auto-captured plan refs matching an
		// already-held content-addressed file reuse the same stored copy.
		const heldByName = new Map<string, string>();
		for (const path of held) {
			heldByName.set(basename(path), path);
		}

		// Bare paths in text are preserved alongside markdown embeds so links stay valid after the worktree goes.
		for (const named of new Set(plan.match(PATH) ?? [])) {
			if (!attached(named)) {
				continue;
			}
			const existing = copiedSource.get(named);
			if (existing !== undefined) {
				keptPlain.set(named, existing);
				continue;
			}
			const bytes = await this.fs.readBytes(named).catch(() => null);
			if (bytes === null) {
				continue;
			}
			const dest = await saveCopy(named, bytes);
			copiedSource.set(named, dest);
			keptPlain.set(named, dest);
		}

		// 2. Copy validated local Markdown media references outside code blocks.
		const seenRaw = new Set<string>();
		for (const ref of findInlineMedia(plan, opts.cwd ?? null)) {
			if (seenRaw.has(ref.raw) || keptPlain.has(ref.raw)) {
				continue;
			}
			seenRaw.add(ref.raw);
			if (attached(ref.resolved)) {
				const existing = copiedSource.get(ref.resolved);
				if (existing !== undefined) {
					mdReplacements.set(ref.raw, existing);
					continue;
				}
				const bytes = await this.fs.readBytes(ref.resolved).catch(() => null);
				if (bytes !== null) {
					const dest = await saveCopy(ref.resolved, bytes);
					copiedSource.set(ref.resolved, dest);
					mdReplacements.set(ref.raw, dest);
				}
				continue;
			}

			let bytes: Uint8Array | null = null;
			const preRead = opts.preRead?.get(ref.resolved);
			if (
				preRead !== undefined &&
				preRead.length > 0 &&
				preRead.length <= maxFileBytes &&
				validateMedia(ref.resolved, preRead) !== null
			) {
				bytes = preRead;
			} else {
				const valid = await readValidatedMedia(
					this.fs,
					ref.resolved,
					maxFileBytes,
				);
				if (valid !== null) {
					bytes = valid.bytes;
				}
			}

			if (bytes !== null) {
				const sig = capturedFileName(bytes, ref.resolved);
				const dup = copiedHash.get(sig);
				if (dup !== undefined) {
					mdReplacements.set(ref.raw, dup);
					continue;
				}
				const heldMatch = heldByName.get(sig);
				if (heldMatch !== undefined && copiedSource.has(heldMatch)) {
					const dest = copiedSource.get(heldMatch) as string;
					copiedHash.set(sig, dest);
					mdReplacements.set(ref.raw, dest);
					continue;
				}
				if (autoCapturedBytes + bytes.length > maxTotalBytes) {
					continue;
				}
				const dest = await saveCopy(
					heldMatch !== undefined ? sig : ref.resolved,
					bytes,
				);
				autoCapturedBytes += bytes.length;
				copiedHash.set(sig, dest);
				if (heldMatch !== undefined) {
					copiedSource.set(heldMatch, dest);
				}
				mdReplacements.set(ref.raw, dest);
				continue;
			}

			// Source file no longer exists on disk: reuse conversation-captured copy if present.
			if (!(await this.fs.exists(ref.resolved))) {
				const fallback = opts.captured?.get(ref.resolved);
				if (fallback === undefined) {
					continue;
				}
				const existing = copiedSource.get(fallback);
				if (existing !== undefined) {
					mdReplacements.set(ref.raw, existing);
					continue;
				}
				const copied = await this.fs.readBytes(fallback).catch(() => null);
				if (
					copied === null ||
					copied.length === 0 ||
					copied.length > maxFileBytes ||
					(!attached(fallback) && validateMedia(fallback, copied) === null) ||
					autoCapturedBytes + copied.length > maxTotalBytes
				) {
					continue;
				}
				const dest = await saveCopy(fallback, copied);
				autoCapturedBytes += copied.length;
				copiedSource.set(fallback, dest);
				mdReplacements.set(ref.raw, dest);
			}
		}

		// 3. Copy remaining held files that the plan did not name so `copyOf` finds them.
		for (const path of held) {
			if (copiedSource.has(path)) {
				continue;
			}
			const bytes = await this.fs.readBytes(path).catch(() => null);
			if (bytes === null) {
				continue;
			}
			const dest = await saveCopy(path, bytes);
			copiedSource.set(path, dest);
		}

		const rewritten = rewriteInlineMedia(plan, mdReplacements);
		return keptPlain.size === 0
			? rewritten
			: rewritten.replace(PATH, (named) => keptPlain.get(named) ?? named);
	}

	private filesKey(key: string): string {
		return `finished/${key}`;
	}
}

function recordName(key: string): string {
	return `${key}.md`;
}

function yieldTurn(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

/**
 * An absolute path as a plan names one, in `![what](/path)`, `(<\/path>)` or
 * running text; attached files' names hold no spaces, and a sentence's
 * closing stop is left off.
 */
const PATH = /\/[^\s()<>[\]"'`]*[^\s()<>[\]"'`.,;:!?]/g;

/** How many of the newest finished tasks keep copies of their attached files. */
const FINISHED_ATTACHMENT_CAPACITY = 5000;

function newestFirst(left: FinishedTask, right: FinishedTask): number {
	return right.endedAt.localeCompare(left.endedAt) || right.id - left.id;
}

/** Extra sources for resolving local media referenced in a finished task's `SPLATES.md`. */
interface FinishedRecordOptions {
	/** Directory to resolve relative media paths in `plan` against (e.g. the task's worktree). */
	cwd?: string;
	/** Previously captured local media (`resolved source path -> stored path`), reused if needed. */
	captured?: ReadonlyMap<string, string>;
	/** Validated media bytes pre-read before the worktree was deleted (`resolved source path -> bytes`). */
	preRead?: ReadonlyMap<string, Uint8Array>;
	/** Per-file byte limit for auto-captured local media. */
	maxFileBytes?: number;
	/** Total byte limit for auto-captured local media. */
	maxTotalBytes?: number;
}

/** Retention and local directory settings for `Finished`. */
interface FinishedOptions {
	/** Maximum number of newest task folders keeping local media copies. */
	attachmentCapacity?: number;
	/** Local directory for finished media files; defaults to `storage.locate("finished")`. */
	mediaDir?: string;
	/** Local directory for archived finished plans; defaults beside `storage.locate("finished")`. */
	archiveDir?: string;
	/** How long finished task plans stay in the hot database before archiving to disk. */
	planRetentionMs?: number;
	/** How long local finished media files are kept before pruning. */
	mediaRetentionMs?: number;
	/** Total byte budget for local finished media files before pruning oldest folders. */
	mediaCapacity?: number;
	/** Clock source for retention sweeps; defaults to `Date.now`. */
	now?: () => number;
	/** Permanent prior-art index where finished task `Decision:` bullets are recorded. */
	decisions?: DecisionRecorder | null;
	/** Project root path tagged on captured task decisions. */
	project?: string;
}

/** Options for `Finished.sweep`. */
interface FinishedSweepOptions {
	/** Reference epoch ms for expiration checks; defaults to the instance clock. */
	now?: number;
	/** Stops a long sweep early when the server shuts down. */
	signal?: AbortSignal;
}

/** Summary of work performed by one retention sweep. */
interface FinishedSweepResult {
	/** Legacy media folders moved out of storage onto local disk (or dropped if expired). */
	migratedMedia: number;
	/** Finished task plans archived out of the hot database to local files. */
	archivedPlans: number;
	/** Local media folders pruned past age or byte limits. */
	prunedMedia: number;
	/** Whether database compaction reclaimed free pages. */
	compacted: boolean;
}

/** A task that merged or was removed, as `Finished` keeps it to look back on. */
export interface FinishedTask {
	/** What names it among the finished, apart from a later finish of the same number. */
	key: string;
	/** Its number, which a queued task it was started from goes on holding. */
	id: number;
	task: string;
	/** The first line of its Goal, or of what it was queued as when it had none. */
	subject: string;
	ended: "merged" | "removed";
	/** Why it was removed, when it was and one was given. */
	reason: RemoveReason | null;
	base: string;
	/** The commit it landed as, for one that merged. */
	commit: string | null;
	startedAt: string;
	endedAt: string;
	/** The `splates server` conversation that worked it, or null for none. */
	conversation: string | null;
	/** The queued tasks it took up, which left the queue with it or went back. */
	took: { id: number; subject: string }[];
}

/** A finished task with the `SPLATES.md` it ended on, "" when it had none. */
export interface FinishedPlan extends FinishedTask {
	plan: string;
}
