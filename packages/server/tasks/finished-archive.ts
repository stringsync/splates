import { relative, resolve, sep } from "node:path";
import type { Fs } from "core/system";
import { decodeTask } from "../board";
import type { FinishedPlan, FinishedTask } from "./finished";

/** Default retention window for finished task plans in the hot database (30 days). */
export const FINISHED_PLAN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Default retention window for local finished screenshots and recordings (14 days). */
export const FINISHED_MEDIA_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

/** Default total byte cap for local finished screenshots and recordings (500 MB). */
export const FINISHED_MEDIA_CAPACITY = 500 * 1024 * 1024;

/** Options for pruning local finished media folders. */
interface PruneMediaOptions {
	retentionMs?: number;
	capacity?: number;
	maxFolders?: number;
}

/**
 * Local disk storage beside a project's database for finished task media
 * (kept out of the database and pruned by age and byte budget) and archived
 * finished task plans (moved out of the hot database once older than the
 * retention window, still readable by key or task name).
 */
export class FinishedArchive {
	readonly hasSeparateMediaDir: boolean;

	constructor(
		private readonly fs: Fs,
		/** Where finished screenshots and recordings are written on local disk. */
		readonly mediaDir: string,
		/** Legacy cache directory where older finished media paths may still point. */
		readonly legacyMediaDir: string,
		/** Where expired finished task plans (`<key>.md` and `index.jsonl`) are archived. */
		readonly archiveDir: string,
	) {
		this.hasSeparateMediaDir =
			resolve(this.mediaDir) !== resolve(this.legacyMediaDir);
	}

	/** Writes one finished media file to local disk and returns its path. */
	async saveMedia(
		key: string,
		name: string,
		bytes: Uint8Array,
	): Promise<string> {
		const dir = `${this.mediaDir}/${key}`;
		await this.fs.mkdir(dir, { recursive: true });
		const path = `${dir}/${name}`;
		await this.fs.writeBytes(path, bytes);
		return path;
	}

	/** Whether `name` already exists under `key` in local finished media. */
	hasMediaFile(key: string, name: string): Promise<boolean> {
		return this.fs.exists(`${this.mediaDir}/${key}/${name}`);
	}

	/**
	 * Whether `path` is a media file one level inside `<key>/` under either
	 * the local media folder or the legacy materialized cache folder.
	 */
	owns(path: string): boolean {
		return (
			ownsUnder(this.mediaDir, path) || ownsUnder(this.legacyMediaDir, path)
		);
	}

	/**
	 * Resolves an owned finished media path to an existing file on disk,
	 * falling back from a legacy cache path to its migrated copy in `mediaDir`.
	 */
	async resolveMedia(path: string): Promise<string | null> {
		const current = mediaParts(this.mediaDir, path);
		if (current !== null) {
			return (await this.fs.exists(path)) ? path : null;
		}
		const legacy = mediaParts(this.legacyMediaDir, path);
		if (legacy === null) {
			return null;
		}
		if (await this.fs.exists(path)) {
			return path;
		}
		if (this.hasSeparateMediaDir) {
			const migrated = `${this.mediaDir}/${legacy.key}/${legacy.name}`;
			if (await this.fs.exists(migrated)) {
				return migrated;
			}
		}
		return null;
	}

	/**
	 * Finds the newest existing media file named `name` among `keys` (ordered
	 * newest first), checking `mediaDir` before `legacyMediaDir`.
	 */
	async copyOf(keys: readonly string[], name: string): Promise<string | null> {
		for (const key of keys) {
			const current = `${this.mediaDir}/${key}/${name}`;
			if (await this.fs.exists(current)) {
				return current;
			}
			if (this.hasSeparateMediaDir) {
				const legacy = `${this.legacyMediaDir}/${key}/${name}`;
				if (await this.fs.exists(legacy)) {
					return legacy;
				}
			}
		}
		return null;
	}

	/** Removes all local media files kept for `key`. */
	async removeMedia(key: string): Promise<void> {
		await this.fs.rm(`${this.mediaDir}/${key}`, {
			recursive: true,
			force: true,
		});
		if (this.hasSeparateMediaDir) {
			await this.fs.rm(`${this.legacyMediaDir}/${key}`, {
				recursive: true,
				force: true,
			});
		}
	}

	/** Total bytes currently held across all task folders in `mediaDir`. */
	async mediaBytes(): Promise<number> {
		const folders = await this.listMediaFolders();
		let total = 0;
		for (const key of folders) {
			total += await this.folderBytes(`${this.mediaDir}/${key}`);
		}
		return total;
	}

	/**
	 * Prunes local finished media folders past age, count, or total byte
	 * budgets, dropping the oldest task folders first.
	 */
	async pruneMedia(
		nowMs: number,
		opts: PruneMediaOptions = {},
	): Promise<number> {
		const retentionMs = opts.retentionMs ?? FINISHED_MEDIA_RETENTION_MS;
		const capacity = opts.capacity ?? FINISHED_MEDIA_CAPACITY;
		const maxFolders = opts.maxFolders ?? Number.POSITIVE_INFINITY;
		const folders = await this.listMediaFolders();
		let pruned = 0;
		const kept: { key: string; bytes: number }[] = [];
		let totalBytes = 0;
		for (let i = 0; i < folders.length; i += 1) {
			const key = folders[i] as string;
			const ts = keyTimestamp(key);
			const expired = ts > 0 && nowMs - ts > retentionMs;
			if (i >= maxFolders || expired) {
				await this.fs.rm(`${this.mediaDir}/${key}`, {
					recursive: true,
					force: true,
				});
				pruned += 1;
				continue;
			}
			const bytes = await this.folderBytes(`${this.mediaDir}/${key}`);
			kept.push({ key, bytes });
			totalBytes += bytes;
		}
		// Drop oldest remaining folders until total local media fits under capacity.
		for (let i = kept.length - 1; i >= 0 && totalBytes > capacity; i -= 1) {
			const old = kept[i] as { key: string; bytes: number };
			await this.fs.rm(`${this.mediaDir}/${old.key}`, {
				recursive: true,
				force: true,
			});
			totalBytes -= old.bytes;
			pruned += 1;
		}
		return pruned;
	}

	/** Writes an expired finished plan to `archiveDir` and appends it to `index.jsonl`. */
	async archivePlan(
		key: string,
		raw: string,
		facts: Pick<FinishedTask, "id" | "task" | "endedAt">,
	): Promise<void> {
		await this.fs.mkdir(this.archiveDir, { recursive: true });
		const path = `${this.archiveDir}/${key}.md`;
		const existed = await this.fs.exists(path);
		await this.fs.write(path, raw);
		if (!existed) {
			const entry: ArchiveIndexEntry = {
				key,
				id: facts.id,
				task: facts.task,
				endedAt: facts.endedAt,
			};
			await this.fs.append(
				`${this.archiveDir}/${INDEX_FILE}`,
				`${JSON.stringify(entry)}\n`,
			);
		}
	}

	/** Reads an archived finished plan by `key`, or null when not archived. */
	async readPlan(key: string): Promise<FinishedPlan | null> {
		if (!FINISHED_KEY.test(key)) {
			return null;
		}
		const raw = await this.fs
			.read(`${this.archiveDir}/${key}.md`)
			.catch(() => null);
		return raw === null ? null : parseFinishedPlan(raw);
	}

	/**
	 * Finds the newest archived finished plan for `task`, using `index.jsonl`
	 * first and checking any unindexed `.md` files so interrupted writes still resolve.
	 */
	async findByTask(task: string): Promise<FinishedPlan | null> {
		const indexed = await this.readIndex();
		const indexedKeys = new Set(indexed.map((each) => each.key));
		const matchingKeys = indexed
			.filter((each) => each.task === task)
			.map((each) => each.key)
			.sort(newestKeyFirst);
		for (const key of matchingKeys) {
			const found = await this.readPlan(key);
			if (found !== null) {
				return found;
			}
		}
		const files = await this.fs.readdir(this.archiveDir).catch(() => []);
		const unindexed = files
			.filter((each) => FINISHED_KEY_FILE.test(each))
			.map((each) => each.slice(0, -".md".length))
			.filter((key) => !indexedKeys.has(key))
			.sort(newestKeyFirst);
		for (const key of unindexed) {
			const found = await this.readPlan(key);
			if (found?.task === task) {
				return found;
			}
		}
		return null;
	}

	private async listMediaFolders(): Promise<string[]> {
		const entries = await this.fs.readdir(this.mediaDir).catch(() => []);
		return entries
			.filter((each) => FINISHED_KEY.test(each))
			.sort(newestKeyFirst);
	}

	private async folderBytes(dir: string): Promise<number> {
		const names = await this.fs.readdir(dir).catch(() => []);
		let sum = 0;
		for (const name of names) {
			const info = await this.fs.stat(`${dir}/${name}`).catch(() => null);
			if (info !== null && !info.isDirectory()) {
				sum += info.size;
			}
		}
		return sum;
	}

	private async readIndex(): Promise<ArchiveIndexEntry[]> {
		const raw = await this.fs
			.read(`${this.archiveDir}/${INDEX_FILE}`)
			.catch(() => null);
		if (raw === null) {
			return [];
		}
		const entries: ArchiveIndexEntry[] = [];
		for (const line of raw.split("\n")) {
			if (line.trim() === "") {
				continue;
			}
			try {
				const parsed = JSON.parse(line) as Partial<ArchiveIndexEntry>;
				if (
					typeof parsed.key === "string" &&
					typeof parsed.task === "string" &&
					typeof parsed.id === "number" &&
					typeof parsed.endedAt === "string"
				) {
					entries.push({
						key: parsed.key,
						id: parsed.id,
						task: parsed.task,
						endedAt: parsed.endedAt,
					});
				}
			} catch {}
		}
		return entries;
	}
}

/** Valid finished-task record key `<id>-<endedAtMs>`. */
export const FINISHED_KEY = /^\d+-\d+$/;

/** Valid finished-task record filename `<id>-<endedAtMs>.md`. */
export const FINISHED_KEY_FILE = /^\d+-\d+\.md$/;

const INDEX_FILE = "index.jsonl";

interface ArchiveIndexEntry {
	key: string;
	id: number;
	task: string;
	endedAt: string;
}

/** Epoch milliseconds encoded in `<id>-<ms>`, or 0 when missing. */
export function keyTimestamp(key: string): number {
	const dash = key.indexOf("-");
	if (dash < 0) {
		return 0;
	}
	const ms = Number(key.slice(dash + 1));
	return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** Keys newest first by the end time and number they are named for. */
export function newestKeyFirst(left: string, right: string): number {
	const [leftId = 0, leftEnd = 0] = left.split("-").map(Number);
	const [rightId = 0, rightEnd = 0] = right.split("-").map(Number);
	return rightEnd - leftEnd || rightId - leftId;
}

/** Decodes an encoded finished-task markdown file into a `FinishedPlan`. */
export function parseFinishedPlan(raw: string): FinishedPlan | null {
	const fields = decodeTask(raw);
	if (fields === null) {
		return null;
	}
	const { text, ...facts } = fields as unknown as FinishedTask & {
		text: string;
	};
	return { ...facts, plan: text };
}

function ownsUnder(dir: string, path: string): boolean {
	return mediaParts(dir, path) !== null;
}

function mediaParts(
	dir: string,
	path: string,
): { key: string; name: string } | null {
	const parts = relative(dir, resolve(path)).split(sep);
	if (
		parts.length === 2 &&
		FINISHED_KEY.test(parts[0] ?? "") &&
		parts[1] !== ".." &&
		parts[1] !== ""
	) {
		return { key: parts[0] as string, name: parts[1] as string };
	}
	return null;
}
