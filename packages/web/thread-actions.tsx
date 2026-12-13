import type { TaskRecord } from "@splates/server/board/browser";
import type { ConversationState } from "@splates/server/conversations";
import { paused } from "@splates/server/conversations/browser";
import { RESUME } from "@splates/server/plans/browser";
import type { Details } from "@splates/server/tasks";
import { Duration } from "core/time";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	ClockIcon,
	FileDiffIcon,
	FolderGit2Icon,
	ImageIcon,
	ListPlusIcon,
	PauseIcon,
	PlayIcon,
	RotateCwIcon,
	SquareTerminalIcon,
	Undo2Icon,
	UserRoundPlusIcon,
	WalletIcon,
} from "lucide-react";
import { type JSX, useContext } from "react";
import { Kbd } from "#web/components/ui/kbd.tsx";
import { cn } from "#web/lib/utils.ts";
import type { Action } from "./actions";
import { Board } from "./board";
import { ReviewChanges } from "./changes";
import { ContinueItems } from "./continue-in-project";
import {
	pauseConversation,
	promptConversation,
	restartConversation,
} from "./conversation-api";
import { useArchive } from "./conversation-archive";
import { lastReport } from "./conversation-names";
import { TakingLong } from "./countdown";
import { deferredTask } from "./deferred-body";
import { Dispatching } from "./dispatching";
import { handOffToNew } from "./hand-off";
import { useShortcut, useShortcutLabel } from "./hooks/use-shortcut";
import { useConversationImagePreviews } from "./image-previews";
import { usePendingWrites } from "./pending";
import type { Refuse } from "./refusal";
import { useStamps } from "./stamp";
import { ToggleTerminal } from "./terminal";

/**
 * What a conversation's thread offers beside it: reviewing its task's
 * changes, its terminal, pausing its agent at a checkpoint and resuming it,
 * restarting its agent on its task or handing the task to a new one,
 * carrying a General conversation on in a project,
 * putting what the person last asked back on the board, showing its messages' timestamps,
 * and archiving it, which ⌥⌘⌫ (Ctrl+Alt+Backspace off a Mac) does too; and
 * starting a new conversation with its agent.
 */
export function useThreadActions(
	conversation: ConversationState,
	task: Details | null,
	refused: Refuse,
	onLeft: () => void,
): ThreadActions {
	const { id, archived } = conversation;
	const review = useContext(ReviewChanges);
	const terminal = useContext(ToggleTerminal);
	const archive = useArchive(conversation, refused);
	const archiveKey = useShortcutLabel("shortcuts.archive");
	const terminalKey = useShortcutLabel("shortcuts.terminal");
	const previewsKey = useShortcutLabel("shortcuts.imagePreviews");
	const dispatching = useContext(Dispatching);
	const imagePreviews = useConversationImagePreviews(id);
	const stamps = useStamps();
	const writes = usePendingWrites();
	const board = useContext(Board);
	const resume = () =>
		void writes
			.run("resume", () => promptConversation(id, RESUME))
			.catch((error: unknown) => refused("Not resumed", error));
	const resuming = writes.pending("resume");
	const last = lastReport(conversation);
	const onBoard =
		last?.ending === "deferred" ? deferredTask(board.todos, last.task) : null;
	const actions: Action[] = [
		...(review !== null && task !== null && task.ahead !== null
			? [
					{
						label: "Review changes",
						icon: <FileDiffIcon />,
						detail: task.added !== null && (
							<span className="font-mono text-xs">
								<span className="text-success">+{task.added}</span>{" "}
								<span className="text-destructive">−{task.removed ?? 0}</span>
							</span>
						),
						run: () => review(task.task),
					},
				]
			: []),
		...(terminal !== null
			? [
					{
						label: "Terminal",
						icon: <SquareTerminalIcon />,
						detail: terminalKey !== null && <Kbd>{terminalKey}</Kbd>,
						run: () => terminal(id),
					},
				]
			: []),
		...pauseActions(
			conversation,
			refused,
			writes,
			{ resume, resuming },
			onBoard,
			board.open,
		),
		...(dispatching !== null && conversation.task !== null && !archived
			? [
					{
						label: "Restart agent",
						icon: <RotateCwIcon />,
						pending: writes.pending("restart"),
						run: () =>
							void writes
								.run("restart", () => restartConversation(id))
								.catch((error: unknown) => refused("Not restarted", error)),
					},
				]
			: []),
		...(dispatching !== null && !archived
			? [
					{
						label: "Hand to a new agent",
						icon: <UserRoundPlusIcon />,
						pending: writes.pending("hand-off"),
						run: () =>
							void writes
								.run("hand-off", () => handOffToNew(conversation, dispatching))
								.catch((error: unknown) => refused("Not handed off", error)),
					},
				]
			: []),
		...(conversation.scratch === true && !archived
			? [
					{
						label: "Continue in project",
						icon: <FolderGit2Icon />,
						run: null,
						menu: (
							<ContinueItems conversation={conversation} refused={refused} />
						),
					},
				]
			: []),
		{
			label: "Inline previews",
			icon: <ImageIcon />,
			detail: (
				<span className="flex items-center gap-1.5">
					<span
						className={cn(
							"text-xs",
							imagePreviews.expanded && "font-medium text-primary",
						)}
					>
						{imagePreviews.expanded ? "Expanded" : "Collapsed"}
					</span>
					{previewsKey !== null && <Kbd>{previewsKey}</Kbd>}
				</span>
			),
			pressed: imagePreviews.expanded,
			run: imagePreviews.toggle,
		},
		{
			label: stamps.shown ? "Hide timestamps" : "Show timestamps",
			icon: <ClockIcon />,
			run: stamps.toggle,
		},
		...(archive.putBack.available
			? [
					{
						label: "Put back…",
						icon: <Undo2Icon />,
						run: () => archive.putBack.open(onLeft),
					},
				]
			: []),
		{
			label: archived ? "Unarchive" : "Archive",
			icon: archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />,
			detail:
				archived || (archiveKey === null && onBoard === null) ? undefined : (
					<span className="flex items-center gap-1.5">
						{onBoard !== null && (
							<span className="text-xs">task stays on the board</span>
						)}
						{archiveKey !== null && <Kbd>{archiveKey}</Kbd>}
					</span>
				),
			run: () => archive.file(archived ? undefined : onLeft),
		},
	];
	const fileByKey = () => {
		if (!archived) {
			archive.file(onLeft);
		}
	};
	useShortcut("shortcuts.archive", fileByKey);
	useShortcut("shortcuts.imagePreviews", imagePreviews.toggle);
	return { actions, archive, pause: { resume, resuming } };
}

/** What `useThreadActions` gives a thread. */
export interface ThreadActions {
	actions: Action[];
	/** Archives the conversation, asking first while its shell runs. */
	archive: {
		file: (then?: () => void, failed?: () => void) => void;
		/** Whether `file` would ask first, were it called now. */
		asks: () => boolean;
		confirm: JSX.Element;
	};
	/** Shared resume action and pending state for paused threads. */
	pause: {
		resume: () => void;
		resuming: boolean;
	};
}

/** How long a pause waits on the agent's checkpoint before saying so. */
export const PAUSE_WITHIN = Duration.mins(3);

/**
 * Pause, while its own agent runs, which checkpoints it and leaves it
 * stopped; once the person's last word paused it, Resume, under a row saying
 * it waits on the worker budget when a hard stop asked it. While a checkpoint is asked of
 * it, which it would stop, a row saying it pauses in their place.
 */
function pauseActions(
	conversation: ConversationState,
	refused: Refuse,
	writes: ReturnType<typeof usePendingWrites>,
	resumeControl: { resume: () => void; resuming: boolean },
	onBoard: TaskRecord | null,
	openTask: (id: number) => void,
): Action[] {
	const { id, status, checkpoint, pausing, archived } = conversation;
	if (pausing && checkpoint === "asked") {
		return [
			{
				label: "Pausing…",
				icon: <ClockIcon className="opacity-60" />,
				// Counted from when the row shows, as the page has no time for the ask.
				detail: (
					<TakingLong
						within={PAUSE_WITHIN}
						doing="pausing"
						gaveUp="The agent has not checkpointed yet."
					/>
				),
				run: null,
			},
		];
	}
	if (archived || checkpoint === "asked") {
		return [];
	}
	const defer: Action[] =
		onBoard !== null
			? [
					{
						label: `On board #${onBoard.id}`,
						icon: <ListPlusIcon />,
						run: () => openTask(onBoard.id),
					},
				]
			: [];
	if (status !== "running") {
		// Carried on once the budget allows; Resume carries it on now.
		const waits: Action[] =
			conversation.budgetStop === null
				? []
				: [
						{
							label: "Waits on the worker budget",
							icon: <WalletIcon />,
							detail: conversation.budgetStop,
							run: null,
						},
					];
		return paused(conversation)
			? [
					...waits,
					{
						label: "Resume",
						icon: <PlayIcon />,
						pending: resumeControl.resuming,
						run: resumeControl.resume,
					},
					...defer,
				]
			: defer;
	}
	if (checkpoint !== null) {
		return defer;
	}
	return [
		{
			label: "Pause",
			icon: <PauseIcon />,
			pending: writes.pending("pause"),
			run: () =>
				void writes
					.run("pause", () => pauseConversation(id))
					.catch((error: unknown) => refused("Not paused", error)),
		},
		...defer,
	];
}
