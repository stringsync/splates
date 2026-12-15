import type { TriggerAdapter, TriggerItem } from "@assistant-ui/react";
import type { ProjectRef } from "@splates/server/conversations";
import { nameOf } from "@splates/server/conversations/browser";
import {
	APPROVE,
	CHECKPOINT,
	MERGE,
	RECONNECT,
	RESUME,
	RETRIED,
	RUN_ALLOWED,
	RUN_DENIED,
	taskNumberReference,
	taskReference,
} from "@splates/server/plans/browser";
import type { RecSessionSummary } from "@splates/server/rec/browser";
import type { Details } from "@splates/server/tasks";
import { SystemWallClock } from "core/time";
import {
	BanIcon,
	BookmarkIcon,
	FolderGit2Icon,
	GitMergeIcon,
	LightbulbIcon,
	ListTodoIcon,
	type LucideIcon,
	MessageCircleIcon,
	PlayIcon,
	PlugIcon,
	RadioIcon,
	RotateCcwIcon,
	TerminalIcon,
	UtensilsIcon,
	VideoIcon,
} from "lucide-react";
import { type ReactNode, useContext, useMemo } from "react";
import type { Action } from "./actions";
import { Board } from "./board";
import type { Tone } from "./card-shell";
import { Lanes } from "./conversation-names";
import { FinishedReferences } from "./finished-references";
import { useHeldConversations } from "./handed-out";
import {
	CATEGORY_LIMIT,
	ReferenceSearch,
	type ReferenceSearchOptions,
	type ReferenceSearchResult,
} from "./reference-search";
import { liveCount, subscribersText } from "./signal-summary";
import { TaskIcon } from "./task-icon";
import { useSignals } from "./use-signals";

const wallClock = new SystemWallClock();

/**
 * What `#` offers in the composer, by category: picking an item writes it
 * as a chip in place of what was typed, its directive or a
 * project, or runs it, for an action.
 */
export interface References {
	adapter: TriggerAdapter;
	/** Runs an action. */
	pick: (item: TriggerItem) => void;
	icon: (item: TriggerItem) => ReactNode;
	/**
	 * An item as the composer writes it: a chip that reads as its directive,
	 * or `#name` for a project; null for an action, which `pick`
	 * runs instead.
	 */
	chip: (item: TriggerItem) => TriggerItem | null;
	/**
	 * The plain text an item writes in place of what was typed, for the person
	 * to go on typing after and send; null for any other item.
	 */
	text: (item: TriggerItem) => string | null;
	/** Pre-indexed search grouped by match type with per-section caps and totals. */
	search: (
		query: string,
		opts?: ReferenceSearchOptions,
	) => ReferenceSearchResult;
	/** Display heading for an item's category (`item.type`). */
	categoryLabel: (type: string) => string;
}

/** The categories, in the order the list shows them. */
const CATEGORIES = [
	{ id: "directive", label: "Directives", icon: UtensilsIcon },
	{ id: "todo", label: "Board", icon: ListTodoIcon },
	{ id: "task", label: "Tasks", icon: TaskIcon },
	{ id: "conversation", label: "Conversations", icon: MessageCircleIcon },
	{ id: "project", label: "Projects", icon: FolderGit2Icon },
	{ id: "signal", label: "Signals", icon: RadioIcon },
	{ id: "rec", label: "Rec sessions", icon: VideoIcon },
	{ id: "action", label: "Actions", icon: null },
] as const satisfies { id: string; label: string; icon: LucideIcon | null }[];

/**
 * The board's todos, `tasks`, the other splates
 * `projects` on this machine, the directives, and `actions` for `#` in the
 * composer, the conversation's actions run in place.
 */
export function useReferences(
	tasks: readonly Details[],
	actions: readonly Action[] = [],
	projects: readonly ProjectRef[] = [],
	recSessions: readonly RecSessionSummary[] = [],
): References {
	const { todos } = useContext(Board);
	const finished = useContext(FinishedReferences);
	const conversations = useHeldConversations();
	const namedLanes = useContext(Lanes);
	const { signals } = useSignals();
	return useMemo(() => {
		const runnable = actions.filter((action) => action.run !== null);
		const seenTodoIds = new Set<number>();
		const todoItems: TriggerItem[] = [];
		const pushTodo = (id: number, subject: string) => {
			if (seenTodoIds.has(id)) {
				return;
			}
			seenTodoIds.add(id);
			todoItems.push({
				id: taskNumberReference(id),
				type: "todo",
				label: subject,
				description: `#${id}`,
				metadata: { directive: taskNumberReference(id) },
			});
		};
		for (const todo of todos) {
			pushTodo(todo.id, todo.subject);
		}
		// A finished task answers to its own number and to each queued
		// task it took up, which kept its number.
		for (const task of finished) {
			pushTodo(task.id, task.subject);
			for (const took of task.took) {
				pushTodo(took.id, took.subject);
			}
		}

		const seenTaskNames = new Set<string>();
		const taskItems: TriggerItem[] = [];
		const pushTask = (task: string, status: string) => {
			if (seenTaskNames.has(task)) {
				return;
			}
			seenTaskNames.add(task);
			taskItems.push({
				id: taskReference(task),
				type: "task",
				label: task,
				description: status,
				metadata: { directive: taskReference(task) },
			});
		};
		for (const task of tasks) {
			pushTask(task.task, task.status);
		}
		for (const task of finished) {
			pushTask(task.task, task.ended);
		}

		const items: Record<string, TriggerItem[]> = {
			directive: BARE_DIRECTIVES.map(({ directive, label, about }) => ({
				id: directive,
				type: "directive",
				label,
				description: about,
				metadata: { directive },
			})),
			todo: todoItems,
			task: taskItems,
			conversation: conversations.map((conversation) => ({
				id: conversation.id,
				type: "conversation",
				label: nameOf(conversation, namedLanes),
				description: `${conversation.archived ? "Archived · " : ""}${conversation.id}`,
				metadata: { conversation: conversation.id },
			})),
			// Its directory as its description, which the agent is told too.
			project: projects.map((project) => ({
				id: `project:${project.slug}`,
				type: "project",
				label: project.slug,
				description: project.root,
				metadata: { project: project.slug },
			})),
			signal: signals.map((signal) => ({
				id: signal.name,
				type: "signal",
				label: signal.name,
				description: subscribersText(liveCount(signal)) ?? signal.project,
				metadata: { signal: signal.name },
			})),
			rec: recSessions.map((session) => ({
				id: `rec:${session.name}`,
				type: "rec",
				label: session.name,
				description: describeSession(session),
				metadata: { rec: session.name },
			})),
			action: runnable.map((action, index) => ({
				id: `action:${action.label}`,
				type: "action",
				label: action.label,
				metadata: { action: index },
			})),
		};
		const index = new ReferenceSearch(CATEGORIES, items);
		const categoryLabels = new Map<string, string>(
			CATEGORIES.map(({ id, label }) => [id, label]),
		);
		const iconByType = new Map<string, LucideIcon | null>(
			CATEGORIES.map(({ id, icon }) => [id, icon]),
		);
		return {
			adapter: {
				// An empty category would be a heading with nothing to pick under it.
				categories: () =>
					CATEGORIES.filter(({ id }) => (items[id] ?? []).length > 0),
				categoryItems: (id) => (items[id] ?? []).slice(0, CATEGORY_LIMIT),
				search: (query) => [...index.search(query).items],
			},
			search: (query, opts) => index.search(query, opts),
			categoryLabel: (type) => categoryLabels.get(type) ?? type,
			pick: (item) => {
				const { action } = item.metadata ?? {};
				if (typeof action === "number") {
					if (!runnable[action]?.pending) {
						runnable[action]?.run?.();
					}
				}
			},
			chip: (item) => {
				const { directive, project, conversation, rec, signal } =
					item.metadata ?? {};
				if (typeof signal === "string") {
					return { id: signal, type: "signal", label: signal };
				}
				if (typeof rec === "string") {
					return { id: `rec:${rec}`, type: "rec", label: rec };
				}
				if (typeof conversation === "string") {
					return { id: conversation, type: "conversation", label: item.label };
				}
				if (typeof directive === "string") {
					return { id: directive, type: "directive", label: directive };
				}
				if (typeof project === "string") {
					return { id: project, type: "project", label: project };
				}
				return null;
			},
			text: (item) => {
				const { text } = item.metadata ?? {};
				return typeof text === "string" ? text : null;
			},
			icon: (item) => {
				const { action } = item.metadata ?? {};
				if (typeof action === "number") {
					return runnable[action]?.icon;
				}
				const Icon = iconByType.get(item.type);
				return Icon == null ? null : <Icon />;
			},
		};
	}, [
		todos,
		tasks,
		actions,
		projects,
		recSessions,
		signals,
		conversations,
		namedLanes,
		finished,
	]);
}

/** "3h ago · 2m 5s · 4 moments". */
function describeSession(session: RecSessionSummary): string {
	const minutes = Math.floor((wallClock.now() - session.startedAt) / 60_000);
	const age =
		minutes < 1
			? "just now"
			: minutes < 60
				? `${minutes}m ago`
				: minutes < 1440
					? `${Math.floor(minutes / 60)}h ago`
					: `${Math.floor(minutes / 1440)}d ago`;
	const seconds = Math.round(session.length);
	const length =
		seconds < 60
			? `${seconds}s`
			: `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
	return `${age} · ${length} · ${session.moments} ${session.moments === 1 ? "moment" : "moments"}`;
}

/**
 * The directives that are about no todo or task, as the composer offers
 * them and a message of one alone shows as its card.
 */
export const BARE_DIRECTIVES = [
	{
		directive: CHECKPOINT,
		label: "Checkpoint",
		about: "update SPLATES.md and stop",
		icon: BookmarkIcon,
		tone: "neutral",
	},
	{
		directive: RESUME,
		label: "Resume",
		about: "carry on from SPLATES.md",
		icon: PlayIcon,
		tone: "neutral",
	},
	{
		directive: RECONNECT,
		label: "Reconnect",
		about: "carry on with a turn a lost connection cut short",
		icon: PlugIcon,
		tone: "neutral",
	},
	{
		directive: MERGE,
		label: "Merge",
		about: "merge the task it had reviewed",
		icon: GitMergeIcon,
		tone: "success",
	},
	{
		directive: APPROVE,
		label: "Approve",
		about: "go ahead, as a Yes to the approval question",
		icon: LightbulbIcon,
		tone: "success",
	},
	{
		directive: RETRIED,
		label: "Merge attempts granted",
		about: "merge again with the attempts the person granted its task",
		icon: RotateCcwIcon,
		tone: "success",
	},
	{
		directive: RUN_ALLOWED,
		label: "Run allowed",
		about: "run the command the last run-command card asked to",
		icon: TerminalIcon,
		tone: "success",
	},
	{
		directive: RUN_DENIED,
		label: "Run denied",
		about:
			"carry on without the command the last run-command card asked to run",
		icon: BanIcon,
		tone: "neutral",
	},
] as const satisfies {
	directive: string;
	label: string;
	about: string;
	icon: LucideIcon;
	tone: Tone;
}[];
