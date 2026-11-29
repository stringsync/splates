import type { Fs } from "core/system";
import { z } from "zod";

/**
 * The file an exclusive lease is announced in while it drains or runs, beside
 * the premerge locks in the machine's home, so a merge gate in any process
 * waits for it before it asks for the premerge lock.
 */
export const LEASE_MARKER = "exclusive-lease.json";

export const LeaseMarker = z.object({
	id: z.string(),
	label: z.string(),
	/**
	 * When the marker lapses, as epoch ms, unless the server writes it again:
	 * one left by a server that died holds nothing for long.
	 */
	until: z.number(),
});
export type LeaseMarker = z.infer<typeof LeaseMarker>;

/** How long a written marker holds before it lapses unless written again. */
export const MARKER_HOLDS_MS = 15_000;

/** The lease announced at `path` and not lapsed at `now`, or null. */
export async function announcedLease(
	fs: Pick<Fs, "exists" | "read">,
	path: string,
	now: number,
): Promise<LeaseMarker | null> {
	if (!(await fs.exists(path).catch(() => false))) {
		return null;
	}
	const text = await fs.read(path).catch(() => null);
	if (text === null) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	const marker = LeaseMarker.safeParse(parsed);
	return marker.success && marker.data.until > now ? marker.data : null;
}

/** Writes and clears the marker at `path`. */
export class LeaseMarkerFile {
	constructor(
		private readonly fs: Pick<Fs, "write" | "rm" | "rename">,
		private readonly path: string,
	) {}

	async write(marker: LeaseMarker | null): Promise<void> {
		if (marker === null) {
			await this.fs.rm(this.path, { force: true });
			return;
		}
		// Renamed into place, so a reader never sees half of it.
		const staged = `${this.path}.${marker.id}.tmp`;
		await this.fs.write(staged, JSON.stringify(marker));
		await this.fs.rename(staged, this.path);
	}
}
