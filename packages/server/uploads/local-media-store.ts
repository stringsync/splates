import { createHash } from "node:crypto";
import { dirname, relative, resolve, sep } from "node:path";
import { type IdProvider, UuidProvider } from "core/id";
import type { Fs } from "core/system";
import { SystemWallClock } from "core/time";
import { fail } from "../exit";
import {
	CHUNK_BYTES,
	MAX_UPLOAD_BYTES,
	MEDIA_CAPACITY,
	MEDIA_RETENTION_MS,
	STAGING_TTL_MS,
	type StagedUploadChunk,
	type StagedUploadComplete,
	type StagedUploadStart,
} from "./browser";

const wallClock = new SystemWallClock();
const DAY_MS = 24 * 60 * 60 * 1000;
const STAGED_ID = /^[a-z0-9-]+$/i;

/** Options for {@link LocalMediaStore}. */
interface LocalMediaStoreOptions {
	maxUploadBytes?: number;
	capacity?: number;
	retentionMs?: number;
	stagingTtlMs?: number;
	chunkBytes?: number;
	now?: () => number;
	ids?: IdProvider;
}

/** A completed staged upload ready to be moved into final storage with zero copy. */
interface StagedUpload {
	id: string;
	name: string;
	mimeType: string;
	size: number;
	sha256: string;
	/** Path to the assembled bytes on disk. */
	dataPath: string;
	/** Removes the staging directory once the bytes have been moved or discarded. */
	dispose(): Promise<void>;
}

/** Summary returned by {@link LocalMediaStore.prune}. */
interface MediaPruneResult {
	prunedStaging: number;
	prunedFiles: number;
	freedBytes: number;
}

interface StagingMeta {
	id: string;
	name: string;
	mimeType: string;
	size: number;
	received: number;
	complete: boolean;
	sha256?: string;
	createdAt: number;
	updatedAt: number;
}

/**
 * Local disk storage beside a project's `state.db` for chunked upload staging
 * and heavy media (videos and files over 16 MB). Files here stay out of SQLite
 * and R2 replication, stream byte ranges directly from disk, and prune on
 * their own age TTL and disk byte budget.
 */
export class LocalMediaStore {
	readonly stagingDir: string;
	readonly filesDir: string;
	readonly maxUploadBytes: number;
	readonly capacity: number;
	readonly retentionMs: number;
	readonly stagingTtlMs: number;
	readonly chunkBytes: number;
	private readonly now: () => number;
	private readonly ids: IdProvider;
	private readonly indexPath: string;

	constructor(
		private readonly fs: Fs,
		readonly rootDir: string,
		opts: LocalMediaStoreOptions = {},
	) {
		this.stagingDir = `${rootDir}/staging`;
		this.filesDir = `${rootDir}/files`;
		this.indexPath = `${rootDir}/index.json`;
		this.maxUploadBytes = opts.maxUploadBytes ?? MAX_UPLOAD_BYTES;
		this.capacity = opts.capacity ?? MEDIA_CAPACITY;
		this.retentionMs = opts.retentionMs ?? MEDIA_RETENTION_MS;
		this.stagingTtlMs = opts.stagingTtlMs ?? STAGING_TTL_MS;
		this.chunkBytes = opts.chunkBytes ?? CHUNK_BYTES;
		this.now = opts.now ?? (() => wallClock.now());
		this.ids = opts.ids ?? new UuidProvider();
	}

	/** Starts a new chunked upload session after validating its declared size. */
	async start(input: {
		name: string;
		mimeType: string;
		size: number;
	}): Promise<StagedUploadStart> {
		const name = input.name.trim() || "upload";
		const mimeType = input.mimeType.trim();
		const { size } = input;
		if (!Number.isInteger(size) || size <= 0) {
			fail("usage", "upload size must be a positive integer", { size });
		}
		if (size > this.maxUploadBytes) {
			fail(
				"too_large",
				`file '${name}' (${megabytes(size)}) exceeds the ${megabytes(this.maxUploadBytes)} upload limit`,
				{ name, size, maxUploadBytes: this.maxUploadBytes },
			);
		}
		const id = this.ids.next();
		const dir = `${this.stagingDir}/${id}`;
		await this.fs.mkdir(dir, { recursive: true });
		const timestamp = this.now();
		const meta: StagingMeta = {
			id,
			name,
			mimeType,
			size,
			received: 0,
			complete: false,
			createdAt: timestamp,
			updatedAt: timestamp,
		};
		await this.fs.write(`${dir}/meta.json`, JSON.stringify(meta));
		return {
			id,
			chunkSize: this.chunkBytes,
			maxUploadBytes: this.maxUploadBytes,
		};
	}

	/** Appends a chunk at `offset`, treating already-written chunks idempotently. */
	async writeChunk(
		id: string,
		offset: number,
		bytes: Uint8Array,
	): Promise<StagedUploadChunk> {
		const { dir, meta } = await this.readMeta(id);
		if (meta.complete) {
			fail("conflict", `upload '${id}' is already complete`, { id });
		}
		if (!Number.isInteger(offset) || offset < 0) {
			fail("usage", "chunk offset must be a non-negative integer", { offset });
		}
		if (offset + bytes.length > meta.size) {
			fail("too_large", "chunk extends past declared upload size", {
				id,
				offset,
				length: bytes.length,
				size: meta.size,
			});
		}
		if (offset < meta.received) {
			if (offset + bytes.length <= meta.received) {
				return { received: meta.received };
			}
			fail("conflict", `upload '${id}' expects offset ${meta.received}`, {
				id,
				received: meta.received,
			});
		}
		if (offset > meta.received) {
			fail("conflict", `upload '${id}' expects offset ${meta.received}`, {
				id,
				received: meta.received,
			});
		}
		if (bytes.length > 0) {
			await this.fs.appendBytes(`${dir}/data`, bytes);
		}
		meta.received = offset + bytes.length;
		meta.updatedAt = this.now();
		await this.fs.write(`${dir}/meta.json`, JSON.stringify(meta));
		return { received: meta.received };
	}

	/** Verifies all bytes arrived and computes the streaming SHA-256 digest. */
	async complete(id: string): Promise<StagedUploadComplete> {
		const { dir, meta } = await this.readMeta(id);
		if (meta.received !== meta.size) {
			fail(
				"usage",
				`upload '${id}' received ${meta.received} of ${meta.size} bytes`,
				{ id, received: meta.received, size: meta.size },
			);
		}
		if (!meta.complete) {
			meta.sha256 = await this.hashFile(`${dir}/data`);
			meta.complete = true;
			meta.updatedAt = this.now();
			await this.fs.write(`${dir}/meta.json`, JSON.stringify(meta));
		}
		return {
			id: meta.id,
			name: meta.name,
			mimeType: meta.mimeType,
			size: meta.size,
		};
	}

	/** Cancels an in-progress or unclaimed staged upload and removes its bytes. */
	async cancel(id: string): Promise<void> {
		if (!STAGED_ID.test(id)) {
			return;
		}
		await this.fs.rm(`${this.stagingDir}/${id}`, {
			recursive: true,
			force: true,
		});
	}

	/** Claims a completed staged upload so its caller can move it into `files/`. */
	async take(id: string): Promise<StagedUpload> {
		const { dir, meta } = await this.readMeta(id);
		const dataPath = `${dir}/data`;
		if (!meta.complete || !meta.sha256 || !(await this.fs.exists(dataPath))) {
			fail("usage", `upload '${id}' is not complete`, { id });
		}
		return {
			id: meta.id,
			name: meta.name,
			mimeType: meta.mimeType,
			size: meta.size,
			sha256: meta.sha256,
			dataPath,
			dispose: () => this.fs.rm(dir, { recursive: true, force: true }),
		};
	}

	/** Moves an existing file on disk into `files/<relKey>` with zero copy. */
	async putFromFile(relKey: string, sourcePath: string): Promise<string> {
		const dest = this.resolveKey(relKey);
		await this.fs.mkdir(dirname(dest), { recursive: true });
		await this.fs.rename(sourcePath, dest);
		await this.recordStoredAt(relKey, this.now());
		return dest;
	}

	/** Writes raw bytes directly into `files/<relKey>`. */
	async putBytes(relKey: string, bytes: Uint8Array): Promise<string> {
		const dest = this.resolveKey(relKey);
		await this.fs.mkdir(dirname(dest), { recursive: true });
		await this.fs.writeBytes(dest, bytes);
		await this.recordStoredAt(relKey, this.now());
		return dest;
	}

	/** Absolute disk path for `relKey` if present, or null when missing/pruned. */
	async pathOf(relKey: string): Promise<string | null> {
		const dest = this.resolveKey(relKey);
		return (await this.fs.exists(dest)) ? dest : null;
	}

	/** Disk path and byte size for `relKey` if present as a file, or null. */
	async statOf(relKey: string): Promise<{ path: string; size: number } | null> {
		const dest = this.resolveKey(relKey);
		const info = await this.fs.stat(dest).catch(() => null);
		if (info === null || info.isDirectory()) {
			return null;
		}
		return { path: dest, size: info.size };
	}

	/** Whether `absPath` lies safely inside `filesDir`. */
	owns(absPath: string): boolean {
		const base = resolve(this.filesDir);
		const target = resolve(absPath);
		return target.startsWith(`${base}${sep}`);
	}

	/** Removes a stored file or directory prefix under `filesDir`. */
	async remove(relKey: string): Promise<void> {
		const dest = this.resolveKey(relKey);
		await this.fs.rm(dest, { recursive: true, force: true });
		await this.forgetPrefix(relKey);
	}

	/** Removes a stored file by its owned absolute path. */
	async removeOwned(absPath: string): Promise<void> {
		if (!this.owns(absPath)) {
			return;
		}
		const relKey = relative(resolve(this.filesDir), resolve(absPath))
			.split(sep)
			.join("/");
		await this.remove(relKey);
	}

	/**
	 * Deletes abandoned staging dirs past `stagingTtlMs`, stored files past
	 * `retentionMs`, and then oldest-day / largest files until total bytes fit
	 * within `capacity`.
	 */
	async prune(nowMs: number = this.now()): Promise<MediaPruneResult> {
		let prunedStaging = 0;
		let prunedFiles = 0;
		let freedBytes = 0;

		const stageIds = await this.fs.readdir(this.stagingDir).catch(() => []);
		for (const id of stageIds) {
			const dir = `${this.stagingDir}/${id}`;
			const raw = await this.fs.read(`${dir}/meta.json`).catch(() => null);
			let updatedAt = 0;
			if (raw !== null) {
				try {
					const parsed = JSON.parse(raw) as Partial<StagingMeta>;
					updatedAt =
						typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0;
				} catch {}
			}
			if (updatedAt === 0) {
				const stat = await this.fs.stat(dir).catch(() => null);
				updatedAt = stat?.mtimeMs ?? 0;
			}
			if (nowMs - updatedAt > this.stagingTtlMs) {
				await this.fs.rm(dir, { recursive: true, force: true });
				prunedStaging += 1;
			}
		}

		const index = await this.readIndex();
		const files = await this.walkFiles(this.filesDir, "");
		const kept: { relKey: string; path: string; size: number; at: number }[] =
			[];
		let totalBytes = 0;
		let indexDirty = false;
		const seen = new Set<string>();

		for (const file of files) {
			seen.add(file.relKey);
			const at = index[file.relKey] ?? file.mtimeMs;
			if (at > 0 && nowMs - at > this.retentionMs) {
				await this.fs.rm(file.path, { force: true });
				delete index[file.relKey];
				indexDirty = true;
				prunedFiles += 1;
				freedBytes += file.size;
				continue;
			}
			kept.push({ relKey: file.relKey, path: file.path, size: file.size, at });
			totalBytes += file.size;
		}

		if (totalBytes > this.capacity) {
			// Evict oldest day buckets first; within the same day, drop largest files first.
			kept.sort(
				(left, right) =>
					Math.floor(left.at / DAY_MS) - Math.floor(right.at / DAY_MS) ||
					right.size - left.size ||
					left.at - right.at,
			);
			for (const file of kept) {
				if (totalBytes <= this.capacity) {
					break;
				}
				await this.fs.rm(file.path, { force: true });
				delete index[file.relKey];
				indexDirty = true;
				totalBytes -= file.size;
				prunedFiles += 1;
				freedBytes += file.size;
			}
		}

		for (const key of Object.keys(index)) {
			if (!seen.has(key)) {
				delete index[key];
				indexDirty = true;
			}
		}
		if (indexDirty) {
			await this.writeIndex(index);
		}
		await this.pruneEmptyDirs(this.filesDir, false);
		return { prunedStaging, prunedFiles, freedBytes };
	}

	private async readMeta(
		id: string,
	): Promise<{ dir: string; meta: StagingMeta }> {
		if (!STAGED_ID.test(id)) {
			fail("not_found", `no upload '${id}'`, { id });
		}
		const dir = `${this.stagingDir}/${id}`;
		const raw = await this.fs.read(`${dir}/meta.json`).catch(() => null);
		if (raw === null) {
			fail("not_found", `no upload '${id}'`, { id });
		}
		return { dir, meta: JSON.parse(raw) as StagingMeta };
	}

	private async hashFile(path: string): Promise<string> {
		const hash = createHash("sha256");
		const bunFile = Bun.file(path);
		if (await bunFile.exists()) {
			for await (const chunk of bunFile.stream()) {
				hash.update(chunk);
			}
			return hash.digest("hex");
		}
		hash.update(await this.fs.readBytes(path));
		return hash.digest("hex");
	}

	private resolveKey(relKey: string): string {
		const clean = relKey.replace(/^\/+/, "");
		const base = resolve(this.filesDir);
		const target = resolve(base, clean);
		if (clean === "" || !target.startsWith(`${base}${sep}`)) {
			fail("usage", `invalid media key '${relKey}'`, { relKey });
		}
		return target;
	}

	private async walkFiles(
		dir: string,
		prefix: string,
	): Promise<
		{ relKey: string; path: string; size: number; mtimeMs: number }[]
	> {
		const names = await this.fs.readdir(dir).catch(() => []);
		const found: {
			relKey: string;
			path: string;
			size: number;
			mtimeMs: number;
		}[] = [];
		for (const name of names) {
			const full = `${dir}/${name}`;
			const relKey = prefix === "" ? name : `${prefix}/${name}`;
			const info = await this.fs.stat(full).catch(() => null);
			if (info === null) {
				continue;
			}
			if (info.isDirectory()) {
				found.push(...(await this.walkFiles(full, relKey)));
			} else {
				found.push({
					relKey,
					path: full,
					size: info.size,
					mtimeMs: info.mtimeMs,
				});
			}
		}
		return found;
	}

	private async pruneEmptyDirs(
		dir: string,
		removeSelf: boolean,
	): Promise<void> {
		const names = await this.fs.readdir(dir).catch(() => []);
		for (const name of names) {
			const full = `${dir}/${name}`;
			const info = await this.fs.stat(full).catch(() => null);
			if (info?.isDirectory()) {
				await this.pruneEmptyDirs(full, true);
			}
		}
		if (removeSelf) {
			const remaining = await this.fs.readdir(dir).catch(() => []);
			if (remaining.length === 0) {
				await this.fs.rm(dir, { recursive: true, force: true });
			}
		}
	}

	private async readIndex(): Promise<Record<string, number>> {
		const raw = await this.fs.read(this.indexPath).catch(() => null);
		if (raw === null) {
			return {};
		}
		try {
			const parsed = JSON.parse(raw) as unknown;
			return typeof parsed === "object" && parsed !== null
				? (parsed as Record<string, number>)
				: {};
		} catch {
			return {};
		}
	}

	private async writeIndex(index: Record<string, number>): Promise<void> {
		await this.fs.mkdir(this.rootDir, { recursive: true });
		await this.fs.write(this.indexPath, JSON.stringify(index));
	}

	private async recordStoredAt(relKey: string, at: number): Promise<void> {
		const index = await this.readIndex();
		index[relKey] = at;
		await this.writeIndex(index);
	}

	private async forgetPrefix(relKey: string): Promise<void> {
		const index = await this.readIndex();
		let changed = false;
		const prefix = `${relKey}/`;
		for (const key of Object.keys(index)) {
			if (key === relKey || key.startsWith(prefix)) {
				delete index[key];
				changed = true;
			}
		}
		if (changed) {
			await this.writeIndex(index);
		}
	}
}

function megabytes(bytes: number): string {
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
