import { basename, resolve, sep } from "node:path";
import { type IdProvider, UuidProvider } from "core/id";
import { type Fs, NodeFs, type Ps } from "core/system";
import { fail } from "../exit";
import type { Collection, Storage } from "../storage";
import { isHeavyMedia, type LocalMediaStore } from "../uploads";

/** A file handed over, as bytes or a pre-staged local file on disk. */
export type Attachment =
	| {
			/** What it was called, kept in the stored name so the files stay apart. */
			name: string;
			mimeType?: string;
			bytes: Uint8Array;
	  }
	| {
			/** What it was called, kept in the stored name so the files stay apart. */
			name: string;
			mimeType?: string;
			/** Pre-staged file on disk from `/api/uploads`, moved without buffering in RAM. */
			stagedPath: string;
			size: number;
			/** Removes the staging directory once moved or discarded. */
			dispose?: () => Promise<void>;
	  };

/**
 * The folder of files that belong to a task: a queued task's beside its
 * record, in `tasks/7/`, and a started task's in `tasks/7/started/`.
 * Under `.git/splates`, so nothing here is ever committed and every tree can
 * open what it holds.
 */
export class Attachments {
	private readonly files: Collection;
	/** Where the disk keeps the files, which a path is checked against. */
	readonly dir: string;

	constructor(
		private readonly storage: Storage,
		private readonly key: string,
		private readonly ids: IdProvider = new UuidProvider(),
		private readonly media: LocalMediaStore | null = null,
		private readonly fs: Fs | null = null,
	) {
		this.files = storage.collection(key);
		this.dir = storage.locate(key);
	}

	/** Copies each file in, returning the absolute path each was stored at. */
	async store(files: Attachment[]): Promise<string[]> {
		const stored: string[] = [];
		let wroteHeavy = false;
		for (const file of files) {
			const name = `${this.ids.next()}-${safe(file.name)}`;
			const size = "stagedPath" in file ? file.size : file.bytes.length;
			const heavy =
				this.media !== null &&
				isHeavyMedia(file.mimeType ?? "", file.name, size);
			if (heavy && this.media !== null) {
				const relKey = `${this.key}/${name}`;
				const path =
					"stagedPath" in file
						? await this.media.putFromFile(relKey, file.stagedPath)
						: await this.media.putBytes(relKey, file.bytes);
				if ("stagedPath" in file) {
					await file.dispose?.();
				}
				wroteHeavy = true;
				stored.push(path);
			} else {
				const bytes =
					"stagedPath" in file
						? await (this.fs ?? new NodeFs()).readBytes(file.stagedPath)
						: file.bytes;
				await this.files.writeBytes(name, bytes);
				if ("stagedPath" in file) {
					await file.dispose?.();
				}
				stored.push(await this.opened(name));
			}
		}
		if (wroteHeavy && this.media !== null) {
			void this.media.prune().catch(() => {});
		}
		return stored;
	}

	/**
	 * Stores `bytes` under the exact filename `name` if not already present,
	 * returning the absolute path where it is kept.
	 */
	async storeNamed(name: string, bytes: Uint8Array): Promise<string> {
		const clean = safe(name);
		const entries = await this.files.entries();
		if (!entries.some((entry) => entry.name === clean)) {
			await this.files.writeBytes(clean, bytes);
		}
		return this.opened(clean);
	}

	/** Each file stored here, by absolute path, with its size in bytes. */
	async held(): Promise<{ path: string; bytes: number }[]> {
		return Promise.all(
			(await this.files.entries()).map(async ({ name, size }) => ({
				path: await this.opened(name),
				bytes: size,
			})),
		);
	}

	/**
	 * Whether `path` is one of this folder's files, where the disk keeps it or
	 * where `held` handed it out, and not a way out of the folder.
	 */
	async owns(path: string): Promise<boolean> {
		if (resolve(path).startsWith(`${resolve(this.dir)}/`)) {
			return true;
		}
		if (
			this.media !== null &&
			resolve(path).startsWith(
				`${resolve(this.media.filesDir, this.key)}${sep}`,
			)
		) {
			return true;
		}
		const name = basename(path);
		const names = (await this.files.entries()).map((entry) => entry.name);
		return names.includes(name) && (await this.opened(name)) === resolve(path);
	}

	/** Deletes the files given that are this folder's; others are left alone. */
	async remove(paths: string[]): Promise<void> {
		for (const path of paths) {
			if (this.media?.owns(path)) {
				await this.media.removeOwned(path);
			} else if (await this.owns(path)) {
				await this.files.remove(basename(path));
			}
		}
	}

	/** Where an agent on this machine opens the file kept under `name`. */
	private opened(name: string): Promise<string> {
		return this.storage.materialize(`${this.key}/${name}`);
	}

	/** Deletes the folder and everything in it. */
	async clear(): Promise<void> {
		await this.storage.remove(this.key);
		await this.media?.remove(this.key);
	}
}

/**
 * Reads files named on the command line, relative to the current directory or
 * absolute, refusing the whole command over one that cannot be read.
 */
export async function readFiles(
	{ fs, ps }: { fs: Fs; ps: Ps },
	paths: string[],
): Promise<{ name: string; bytes: Uint8Array }[]> {
	const read: { name: string; bytes: Uint8Array }[] = [];
	for (const given of paths) {
		const path = resolve(ps.cwd(), given);
		const bytes = await fs.readBytes(path).catch(() => null);
		if (bytes === null) {
			fail("usage", `cannot read ${path}: nothing was changed`, {
				file: path,
			});
		}
		read.push({ name: basename(path), bytes });
	}
	return read;
}

/**
 * A stored name that survives being written into a one-line reply: paths are
 * separated by spaces there, so nothing in them may be one.
 */
function safe(name: string): string {
	return basename(name).replace(/[^\w.-]+/g, "-") || "attachment";
}
