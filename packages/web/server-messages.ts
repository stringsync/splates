import { conversationReference } from "@splates/server/conversations/browser";
import type { BoardContext } from "./board";
import { earlyWarningOf, warningLines } from "./early-warning";
import { queueStartOf, startLine } from "./queue-start";
import type { Named, SplatesEventView, Words } from "./splates-event";

type ServerBoard = Pick<BoardContext, "lanes" | "todos">;

/** The event lines splates server's words to an agent draw in their place. */
export function serverToldLines(
	text: string,
	board: ServerBoard,
	at: string | null,
): SplatesEventView[] {
	const warning = earlyWarningOf(text);
	if (warning !== null) {
		return warningLines(warning, at, text);
	}
	const start = queueStartOf(text);
	if (start !== null) {
		return [startLine(start, board.lanes, at, text)];
	}
	const quota = quotaHandOffLines(text, at);
	if (quota !== null) {
		return quota;
	}
	const workflow = workflowPromptLines(text, at);
	if (workflow !== null) {
		return workflow;
	}
	if (handOffOf(text) !== null) {
		return [handOffLine("Restarted", handOffOf(text) ?? "", at, text)];
	}
	const automation = AUTOMATION.exec(text);
	if (automation !== null) {
		return [
			view(
				["Automation", { kind: "automation", name: automation[1] ?? "" }],
				at,
				text,
			),
		];
	}
	const schedule = SCHEDULE.exec(text);
	if (schedule !== null) {
		return [
			view(
				[
					"Scheduled run",
					{
						kind: "automation",
						name: `automation ${schedule[1] ?? ""}`,
						scheduled: true,
					},
				],
				at,
				text,
			),
		];
	}
	const sort = SORT.exec(text);
	if (sort !== null) {
		const todos = (sort[1] ?? "").split(" ").map((each) => {
			const id = Number(each.slice(1));
			return {
				id,
				subject: board.todos.find((todo) => todo.id === id)?.subject ?? "",
			};
		});
		const [only] = todos;
		const named: Named =
			only !== undefined && todos.length === 1
				? { kind: "todo", ...only }
				: { kind: "todos", todos };
		return [view(["Sort", named], at, text)];
	}
	const task = TASK.exec(text);
	if (task !== null) {
		const ref = task[1] ?? "";
		if (/^#\d+$/u.test(ref)) {
			const id = Number(ref.slice(1));
			const subject = board.todos.find((todo) => todo.id === id)?.subject ?? "";
			return [view(["Resumed", { kind: "todo", id, subject }], at, text)];
		}
		return [view(["Started", { kind: "task", task: ref }], at, text)];
	}
	return [view([`Told agent “${excerpt(text)}”`], at, text)];
}

const EXCERPT_LENGTH = 80;

/** The prompt's first line, cut short and cleared of the colon a heading ends in, so a line for a prompt the page does not know says what it was. */
function excerpt(text: string): string {
	const first = (text.trim().split("\n")[0]?.trim() ?? "").replace(
		/[\s:;,.]+$/u,
		"",
	);
	return first.length > EXCERPT_LENGTH
		? `${first.slice(0, EXCERPT_LENGTH - 1).trimEnd()}…`
		: first;
}

/**
 * The quiet event line a web-launched workflow start prompt or `[SPLATES WORKFLOW <id>]`
 * wake message draws in place of raw UUID text, or null for any other message.
 */
export function workflowPromptLines(
	text: string,
	at: string | null,
): SplatesEventView[] | null {
	const started = WORKFLOW_START.exec(text.trim());
	if (started?.groups?.title !== undefined) {
		return [view([`Started workflow ${started.groups.title}`], at, text)];
	}
	const wake = WORKFLOW_WAKE.exec(text.trim());
	if (wake?.groups?.step !== undefined) {
		return [view([`Marked ${wake.groups.step} done`], at, text)];
	}
	return null;
}

/** The line a server-generated handoff prompt draws, or null for another message. */
export function handOffLines(
	text: string,
	at: string | null,
): SplatesEventView[] | null {
	const quota = quotaHandOffLines(text, at);
	if (quota !== null) {
		return quota;
	}
	const workflow = workflowPromptLines(text, at);
	if (workflow !== null) {
		return workflow;
	}
	const handoff =
		manualHandOff(text) ??
		HAND_OFF.exec(text) ??
		CONVERSATION_HAND_OFF.exec(text);
	if (handoff === null) {
		return null;
	}
	const task = handoff.groups?.task ?? null;
	const from = handoff.groups?.source ?? handedFrom(text);
	if (from !== null) {
		return [
			view(["Handed off from", { kind: "conversation", id: from }], at, text),
		];
	}
	return task === null
		? [view(["Handoff"], at, text)]
		: [handOffLine("Handoff", task, at, text)];
}

/** Parsed origin details from an automatic quota handoff prompt, or null for any other text. */
export function quotaHandOffInfo(text: string): {
	task: string | null;
	fromId: string | null;
	fromAgent: string | null;
} | null {
	const taskMatch = QUOTA_TASK_HAND_OFF.exec(text);
	const chatMatch =
		taskMatch === null ? QUOTA_CONVERSATION_HAND_OFF.exec(text) : null;
	if (taskMatch === null && chatMatch === null) {
		return null;
	}
	return {
		task: taskMatch?.[1] ?? null,
		fromId: handedFrom(text),
		fromAgent: taskMatch?.[2] ?? chatMatch?.[1] ?? null,
	};
}

/** The line an automatic quota handoff prompt draws, or null for another message. */
function quotaHandOffLines(
	text: string,
	at: string | null,
): SplatesEventView[] | null {
	const info = quotaHandOffInfo(text);
	if (info === null) {
		return null;
	}
	const { task, fromId: from, fromAgent } = info;
	const note =
		fromAgent === null ? "(out of quota)" : `(${fromAgent} out of quota)`;
	if (from !== null) {
		return [
			view(
				["Handed off from", { kind: "conversation", id: from }, note],
				at,
				text,
			),
		];
	}
	return task === null
		? [view([`Handoff ${note}`], at, text)]
		: [view(["Handoff", { kind: "task", task }, note], at, text)];
}

/**
 * The conversation a handoff prompt came from, by its id, read from the path
 * of the transcript it kept, which lies in that conversation's own folder
 * under `conversations/`; null when the path names none.
 */
function handedFrom(text: string): string | null {
	return HANDED_FROM.exec(text)?.[1] ?? null;
}

/** The task a restart or handoff prompt continues, or null for another message. */
export function handOffOf(text: string): string | null {
	return (
		manualHandOff(text)?.groups?.task ??
		HAND_OFF.exec(text)?.groups?.task ??
		QUOTA_TASK_HAND_OFF.exec(text)?.[1] ??
		null
	);
}

/** Whether `text` is a server-generated non-task conversation handoff prompt. */
export function isConversationHandOff(text: string): boolean {
	const manual = manualHandOff(text);
	return (
		(manual !== null && manual.groups?.task === undefined) ||
		CONVERSATION_HAND_OFF.test(text) ||
		QUOTA_CONVERSATION_HAND_OFF.test(text)
	);
}

function handOffLine(
	verb: string,
	task: string,
	at: string | null,
	title: string,
): SplatesEventView {
	return view([verb, { kind: "task", task }], at, title);
}

function view(
	words: Words,
	at: string | null,
	title: string,
): SplatesEventView {
	return { words, at, title };
}

function manualHandOff(text: string): RegExpExecArray | null {
	const match = MANUAL_HAND_OFF.exec(text);
	return match?.groups?.source !== undefined &&
		conversationReference(match.groups.source)
		? match
		: null;
}

const MANUAL_HAND_OFF =
	/^(?:\[SPLATES TASK (?<task>\S+)\]\r?\n\r?\n)?Continue from #(?<source>\S+)\. Read the previous conversation’s last few turns before continuing\.$/u;
const HAND_OFF =
	/^\[SPLATES TASK (?<task>\S+)\]\r?\n\r?\nThe agent before you on this task stopped without handing it over, so its SPLATES\.md may be behind\./u;
const QUOTA_TASK_HAND_OFF =
	/^\[SPLATES TASK (\S+)\]\n\nThe previous agent \(([^)]+)\) ran out of quota and handed this task off automatically, so its SPLATES\.md may be behind\./u;
const CONVERSATION_HAND_OFF =
	/^This conversation continues one handed off from another agent\./u;
const QUOTA_CONVERSATION_HAND_OFF =
	/^This conversation continues one handed off automatically because (.+?) ran out of quota\./u;
const HANDED_FROM = /\/conversations\/([^/\s]+)\/transcript\.md: read its end/u;
const AUTOMATION = /^\[SPLATES EVENT ([^\]\n]+)\]/u;
const SCHEDULE = /^\[SPLATES SCHEDULE ([^\]\n]+)\]/u;
const SORT = /^\[SPLATES SORT ((?:#\d+)(?: #\d+)*)\]\s*$/u;
const TASK = /^\[SPLATES TASK ([^\]\s]+)\]/u;
const WORKFLOW_START =
	/^Start workflow run `[^`\s]+` \((?<title>.+?)\)\. Inspect the active step with `splates workflow current --run [^`\s]+` and begin\.$/u;
const WORKFLOW_WAKE =
	/^\[SPLATES WORKFLOW [^\]\s]+\]\s+Marked (?<step>.+?) done\.(?:\s|$)/u;
