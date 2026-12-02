import type { Logger } from "core/log";
import type { Ps } from "core/system";
import { fail } from "../exit";
import type { Git } from "../git";
import type { Projects, Reach } from "./projects";

/**
 * `splates projects grant`: lets agents of the project `slug` names do as much
 * as `reach` in the one `git` is in. The person's call alone, so an agent is
 * refused: it asks the user to run it.
 */
export async function grantReach(
	{
		projects,
		git,
		log,
		ps,
	}: { projects: Projects; git: Git; log: Logger; ps: Ps },
	slug: string,
	reach: Reach,
): Promise<void> {
	const asking = ps.env("SPLATES_CONVERSATION") ?? ps.env("SPLATES_STARTED_BY");
	if (asking !== undefined) {
		const here =
			(await projects.list()).find((each) => each.root === git.root)?.slug ??
			git.root;
		fail(
			"not_granted",
			`a grant is the user's to give: ask the user to run \`splates projects grant ${slug} ${reach}\` in ${here}`,
			{ project: slug, reach },
		);
	}
	const other = await projects.named(slug);
	await projects.grant(git.root, other.root, reach);
	log.info(`#${other.slug} may now ${GRANTED[reach]} here`);
}

/** What `grantReach` says a project may now do. */
const GRANTED: Record<Reach, string> = {
	read: "only read",
	queue: "add tasks to the queue",
	tasks: "hand out tasks",
};
