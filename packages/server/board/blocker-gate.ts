import { elsewhereName, holding } from "./elsewhere-standing";
import type { Tasks } from "./tasks";

/**
 * The blockers of the board task that started task `task` took that have not
 * ended, as `#12 Subject` lines (`wren #404` for one of another project); empty
 * when it has none, took no board task, or each has merged or gone.
 */
export async function openBlockers(
	tasks: Tasks,
	task: string,
): Promise<string[]> {
	const [held] = await tasks.takenBy(task);
	if (held === undefined) {
		return [];
	}
	const all = await tasks.all();
	const local = held.blockedBy.flatMap((id) => {
		const other = all.find((each) => each.id === id);
		return other === undefined ? [] : [`#${other.id} ${other.subject}`];
	});
	const elsewhere = held.blockedElsewhere
		.filter(holding)
		.map((blocker) => elsewhereName(blocker));
	return [...local, ...elsewhere];
}
