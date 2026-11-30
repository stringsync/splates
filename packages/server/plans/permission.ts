import type { TaskRecord } from "../board";

/** Whether the board has queued or started every task a queue card names. */
export function queueIsSettled(
	proposal: PermissionProposal,
	todos: readonly TaskRecord[],
): boolean {
	const { lane, tasks } = proposal;
	const mine =
		lane === null
			? tasks.flatMap((id) => todos.filter((todo) => todo.id === id))
			: todos.filter((todo) => todo.lane === lane);
	const byTask = lane === null || mine.length === 1;
	return mine
		.filter((todo) => todo.takenBy === null)
		.every(
			(todo) =>
				todo.stage === "queued" || (!byTask && todo.unqueuedFor !== undefined),
		);
}

/** Whether `line` titles a permission card. */
export function asksPermission(line: string): boolean {
	return [QUEUE_HEADING, RUN_PERMISSION].some((each) => each.test(line));
}

/** What the permission card titled `line`, with `body` under it, asks; null for any other line. */
export function permissionOf(
	line: string,
	body: string,
): PermissionProposal | null {
	const run = RUN_PERMISSION.exec(line);
	if (run !== null) {
		const rows = body.split("\n");
		const at = rows.findIndex((each) => RUN_COMMAND.test(each));
		const command =
			at < 0 ? "" : (RUN_COMMAND.exec(rows[at] as string)?.[1] as string);
		const reasons = rows.flatMap((each) => RUN_REASON.exec(each)?.[1] ?? []);
		return {
			action: "run-command",
			lane: null,
			tasks: [],
			title: run[1] || null,
			body: rows
				.filter((each, index) => index !== at && !RUN_REASON.test(each))
				.join("\n")
				.replace(/^\n+|\s+$/g, ""),
			command,
			// One reason line only: a second, however it reads, is no promise.
			...(reasons.length === 1
				? { reason: (reasons[0] as string).toLowerCase() }
				: {}),
		};
	}
	const queue = QUEUE_HEADING.exec(line);
	if (queue !== null) {
		const rawTarget = (queue[1] ?? "").trim();
		const explicitTitle = queue[2]?.trim() || null;
		const fromHeading = parseHeadingTarget(rawTarget);
		const { target: fromCommand, body: cleanedBody } =
			extractQueueCommand(body);
		const resolved = fromCommand ?? fromHeading;
		if (resolved === null) {
			return null;
		}
		const project = fromCommand?.project ?? fromHeading?.project;
		const title =
			explicitTitle ??
			(fromHeading === null && rawTarget !== "" ? rawTarget : null);
		return {
			action: "queue",
			lane: resolved.lane,
			tasks: resolved.tasks,
			...(project === undefined ? {} : { project }),
			title,
			body: cleanedBody,
		};
	}
	return null;
}

interface QueueTarget {
	lane: number | null;
	tasks: number[];
	project?: string;
}

/** Maximum span expanded for a numeric task range in a heading, to guard against typos. */
const MAX_TASK_RANGE = 200;

/** Parses the target portion of a queue heading (`lane 7`, `wren #404`, `#5085-#5095`, `#12 and #14`). */
function parseHeadingTarget(raw: string): QueueTarget | null {
	if (raw === "") {
		return null;
	}
	const laneMatch = LANE_TARGET.exec(raw);
	if (laneMatch !== null) {
		return {
			lane: Number(laneMatch[2]),
			tasks: [],
			...(laneMatch[1] === undefined ? {} : { project: laneMatch[1] }),
		};
	}
	let rest = raw;
	let project: string | undefined;
	const keyword = /^tasks?[ \t]+/i.exec(rest);
	if (keyword !== null) {
		rest = rest.slice(keyword[0].length);
	} else {
		const prefixed = /^([A-Za-z][\w.-]*)[ \t]+(.+)$/.exec(rest);
		if (prefixed !== null) {
			const candidate = prefixed[1] as string;
			const after = (prefixed[2] as string).replace(/^tasks?[ \t]+/i, "");
			if (parseTaskSpec(after) !== null) {
				project = candidate;
				rest = after;
			}
		}
	}
	const tasks = parseTaskSpec(rest);
	if (tasks === null || tasks.length === 0) {
		return null;
	}
	return {
		lane: null,
		tasks,
		...(project === undefined ? {} : { project }),
	};
}

/** Parses a task list or range specification (`#12, #14`, `#5085-#5095`, `#1 and #2`, `#1 #2`). */
function parseTaskSpec(spec: string): number[] | null {
	let remaining = spec.trim();
	if (remaining === "") {
		return null;
	}
	const ids: number[] = [];
	const seen = new Set<number>();
	const add = (id: number) => {
		if (!seen.has(id)) {
			seen.add(id);
			ids.push(id);
		}
	};
	while (remaining !== "") {
		const item = TASK_ITEM.exec(remaining);
		if (item === null) {
			return null;
		}
		const start = Number(item[1]);
		if (item[2] !== undefined) {
			const end = Number(item[2]);
			if (end < start || end - start > MAX_TASK_RANGE) {
				return null;
			}
			for (let id = start; id <= end; id += 1) {
				add(id);
			}
		} else {
			add(start);
		}
		remaining = remaining.slice(item[0].length);
		if (remaining === "") {
			break;
		}
		const sep = TASK_SEP.exec(remaining);
		if (sep === null) {
			return null;
		}
		remaining = remaining.slice(sep[0].length);
		if (remaining === "") {
			return null;
		}
	}
	return ids.length > 0 ? ids : null;
}

/** Extracts a `splates queue add` or `splates lane queue` command from `body` and strips its lines. */
function extractQueueCommand(body: string): {
	target: QueueTarget | null;
	body: string;
} {
	const rows = body.split("\n");
	const drop = new Set<number>();
	const commands: string[] = [];
	for (let i = 0; i < rows.length; i += 1) {
		const row = rows[i] as string;
		const fence = /^[ \t]*(```|~~~)/.exec(row);
		if (fence !== null) {
			const marker = fence[1] as string;
			let close = -1;
			for (let j = i + 1; j < rows.length; j += 1) {
				if ((rows[j] as string).trim().startsWith(marker)) {
					close = j;
					break;
				}
			}
			if (close !== -1) {
				const inner = rows
					.slice(i + 1, close)
					.map((line) => line.trim())
					.filter((line) => line !== "");
				if (inner.length > 0 && inner.every((line) => SPLATES_CMD.test(line))) {
					commands.push(...inner);
					for (let k = i; k <= close; k += 1) {
						drop.add(k);
					}
				}
				i = close;
				continue;
			}
		}
		const inline = INLINE_COMMAND_LINE.exec(row);
		if (inline !== null) {
			commands.push((inline[1] as string).trim());
			drop.add(i);
		}
	}
	const target = parseQueueCommands(commands);
	const cleaned = rows
		.filter((_, index) => !drop.has(index))
		.join("\n")
		.replace(/^\n+|\s+$/g, "")
		.replace(/\n{3,}/g, "\n\n");
	return { target, body: cleaned };
}

/** Parses one or more `splates queue add` / `splates lane queue` command strings. */
function parseQueueCommands(commands: readonly string[]): QueueTarget | null {
	let lane: number | null = null;
	const tasks: number[] = [];
	const seen = new Set<number>();
	let project: string | undefined;
	for (const raw of commands) {
		for (const segment of raw.split(/\s*(?:&&|;)\s*/)) {
			const match = SPLATES_CMD.exec(segment.trim());
			if (match === null) {
				continue;
			}
			const tokens = (match[1] ?? "").trim().split(/\s+/).filter(Boolean);
			const args: string[] = [];
			for (let i = 0; i < tokens.length; i += 1) {
				const token = tokens[i] as string;
				if (
					(token === "--project" || token === "-p") &&
					i + 1 < tokens.length
				) {
					project ??= tokens[i + 1];
					i += 1;
					continue;
				}
				if (token.startsWith("--project=")) {
					project ??= token.slice("--project=".length) || undefined;
					continue;
				}
				args.push(token);
			}
			if (
				args[0]?.toLowerCase() === "lane" &&
				args[1]?.toLowerCase() === "queue" &&
				args.length === 3
			) {
				const id = /^#?(\d+)$/.exec(args[2] as string);
				if (id !== null) {
					lane = Number(id[1]);
				}
				continue;
			}
			if (
				args[0]?.toLowerCase() === "queue" &&
				args[1]?.toLowerCase() === "add" &&
				args.length >= 3
			) {
				const rest = args.slice(2).join(" ");
				const parsed = parseTaskSpec(rest);
				if (parsed !== null) {
					for (const id of parsed) {
						if (!seen.has(id)) {
							seen.add(id);
							tasks.push(id);
						}
					}
				}
			}
		}
	}
	if (tasks.length > 0) {
		return {
			lane: null,
			tasks,
			...(project === undefined ? {} : { project }),
		};
	}
	if (lane !== null) {
		return {
			lane,
			tasks: [],
			...(project === undefined ? {} : { project }),
		};
	}
	return null;
}

/**
 * A permission card an agent's reply ends with, asking the person to allow
 * what an agent never does itself: queue a lane or tasks, run a heavy
 * command, or grant one project reach into another. The card's buttons
 * act on it.
 */
export interface PermissionProposal {
	/**
	 * What it asks: queue work, or run a heavy command, the whole test suite
	 * among them.
	 */
	action: "queue" | "run-command";
	/**
	 * For `queue`: the other project, by its slug, whose tasks it queues;
	 * absent for the conversation's own.
	 */
	project?: string;
	/** The lane it acts on whole; null for tasks named one by one. */
	lane: number | null;
	/** The tasks named one by one; none for a lane. */
	tasks: number[];
	/** What the title says after its colon, if anything. */
	title: string | null;
	/** What it comes to, as markdown. */
	body: string;
	/** For `run-command`: the command to run, from the first backticked line. */
	command?: string;
	/** For `run-command`: the card's `Reason:` word, `busy` only when the machine's load is the sole reason to ask, else `cost` or `risk`. */
	reason?: string;
}

const RUN_PERMISSION =
	/^##[ \t]+🔐\uFE0F?[ \t]+Permission:[ \t]+run command(?::[ \t]*(.*?))?[ \t]*$/;
/** A run-command card's `Reason: busy` line: one word, on a line of its own. */
const RUN_REASON = /^Reason:[ \t]*([A-Za-z-]+)[ \t]*$/;
/** A run-command card's command: a line that is one code span. */
const RUN_COMMAND = /^`([^`\n]+)`[ \t]*$/;
// `## 🔐 Permission: queue lane <n>: <name>`, `queue #<n>, #<n>: <what>`,
// `queue #<n>-#<m>: <what>`, or `queue <project> #<n>`; the older
// `## 📥 Queue ...` titles read as queue cards too.
const QUEUE_HEADING =
	/^##[ \t]+(?:🔐\uFE0F?[ \t]+Permission:[ \t]+queue|📥\uFE0F?[ \t]+Queue)(?:[ \t]+([^:]+?))?(?::[ \t]*(.*?))?[ \t]*$/i;
const LANE_TARGET = /^(?:([\w.-]+)[ \t]+)?lane[ \t]+#?(\d+)$/i;
const TASK_ITEM =
	/^#?(\d+)(?:[ \t]*(?:[-\u2013\u2014]|to|through)[ \t]*#?(\d+))?/i;
const TASK_SEP =
	/^(?:[ \t]*,[ \t]*(?:(?:and|&)[ \t]+)?|[ \t]+(?:(?:and|&)[ \t]+)?)/i;
/** A `splates` invocation, whether bare, via `bunx`, or a repo `bin/splates` path. */
const SPLATES_CMD =
	/^(?:bunx[ \t]+@stringsync\/|(?:\.\/)?(?:splates\/)?bin\/)?splates(?:[ \t]+(.+))?$/;
/**
 * A queue card's line of the command that queues its work from a terminal,
 * `` `splates lane queue 7` ``, which the card shows on its own row.
 */
const INLINE_COMMAND_LINE =
	/^`((?:bunx[ \t]+@stringsync\/|(?:\.\/)?(?:splates\/)?bin\/)?splates[ \t]+[^`\n]+)`[ \t]*$/;
