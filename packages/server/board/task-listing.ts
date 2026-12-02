import { color, type Logger } from "core/log";
import { age } from "../age";
import { pickLabel } from "../models";
import { table } from "../table";
import { BACKLOG_LANE, ungroomed } from "./backlog";
import { cleared, deferralBlockers } from "./deferral";
import {
	type ElsewhereBlockerNow,
	type ElsewhereBoards,
	ElsewhereStanding,
	elsewhereLine,
	elsewhereName,
} from "./elsewhere-standing";
import {
	blockersOf,
	followers,
	isReady,
	lane,
	mentioned,
	removedLine,
} from "./lanes";
import { cameFrom, type TaskRecord } from "./task";
import type { Tasks } from "./tasks";

interface TaskListOptions {
	/** Print the tasks as JSON instead of a table. */
	json?: boolean;
	/** Only those no task has taken: the ones free to pick up. */
	open?: boolean;
	/**
	 * Only those free to start now: nobody has taken them, and nothing they
	 * is blocked by is still open.
	 */
	ready?: boolean;
	/** This project's slug, when listed from another: ids are then written `slug #N`. */
	project?: string;
}

interface TaskShowOptions {
	/** Print the task as JSON instead of prose. */
	json?: boolean;
	/** The other projects' slugs, whose tasks a `wren #4` names, not this one's. */
	others?: readonly string[];
	/** This project's slug, when shown from another: the task is then written `slug #N`. */
	project?: string;
	/**
	 * The other projects' boards, to say where its blockers there stand and
	 * which of their tasks wait on it; without them, as its record says.
	 */
	boards?: ElsewhereBoards;
	/** This project's main tree, which the other projects' tasks name it by. */
	root?: string;
}

export class TaskListing {
	readonly #deps: { tasks: Tasks; log: Logger };

	constructor(deps: { tasks: Tasks; log: Logger }) {
		this.#deps = deps;
	}

	async list({
		json = false,
		open = false,
		ready = false,
		project,
	}: TaskListOptions = {}): Promise<void> {
		const { tasks, log } = this.#deps;
		const every = await tasks.all();
		const listed = every.filter(
			(task) =>
				(!open || task.takenBy === null) && (!ready || isReady(task.state)),
		);
		if (json) {
			log.info(
				JSON.stringify(
					listed.map((task) => task.state),
					null,
					"\t",
				),
			);
			return;
		}
		if (every.length === 0) {
			log.info("no tasks: `splates task add <subject>` queues work for later");
			return;
		}
		if (listed.length === 0) {
			log.info(
				ready
					? "no ready tasks: each is taken or blocked by one still open, see `splates task list`"
					: "no open tasks: every one is taken, see `splates task list`",
			);
			return;
		}
		log.info(
			table(
				[
					"POS",
					"ID",
					"PROJECT",
					"SUBJECT",
					"STAGE",
					"BLOCKED BY",
					"LANE",
					"FROM",
					"AGE",
					"TAKEN BY",
					"FILES",
				],
				listed.map((task) => [
					String(task.position),
					project === undefined ? String(task.id) : `${project} #${task.id}`,
					task.scope ?? "",
					task.subject,
					task.state.stage,
					[
						...task.blockedBy,
						...task.blockedElsewhere
							.filter(
								(blocker) => blocker.landed === undefined && !blocker.lost,
							)
							.map((blocker) => elsewhereName(blocker).replace(" ", "")),
					].join(","),
					task.lane === null ? "" : String(task.lane),
					cameFrom(task.state) ?? "",
					age(task.state.createdAt),
					task.takenBy ?? "",
					task.files.length === 0 ? "" : String(task.files.length),
				]),
			),
		);
	}

	async show(
		id: number,
		{ json = false, others = [], project, boards, root }: TaskShowOptions = {},
	): Promise<void> {
		const { tasks, log } = this.#deps;
		const task = await tasks.find(id);
		const elsewhere =
			boards === undefined
				? task.blockedElsewhere.map(
						(blocker): ElsewhereBlockerNow => ({
							...blocker,
							slug: elsewhereName(blocker).split(" ")[0] ?? "",
							status: blocker.landed
								? "merged"
								: blocker.lost
									? "removed"
									: "unknown",
						}),
					)
				: await new ElsewhereStanding(boards).of(task.state);
		const following =
			boards === undefined || root === undefined
				? []
				: (await boards.following(root).catch(() => [])).filter(
						(other) => other.blocker === task.id,
					);
		if (json) {
			log.info(
				JSON.stringify(
					{
						...task.state,
						...(elsewhere.length === 0 ? {} : { blockedElsewhere: elsewhere }),
						...(following.length === 0 ? {} : { blockingElsewhere: following }),
					},
					null,
					"\t",
				),
			);
			return;
		}
		const states = (await tasks.all()).map((each) => each.state);
		// How another task stands, in a few words: where it runs, who has it.
		const where = (other: TaskRecord) =>
			[
				other.lane === null ? null : `lane ${other.lane}`,
				other.takenBy === null ? null : `taken by ${other.takenBy}`,
			].filter(Boolean);
		const named = (other: TaskRecord) => {
			const said = where(other);
			return `#${other.id} ${other.subject}${said.length === 0 ? "" : ` (${said.join(", ")})`}`;
		};
		const records = await tasks.lanes();
		const record = records.find((each) => each.id === task.lane);
		const steps = record === undefined ? [] : lane(states, record).todos;
		const step = steps.findIndex((other) => other.id === task.id);
		const lines = [
			`${color.bold(project === undefined ? `task ${task.id}` : `${project} #${task.id}`)} ${task.subject}`,
			// The name to start it under: `splates add <slug> --task <n>`.
			...(task.state.slug === undefined
				? []
				: [`  slug:      ${task.state.slug}`]),
			...(task.scope === null ? [] : [`  project:   ${task.scope}`]),
			`  position:  ${task.position}`,
			`  stage:     ${task.state.stage}`,
			// So whoever starts it knows whether grooming is still to do.
			`  groomed:   ${ungroomed(task.state) ? "no, groom it before work on it" : task.lane === BACKLOG_LANE ? "yes, it was groomed and stays in Backlog" : "yes, it is in a lane"}`,
			`  from:      ${cameFrom(task.state) ?? "added by hand"}`,
			`  taken by:  ${task.takenBy ?? "nobody yet"}`,
			...(task.state.assignee === undefined
				? []
				: [`  assignee:  ${pickLabel(task.state.assignee)}`]),
			...(task.lane === null
				? []
				: [
						`  lane:      ${task.lane} ${record?.name ?? ""}, step ${step + 1} of ${steps.length}`,
					]),
			...blockersOf(states, task.state).map(
				(wait) =>
					`  blocked by: ${named(states.find((other) => other.id === wait.id) as TaskRecord)}`,
			),
			...(task.state.blockersLanded ?? []).map((landed) =>
				landed.fired === undefined
					? `  landed:    #${landed.id} ${landed.subject}, as ${landed.commit}`
					: `  landed:    #${landed.id} ${landed.subject}, closed when ${landed.fired.signal} was fired at ${landed.fired.at}`,
			),
			...((task.state.blockersLost ?? []).length === 0
				? []
				: [`  note:      ${removedLine(task.state)}`]),
			...elsewhere.map((blocker) => `  blocked by: ${elsewhereLine(blocker)}`),
			...followers(states, task.id).map(
				(other) => `  blocking:  ${named(other)}`,
			),
			...following.map(
				(other) =>
					`  blocking:  ${elsewhereName(other)} ${other.subject} (${other.stage}, in another project)`,
			),
			`  age:       ${age(task.state.createdAt)}`,
			...task.files.map((path) => `  file:      ${path}`),
			...deferredLines(task.state, states, elsewhere),
		];
		// A mention of a task that has gone reads as if it were still there, so
		// each is said to be open or gone: ids never come back, and a gone one has
		// merged or been removed.
		const mentions = mentioned(`${task.subject}\n${task.text}`, others).filter(
			(id) => id !== task.id,
		);
		for (const id of mentions) {
			const other = states.find((each) => each.id === id);
			lines.push(
				`  mentions:  ${other ? named(other) : `#${id}, gone: merged or removed`}`,
			);
		}
		if (task.text !== "") {
			lines.push("", task.text);
		}
		log.info(lines.join("\n"));
	}
}

/**
 * Why `task`'s work was last deferred and each blocker it named, checked off
 * once cleared, so whoever takes it again starts from there.
 */
function deferredLines(
	task: TaskRecord,
	states: TaskRecord[],
	elsewhere: readonly ElsewhereBlockerNow[],
): string[] {
	if (task.deferred === undefined) {
		return [];
	}
	const { deferred } = task;
	const blockers = deferralBlockers(task, states, elsewhere).map(
		(blocker) =>
			`    [${cleared(blocker) ? "x" : " "}] ${blocker.project === undefined ? `#${blocker.id}` : elsewhereName({ ...blocker, project: blocker.project })} ${blocker.subject} (${blocker.status})`,
	);
	const intent =
		deferred.tasks.length > 0
			? deferred.destination === "board"
				? "blocked, on board"
				: "blocked"
			: deferred.destination === "board"
				? deferred.fallback
					? "returned to board, queue was empty"
					: "returned to board"
				: deferred.destination === "queue"
					? "back of queue"
					: "";
	const tag = intent === "" ? "" : ` (${intent})`;
	const why = deferred.why === "" ? "" : `: ${deferred.why}`;
	return [
		`  deferred:  from ${deferred.task}, ${age(deferred.at)} ago${tag}${why}`,
		...blockers,
	];
}
