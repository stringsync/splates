import type { Logger } from "core/log";
import { ProjectSkills } from "core/skills";
import type { Fs, Ps } from "core/system";

/**
 * The repository splates's skill comes from: each release is a tag in it, and
 * the skill its `skills/splates/SKILL.md`, which `bunx skills add` finds.
 */
const SOURCE = "stringsync/splates";

/** The skills a project at `root` has, installing splates's from `SOURCE`. */
export function projectSkills(
	root: string,
	deps: { fs: Fs; ps: Ps; log: Logger },
): ProjectSkills {
	return new ProjectSkills(root, { ...deps, source: SOURCE });
}
