import { SKILLS_DIR, versionOf } from "core/skills";
import type { Fs } from "core/system";

/** The installed splates skill's version, or null when absent or unreadable. */
export function installedVersion(fs: Fs, root: string): Promise<string | null> {
	return fs
		.read(`${root}/${SKILLS_DIR}/splates/SKILL.md`)
		.then(versionOf)
		.catch((): null => null);
}
