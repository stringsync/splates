/** One task an agent queued on its own, as its `## 🤖 Queued` heading says. */
export interface QueuedTask {
	id: number;
	subject: string;
	/** The agent's one-line `Why:`, empty when it wrote none. */
	why: string;
}

/** One lane an agent queued on its own, as its `## 🤖 Queued lane` heading says. */
export interface QueuedLane {
	id: number;
	name: string;
	/** The agent's one-line `Why:`, empty when it wrote none. */
	why: string;
}

/** The tasks or lane(s) an agent's reply queued, drawn as one card. */
export interface QueuedCard {
	tasks: QueuedTask[];
	lane?: QueuedLane;
	lanes?: QueuedLane[];
}

/** The lanes `card` names, whether single (`lane`) or grouped (`lanes`). */
export function queuedLanesOf(card: QueuedCard): QueuedLane[] {
	if (card.lanes !== undefined && card.lanes.length > 0) {
		return card.lanes;
	}
	return card.lane !== undefined ? [card.lane] : [];
}

/** Older skills wrote a sprout where the robot is now. */
const QUEUED = /^## (?:🤖|🌱) Queued #(\d+):[ \t]*(.*?)[ \t]*$/;
const QUEUED_LANE = /^## (?:🤖|🌱) Queued lane #?(\d+):[ \t]*(.*?)[ \t]*$/;
const WHY = /^Why:[ \t]*(.+?)[ \t]*$/m;

/** Whether `line` is a `## 🤖 Queued #<n>: <subject>` or `## 🤖 Queued lane <n>: <name>` heading. */
export function isQueuedTitle(line: string): boolean {
	return QUEUED.test(line) || QUEUED_LANE.test(line);
}

/** The task or lane a queued heading `line` names, with its `Why:` read from `body`. */
export function queuedCardOf(line: string, body: string): QueuedCard | null {
	const task = QUEUED.exec(line);
	if (task !== null) {
		return {
			tasks: [
				{
					id: Number(task[1]),
					subject: task[2] as string,
					why: WHY.exec(body)?.[1] ?? "",
				},
			],
		};
	}
	const lane = QUEUED_LANE.exec(line);
	if (lane !== null) {
		return {
			tasks: [],
			lane: {
				id: Number(lane[1]),
				name: lane[2] as string,
				why: WHY.exec(body)?.[1] ?? "",
			},
		};
	}
	return null;
}

/**
 * `items` with each run of adjacent queued-task cards joined into one and each
 * run of adjacent queued-lane cards joined into one, so one reply draws a
 * single continuous tree while standalone tasks and lanes stay separate.
 */
export function groupQueued<T extends { type: string }>(
	items: T[],
	isQueued: (item: T) => QueuedCard | null,
	join: (card: QueuedCard) => T,
): T[] {
	const out: T[] = [];
	let taskRun: QueuedTask[] | null = null;
	let laneRun: QueuedLane[] | null = null;
	const flushLanes = () => {
		if (laneRun === null) {
			return;
		}
		out.push(
			join(
				laneRun.length === 1
					? { tasks: [], lane: laneRun[0] as QueuedLane }
					: { tasks: [], lanes: laneRun },
			),
		);
		laneRun = null;
	};
	for (const item of items) {
		const card = isQueued(item);
		if (card === null) {
			flushLanes();
			taskRun = null;
			out.push(item);
			continue;
		}
		const lanes = queuedLanesOf(card);
		if (lanes.length > 0) {
			taskRun = null;
			if (laneRun === null) {
				laneRun = [...lanes];
			} else {
				laneRun.push(...lanes);
			}
			continue;
		}
		flushLanes();
		if (taskRun === null) {
			taskRun = [...card.tasks];
			out.push(join({ tasks: taskRun }));
		} else {
			taskRun.push(...card.tasks);
		}
	}
	flushLanes();
	return out;
}
