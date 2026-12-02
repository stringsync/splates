import type { Facts, Journal } from "../records";
import type { LaneRecord } from "./lanes";
import type { Tasks } from "./tasks";

/** What `dropLane` is asked for. */
export interface DropLaneOptions {
	/** Removes the lane only when no task is in it. */
	emptyOnly?: boolean;
}

/** Starts an empty lane called `name`, after the others. */

export interface LaneUpdateOptions {
	/** What it is called from now on. */
	name?: string;
	/** Where it goes among the lanes, 1 the first; the others close up around it. */
	position?: number;
	/** The board it moves to, at `position` there or last; it stays on its own when absent. */
	board?: number;
}

/** Calls a lane by another name, or moves it among the others. */

/** What a lane update changed, for the event: only the parts it was asked to. */
export function laneUpdated(
	id: number,
	record: LaneRecord,
	{ name, position, board }: LaneUpdateOptions,
): Facts["lane update"] {
	return {
		lane: id,
		name: record.name,
		changed: {
			...(name === undefined ? {} : { name }),
			...(position === undefined ? {} : { position }),
			...(board === undefined ? {} : { board }),
		},
	};
}

/** Removes lane `id` through `drop` and journals its name and the tasks it left in no lane. */
export async function recordLaneRemove(
	journal: Journal,
	tasks: Tasks,
	id: number,
	drop: () => Promise<void>,
): Promise<void> {
	let before: Facts["lane remove"] | undefined;
	await journal.record(
		"lane remove",
		null,
		async () => {
			const name = (await tasks.lanes()).find((each) => each.id === id)?.name;
			before = {
				lane: id,
				name: name ?? "",
				tasks: (await tasks.all())
					.filter((task) => task.state.lane === id)
					.map((task) => task.state.id),
			};
			await drop();
		},
		() => before ?? { lane: id, name: "", tasks: [] },
	);
}
