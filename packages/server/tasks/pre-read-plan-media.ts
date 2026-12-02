import type { Fs } from "core/system";
import { findInlineMedia, readValidatedMedia } from "../artifacts";

/**
 * Pre-reads validated local media referenced in `plan` before a worktree is
 * removed so relative or worktree-local media survives archiving into `Finished`.
 */
export async function preReadPlanMedia(
	fs: Fs,
	plan: string,
	worktree: string,
	{
		isOwned,
		maxFileBytes,
		maxTotalBytes,
	}: {
		isOwned: (path: string) => boolean;
		maxFileBytes: number;
		maxTotalBytes: number;
	},
): Promise<Map<string, Uint8Array>> {
	const read = new Map<string, Uint8Array>();
	if (!plan.includes("![")) {
		return read;
	}
	let total = 0;
	for (const ref of findInlineMedia(plan, worktree)) {
		if (read.has(ref.resolved) || isOwned(ref.resolved)) {
			continue;
		}
		const valid = await readValidatedMedia(fs, ref.resolved, maxFileBytes);
		if (valid === null || total + valid.bytes.length > maxTotalBytes) {
			continue;
		}
		read.set(ref.resolved, valid.bytes);
		total += valid.bytes.length;
	}
	return read;
}
