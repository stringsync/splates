import type { ConversationState } from "@splates/server/conversations";
import type { SlotsSnapshot } from "@splates/server/slots";
import type { Details } from "@splates/server/tasks";
import {
	ChevronDownIcon,
	ChevronLeftIcon,
	GitBranchIcon,
	PanelRightCloseIcon,
	PanelRightIcon,
	RotateCcwIcon,
	SquarePenIcon,
} from "lucide-react";
import { type JSX, type ReactNode, useContext, useState } from "react";
import { useShortcutLabel } from "#web/hooks/use-shortcut.ts";
import { cn } from "#web/lib/utils.ts";
import type { Action } from "./actions";
import { backgrounded } from "./backgrounded";
import { Rename } from "./conversation-item";
import { unnamed, useNameOf } from "./conversation-names";
import { useMachine } from "./machine";
import type { Refuse } from "./refusal";
import { STATUS_PILL } from "./status-pill";
import { TakeUpItems } from "./take-up";
import { type BarAction, BarButton, TopBar, TopBarFrame } from "./top-bar";

/**
 * Renders a conversation's header bar with its renameable title, widgets
 * toggle, and new-conversation action. Pass `onBack` on a phone to return to
 * the inbox, and `extraActions` for thread-specific controls.
 */
export function ThreadHeader({
	conversation,
	refused,
	widgets,
	workflowActive = false,
	onNew,
	onBack,
	extraActions = [],
}: {
	conversation: ConversationState;
	refused: Refuse;
	widgets: { open: boolean; toggle: () => void };
	/** Whether an active or paused workflow run is attached to this conversation. */
	workflowActive?: boolean;
	/** On to a new conversation, so several start one after another. */
	onNew: () => void;
	/** Back to the inbox, on a phone; null beside a sidebar. */
	onBack: (() => void) | null;
	/** Extra actions shown before Widgets, such as Unqueue on a queued task's thread. */
	extraActions?: readonly BarAction[];
}): ReactNode {
	const project = useContext(TopBarFrame)?.project;
	const machine = useMachine();
	const [renaming, setRenaming] = useState(false);
	const nameOf = useNameOf();
	const key = useShortcutLabel("shortcuts.widgets");
	const phone = onBack !== null;
	const reengagedPill = (
		<ReengagedPill conversation={conversation} liveSlots={machine?.slots} />
	);
	return (
		<TopBar
			leading={
				phone && (
					<BarButton label="Back to conversations" onClick={onBack}>
						<ChevronLeftIcon />
					</BarButton>
				)
			}
			title={
				<div className="flex min-w-0 flex-col">
					{renaming ? (
						<Rename
							conversation={conversation}
							refuse={refused}
							onDone={() => setRenaming(false)}
						/>
					) : !phone && conversation.reengaged !== undefined ? (
						<div className="flex min-w-0 items-center gap-2">
							<h2
								onDoubleClick={() => setRenaming(!phone)}
								title={`${nameOf(conversation)}\nDouble-click to rename`}
								className={cn(
									"min-w-0 truncate font-medium text-sm",
									unnamed(conversation) && "text-muted-foreground italic",
								)}
							>
								{nameOf(conversation)}
							</h2>
							{reengagedPill}
						</div>
					) : (
						// A shortcut: the menu in the sidebar renames too. A long name,
						// such as a question it was named after, ends in an ellipsis.
						<h2
							onDoubleClick={() => setRenaming(!phone)}
							title={
								phone
									? nameOf(conversation)
									: `${nameOf(conversation)}\nDouble-click to rename`
							}
							className={cn(
								"min-w-0 truncate font-medium text-sm",
								unnamed(conversation) && "text-muted-foreground italic",
							)}
						>
							{nameOf(conversation)}
						</h2>
					)}
					{phone && conversation.reengaged !== undefined ? (
						<div className="flex min-w-0 items-center gap-1.5">
							{project !== undefined && (
								<span
									title={project}
									className="truncate text-muted-foreground text-[11px] leading-4"
								>
									{project}
								</span>
							)}
							{reengagedPill}
						</div>
					) : (
						project !== undefined && (
							<span
								title={project}
								className="truncate text-muted-foreground text-[11px] leading-4"
							>
								{project}
							</span>
						)
					)}
				</div>
			}
			actions={[
				...extraActions,
				{
					label: "Widgets",
					icon: widgets.open ? <PanelRightCloseIcon /> : <PanelRightIcon />,
					run: widgets.toggle,
					expanded: widgets.open,
					busy:
						backgrounded(conversation) ||
						(!phone && workflowActive) ||
						(phone && conversation.rig != null),
					shortcut: key,
				},
				{
					label: "New conversation",
					icon: <SquarePenIcon />,
					run: onNew,
					// A phone starts one from the inbox, mostly.
					kebab: phone,
				},
			]}
		/>
	);
}

/**
 * Where a conversation runs, as the first row of its widgets: its task's
 * branch, opening the task's details, or in the main tree, a menu of what it
 * can take up.
 */
export function useWhereAction({
	conversation,
	task,
	free,
	trunk,
	onTake,
	onDetails,
}: {
	conversation: ConversationState;
	task: Details | null;
	free: Details[];
	trunk: string;
	onTake: (text: string) => void;
	onDetails: () => void;
}): Action | null {
	if (conversation.task === null && !conversation.archived) {
		return {
			label: trunk,
			icon: <GitBranchIcon />,
			detail: <ChevronDownIcon className="size-4" />,
			run: null,
			menu: <TakeUpItems tasks={free} onTake={onTake} />,
			menuClassName: "max-h-80 w-80 overflow-y-auto",
		};
	}
	const branch = task?.branch ?? (conversation.task === null ? trunk : null);
	if (branch === null) {
		return null;
	}
	return {
		label: branch,
		icon: <GitBranchIcon />,
		run: task === null ? null : onDetails,
	};
}

/**
 * Compact thread-header pill shown while a conversation is re-engaged after
 * having freed its slot: cool blue under the limit, warm amber with the slot
 * ratio when over the effective limit.
 */
function ReengagedPill({
	conversation,
	liveSlots,
}: {
	conversation: ConversationState;
	liveSlots: SlotsSnapshot | undefined;
}): JSX.Element | null {
	if (conversation.reengaged === undefined) {
		return null;
	}
	const lastAcquire = conversation.slots?.findLast(
		(event) => event.kind === "slot-acquired",
	);
	const active = liveSlots?.active ?? lastAcquire?.active;
	const limit = liveSlots?.effectiveLimit ?? lastAcquire?.limit;
	const over =
		active !== undefined && limit !== undefined
			? active > limit
			: conversation.reengaged.over;
	const label =
		over && active !== undefined && limit !== undefined
			? `Re-engaged · ${active}/${limit}`
			: "Re-engaged";
	return (
		<span
			role="status"
			data-slot="reengaged-pill"
			data-over={over || undefined}
			title={
				over
					? "Re-engaged after freeing its slot, temporarily over the machine slot limit"
					: "Re-engaged after freeing its slot"
			}
			className={cn(
				STATUS_PILL,
				"tabular-nums",
				over
					? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400"
					: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400",
			)}
		>
			<RotateCcwIcon aria-hidden className="size-3 shrink-0" />
			{label}
		</span>
	);
}
