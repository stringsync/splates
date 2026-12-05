import { extname } from "node:path";
import type { Fs } from "core/system";
import { mediaPath, readChangelogPage } from "./changelog";

const TYPES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".mp4": "video/mp4",
};

/**
 * What the Changelog page calls: `GET /api/changelog?folder=&cursor=`
 * reads one page of the project folders' `changelog/`s, and `GET /api/changelog/media?folder=&file=` serves
 * a picture from one's `changelog/media`.
 */
export class ChangelogRoutes {
	readonly #fs: Fs;
	readonly #root: string;

	constructor(fs: Fs, root: string) {
		this.#fs = fs;
		this.#root = root;
	}

	readonly changelog = async (request: Request): Promise<Response> => {
		const query = new URL(request.url).searchParams;
		return Response.json(
			await readChangelogPage(this.#fs, this.#root, {
				project: query.get("folder") ?? undefined,
				cursor: query.get("cursor") ?? undefined,
			}),
		);
	};

	readonly changelogMedia = async (request: Request): Promise<Response> => {
		const query = new URL(request.url).searchParams;
		const path = mediaPath(
			this.#root,
			query.get("folder") ?? "",
			query.get("file") ?? "",
		);
		if (path === undefined || !(await this.#isFile(path))) {
			return new Response("not found", { status: 404 });
		}
		return new Response(
			new Blob([new Uint8Array(await this.#fs.readBytes(path))]),
			{
				headers: {
					"content-type":
						TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
					"cache-control": "no-cache",
				},
			},
		);
	};

	async #isFile(path: string): Promise<boolean> {
		try {
			return !(await this.#fs.stat(path)).isDirectory();
		} catch {
			return false;
		}
	}
}
