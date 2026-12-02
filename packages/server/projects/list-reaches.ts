import type { Logger } from "core/log";
import type { Git } from "../git";
import type { Projects } from "./projects";

/**
 * `splates projects list`: each other project, with what it may do in the one
 * `git` is in, and what that one may do there.
 */
export async function listReaches(
	{ projects, git, log }: { projects: Projects; git: Git; log: Logger },
	{ json = false }: { json?: boolean } = {},
): Promise<void> {
	const others = (await projects.list()).filter(
		(each) => each.root !== git.root,
	);
	const rows = await Promise.all(
		others.map(async ({ slug, root, gone }) => ({
			slug,
			root,
			gone,
			here: await projects.reach(root, git.root),
			there: await projects.reach(git.root, root),
		})),
	);
	if (json) {
		log.info(JSON.stringify(rows));
		return;
	}
	if (rows.length === 0) {
		log.info("no other splates project is on this machine");
		return;
	}
	log.info(
		rows
			.map(
				(row) =>
					`#${row.slug}  ${row.root}${row.gone ? " (gone)" : ""}\n  here: ${row.here}  there: ${row.there}`,
			)
			.join("\n"),
	);
}
