import { dirname } from "node:path";
import { UuidProvider } from "core/id";
import type { Fs } from "core/system";

const idProvider = new UuidProvider();

/** Reads and writes files through `fs` so no one sees half of one. */
export class AtomicFiles {
	constructor(private readonly fs: Fs) {}

	/**
	 * Writes `data` to `path` through a file beside it renamed into place, so a
	 * reader, or a crash mid-write, never leaves half of it there.
	 */
	async replace(path: string, data: string | Uint8Array): Promise<void> {
		await this.fs.mkdir(dirname(path));
		const tmp = `${path}.${idProvider.next()}.tmp`;
		try {
			await (typeof data === "string"
				? this.fs.write(tmp, data)
				: this.fs.writeBytes(tmp, data));
			await this.fs.rename(tmp, path);
		} catch (error) {
			await this.fs.rm(tmp, { force: true }).catch(() => {});
			throw error;
		}
	}

	/**
	 * What `read` gives of `path`, or null when nothing is there: an error
	 * reading a file that is there is still thrown, so a store never takes an
	 * unreadable file for a missing one and writes over it. A file another
	 * writer moved into place after the read missed it is read again.
	 */
	async readIfThere<T>(
		path: string,
		read: (path: string) => Promise<T>,
	): Promise<T | null> {
		try {
			return await read(path);
		} catch {
			if (await this.fs.exists(path)) {
				return read(path);
			}
			return null;
		}
	}
}
