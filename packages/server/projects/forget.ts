import { color, type Logger } from "core/log";
import type { Git } from "../git";
import type { Projects } from "./projects";

/**
 * Takes this repository off the registry, so `splates server` no longer offers it:
 * its records stay, and `splates init` brings it back.
 */
export async function forget({
	git,
	projects,
	log,
}: {
	git: Git;
	projects: Projects;
	log: Logger;
}): Promise<void> {
	if (await projects.forget(git.root)) {
		log.info(`${color.green("forgot")} ${git.root} in the project registry`);
		return;
	}
	log.info(`${color.green("unchanged")} ${git.root} is not registered`);
}
