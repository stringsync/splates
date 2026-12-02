import type { ConversationState } from "@splates/server/conversations";
import type { Details } from "@splates/server/tasks";
import { TriangleAlertIcon } from "lucide-react";
import { type JSX, useContext, useRef, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#web/components/ui/dialog.tsx";
import { cn } from "#web/lib/utils.ts";
import { deferTask } from "./api";
import { Board } from "./board";
import { taskRemoved } from "./board-expectations";
import { useConversationProject } from "./conversation-project";
import { Dispatching } from "./dispatching";
import { useExpect, useExpectSnapshot } from "./expecting";
import type { Refuse } from "./refusal";
import { useRowRefusal } from "./row-refusal";

/** Destination choice in the Put back confirmation sheet. */
export type PutBackDestination = "queue" | "board";

/**
 * On a phone, a sheet that rises from the bottom edge to the thumb; from `sm`,
 * a centered dialog.
 */
const SHEET =
	"flex max-h-[90dvh] flex-col gap-4 sm:max-w-lg max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-t-2xl max-sm:rounded-b-none max-sm:pb-[calc(1rem+env(safe-area-inset-bottom))] max-sm:data-open:zoom-in-100 max-sm:data-open:slide-in-from-bottom-8 max-sm:data-closed:zoom-out-100 max-sm:data-closed:slide-out-to-bottom-8";

/**
 * Offers a confirmation sheet to put an active task back in the queue or back
 * on the board, stopping its agent immediately, discarding its worktree,
 * keeping its current plan and notes, and archiving this conversation.
 */
export function usePutBack(
	conversation: ConversationState,
	refuse: Refuse,
): {
	/** Whether this conversation currently owns an active task that can be put back. */
	available: boolean;
	/** Opens the Put back confirmation sheet. */
	open: (then?: () => void, failed?: () => void) => void;
	/** The confirmation sheet / dialog to render beside the trigger. */
	confirm: JSX.Element | null;
} {
	const [asking, setAsking] = useState(false);
	const [destination, setDestination] = useState<PutBackDestination>("queue");
	const after = useRef<(() => void) | undefined>(undefined);
	const failure = useRef<(() => void) | undefined>(undefined);
	const dispatching = useContext(Dispatching);
	const project = useConversationProject();
	const board = useContext(Board);
	const expect = useExpect();
	const expectSnapshot = useExpectSnapshot();
	const { id, archived } = conversation;
	const row = useRowRefusal(id);

	const taken =
		conversation.task === null
			? undefined
			: project === null
				? dispatching?.dispatch.task(conversation.task)
				: project.tasks.find((each) => each.task === conversation.task);
	const task = !archived && taken?.takenBy === id ? taken : null;
	const working =
		conversation.status === "starting" || conversation.status === "running";

	const otherQueuedCount = board.todos.filter(
		(each) =>
			each.stage === "queued" &&
			each.takenBy === null &&
			(task === null || each.slug !== task.task),
	).length;

	const open = (then?: () => void, failed?: () => void) => {
		if (task === null) {
			return;
		}
		after.current = then;
		failure.current = failed;
		setDestination("queue");
		setAsking(true);
	};

	const submit = () => {
		if (task === null) {
			return;
		}
		setAsking(false);
		const write = deferTask(
			task.task,
			{
				destination,
				conversation: id,
				archive: true,
			},
			project?.project,
		);
		if (project === null) {
			void expectSnapshot(taskRemoved(task.task), write).catch(() => {});
		}
		void expect(id, { archived: true }, write).catch((error: unknown) => {
			failure.current?.();
			refuse("Not put back", error);
			row.refuse("Not put back", error);
		});
		after.current?.();
	};

	const confirm =
		task === null ? null : (
			<PutBackDialog
				open={asking}
				onOpenChange={setAsking}
				task={task}
				working={working}
				otherQueuedCount={otherQueuedCount}
				destination={destination}
				onDestinationChange={setDestination}
				onConfirm={submit}
			/>
		);

	return { available: task !== null, open, confirm };
}

/**
 * Focused confirmation sheet (bottom sheet on phone, centered dialog on
 * desktop) showing what putting a task back will discard and letting the user
 * choose between Back to queue and Back to board.
 */
export function PutBackDialog({
	open,
	onOpenChange,
	task,
	working,
	otherQueuedCount,
	destination,
	onDestinationChange,
	onConfirm,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	task: Details;
	working: boolean;
	otherQueuedCount: number;
	destination: PutBackDestination;
	onDestinationChange: (destination: PutBackDestination) => void;
	onConfirm: () => void;
}): JSX.Element {
	const warning = warningText(task, working);
	const queueHint =
		otherQueuedCount > 0
			? `Deprioritize behind ${otherQueuedCount} other queued ${otherQueuedCount === 1 ? "task" : "tasks"} (falls back to the board if nothing else is queued).`
			: "Nothing else is queued right now: falls back to the board so it does not restart immediately.";
	const confirmLabel =
		destination === "queue" ? "Put back in queue" : "Put back on board";
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent showCloseButton={false} className={SHEET}>
				<span
					aria-hidden
					className="mx-auto -mt-1 h-1.5 w-10 rounded-full bg-muted-foreground/25 sm:hidden"
				/>
				<DialogHeader>
					<DialogTitle>Put {task.task} back?</DialogTitle>
				</DialogHeader>
				<div
					role="note"
					aria-label="Put back warning"
					className="flex items-start gap-2.5 rounded-lg bg-warning/10 px-3 py-2.5 text-foreground text-xs leading-relaxed"
				>
					<TriangleAlertIcon
						aria-hidden
						className="mt-0.5 size-4 shrink-0 text-warning"
					/>
					<span>{warning}</span>
				</div>
				<div
					role="radiogroup"
					aria-label="Put back destination"
					className="flex flex-col gap-2.5"
				>
					<DestinationTile
						selected={destination === "queue"}
						title="Back to queue"
						description={queueHint}
						onSelect={() => onDestinationChange("queue")}
					/>
					<DestinationTile
						selected={destination === "board"}
						title="Back to board"
						description="Unqueued: stays on the board until you decide to queue it again."
						onSelect={() => onDestinationChange("board")}
					/>
				</div>
				<DialogFooter className="border-t-0 bg-transparent pt-1">
					<DialogClose
						render={
							<Button variant="outline" className="max-sm:h-11 max-sm:w-full" />
						}
					>
						Cancel
					</DialogClose>
					<Button className="max-sm:h-11 max-sm:w-full" onClick={onConfirm}>
						{confirmLabel}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Selectable destination tile inside the Put back radiogroup. */
function DestinationTile({
	selected,
	title,
	description,
	onSelect,
}: {
	selected: boolean;
	title: string;
	description: string;
	onSelect: () => void;
}): JSX.Element {
	return (
		// biome-ignore lint/a11y/useSemanticElements: styled radio tile inside a radiogroup
		<button
			type="button"
			role="radio"
			aria-checked={selected}
			onClick={onSelect}
			className={cn(
				"flex w-full cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40",
				selected
					? "border-info bg-info/[0.06]"
					: "border-border bg-card hover:bg-accent/40",
			)}
		>
			<span
				aria-hidden
				className={cn(
					"mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
					selected
						? "border-info bg-info"
						: "border-muted-foreground/50 bg-background",
				)}
			>
				{selected && <span className="size-1.5 rounded-full bg-background" />}
			</span>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="font-medium text-foreground text-sm">{title}</span>
				<span className="text-muted-foreground text-xs leading-relaxed">
					{description}
				</span>
			</span>
		</button>
	);
}

/** Concise summary of what putting `task` back stops, discards, and keeps. */
function warningText(task: Details, working: boolean): string {
	const parts: string[] = [];
	if (working) {
		parts.push("Stops the running agent");
	}
	if (task.unmerged) {
		if (task.ahead !== null && task.ahead > 0) {
			parts.push(
				`discards ${task.ahead} unmerged commit${task.ahead === 1 ? "" : "s"}`,
			);
		} else if (task.ahead === 0) {
			parts.push("discards uncommitted changes");
		} else {
			parts.push("discards unmerged changes");
		}
	} else {
		parts.push("discards its worktree");
	}
	parts.push("keeps the task's current plan and notes");
	parts.push("and archives this chat.");
	const [first = "", ...rest] = parts;
	const lead = first.length > 0 ? first[0]?.toUpperCase() + first.slice(1) : "";
	return [lead, ...rest].join(", ");
}
