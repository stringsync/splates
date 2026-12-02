import type { Logger } from "core/log";
import type { Fs, Ps } from "core/system";
import { typeConfig } from "../config/type-config";
import { RUNNING } from "./release";
import { projectSkills } from "./skills";

/**
 * Brings what the tree at `root` holds of splates up to `release`, this one
 * by default: its splates skill, through `bunx skills add` from the
 * release's tag, and an older config moved to where this one reads it. The
 * records and any server serving them are left alone, so it suits a task's
 * worktree, where a ship's bump runs it once the new splates is installed.
 */
export async function refresh({
	root,
	fs,
	ps,
	log,
	release,
}: {
	/** The tree to bring up: the main tree, or a task's worktree. */
	root: string;
	fs: Fs;
	ps: Ps;
	log: Logger;
	release?: string;
}): Promise<void> {
	const skills = projectSkills(root, { fs, ps, log });
	await skills.add(["splates"], release ?? RUNNING);
	await typeConfig({ root, fs, log });
}
