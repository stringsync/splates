import type { ConversationState } from "@splates/server/conversations";
import {
	leftRunning,
	namedForTask,
	openingOf,
} from "@splates/server/conversations/browser";
import type { Need } from "@splates/server/plans";
import type { Details } from "@splates/server/tasks";
import { Duration, SystemTimer } from "core/time";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	CheckIcon,
	CircleDotIcon,
	EllipsisVerticalIcon,
	LinkIcon,
	ListTreeIcon,
	PencilIcon,
	PinIcon,
	PinOffIcon,
	SquareIcon,
} from "lucide-react";
import { type JSX, useContext, useEffect, useRef, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { Kbd } from "#web/components/ui/kbd.tsx";
import { cn } from "#web/lib/utils.ts";
import { RowIcon } from "./agent-icons";
import { AutoQueuedBadge } from "./auto-queued-badge";
import { backgrounded } from "./backgrounded";
import { useBlockedNeedsYou } from "./blockers-card";
import { BoardChip } from "./board-chip";
import { copiedLabel, useCopy } from "./card";
import {
	markUnread,
	pinConversation,
	renameConversation,
} from "./conversation-api";
import { useArchive } from "./conversation-archive";
import { unnamed, useNameOf } from "./conversation-names";
import { automated, evaluated, shipped } from "./conversation-rows";
import { Trunk, whereRuns } from "./dispatching";
import { useExpect, usePendingConversation } from "./expecting";
import { isDisconnected, Mark } from "./mark";
import { pendingRow, useShowPending } from "./pending";
import { useEnding } from "./queued-ending";
import { stopTurn, useQuiet } from "./quiet";
import { Refusal, type Refuse } from "./refusal";
import { MoveUnder, usePlaces } from "./reparent";
import { useRowRefusal } from "./row-refusal";
import { automaticWait, boardRef, useRowStatus } from "./row-status";

const systemTimer = new SystemTimer();

/** Compact borderless `#id` pill marking a sidebar blocker reference. */
export function BlockerPill({
	id,
	subtle = false,
	className,
}: {
	id: number;
	/** Softer treatment for blocker rows that are not the active hovered/selected source. */
	subtle?: boolean;
	className?: string;
}): JSX.Element {
	return (
		<span
			title={`Blocker #${id}`}
			className={cn(
				"inline-flex shrink-0 items-center rounded px-1 font-medium font-mono text-[11px] not-italic leading-4 tabular-nums",
				subtle
					? "bg-(--blocker-pill-subtle-bg) text-(--blocker-pill-subtle-fg)"
					: "bg-(--blocker-pill-bg) text-(--blocker-pill-fg)",
				className,
			)}
		>
			#{id}
		</span>
	);
}

/** The round mark of a conversation's agent at the left of its row, tinted for an automation, an eval, or a ship. */
export function ItemIcon({
	conversation,
	agent,
	nested = false,
	autoQueued = false,
}: {
	conversation: ConversationState;
	agent: string;
	nested?: boolean;
	/** Whether an agent queued its task on its own, which a robot badge on the corner says. */
	autoQueued?: boolean;
}): JSX.Element {
	return (
		<span
			className={cn(
				"relative flex shrink-0 items-center justify-center rounded-full bg-muted",
				automated(conversation) && "bg-violet-500/15",
				evaluated(conversation) && "bg-orange-500/15",
				shipped(conversation) && "bg-sky-500/15",
				nested ? "size-6" : "size-7",
			)}
		>
			<RowIcon
				conversation={conversation}
				name={agent}
				className={cn("text-foreground/80", nested ? "size-3.5" : "size-4")}
			/>
			{autoQueued && <AutoQueuedBadge small />}
		</span>
	);
}

/**
 * One conversation in a list: its agent's mark, its name, and whether it
 * needs you, its name muted for one that answers to another, and a pin while
 * pinned, all on green while its task lands. An archived one can put its project
 * and latest message on a second line. Hovered or focused, it offers a
 * menu, Move under… among it, Archive (or Unarchive), Stop turn while its
 * agent may be stuck, and Pin (or Unpin), but for one nested under another,
 * which moves with that one.
 */
export function Item({
	conversation,
	agent,
	need,
	current,
	onOpen,
	onLeft,
	where = false,
	ago = null,
	project = null,
	preview,
	hint = null,
	hosting = false,
	nested = false,
	task = null,
	blockerId = null,
	onHoverChange,
	className,
}: {
	conversation: ConversationState;
	agent: string;
	need: Need;
	current: boolean;
	onOpen: () => void;
	/** Once archived, to go on from it, as for the one open. */
	onLeft?: () => void;
	/** Whether to say where it ran, rather than only on hover. */
	where?: boolean;
	/** How long ago it was archived, as `3h ago`, said after where it ran. */
	ago?: string | null;
	/** The project it is in, said after its name, or above its preview. */
	project?: string | null;
	/** Its latest message, on a second line under its name. */
	preview?: string | null;
	/** The key that opens it with ⌥⌘, while ⌥⌘ is held. */
	hint?: string | null;
	/** Whether an agent it handed a task to is at work. */
	hosting?: boolean;
	/** Whether it sits under another row, as a part does under its host. */
	nested?: boolean;
	/** The live task it runs in, whose tags and status the line under its name says. */
	task?: Details | null;
	/** The blocker task number this conversation holds for the hovered or selected blocked row. */
	blockerId?: number | null;
	/** Called when pointer hover enters or leaves this row in the desktop sidebar. */
	onHoverChange?: (hovered: boolean) => void;
	/** Extra classes for the row, such as a page's own hover fill. */
	className?: string;
}): JSX.Element {
	const [menu, setMenu] = useState(false);
	const nameOf = useNameOf();
	const [renaming, setRenaming] = useState(false);
	const [moving, setMoving] = useState(false);
	const places = usePlaces(conversation);
	const blockedNeedsYou = useBlockedNeedsYou(conversation);
	const { copied, copy } = useCopy();
	const trunk = useContext(Trunk);
	const { id, archived } = conversation;
	const { refusal, refuse } = useRowRefusal(id);
	const expect = useExpect();
	const pending = usePendingConversation(id);
	const showPending = useShowPending(pending);
	const { file, confirm } = useArchive(conversation, refuse);
	const { reported } = useEnding(conversation);
	const quiet = useQuiet(conversation);
	const waiting = automaticWait(conversation) !== null;
	const disconnected = isDisconnected(conversation);
	const row = { conversation, task, need };
	const status = useRowStatus(row);
	const on = boardRef(row);
	const Put = archived ? ArchiveRestoreIcon : ArchiveIcon;
	const put = archived ? "Unarchive" : "Archive";
	const pins = !archived && !nested;
	const pinned = pins && conversation.pinned;
	const Pin = pinned ? PinOffIcon : PinIcon;
	const pin = pinned ? "Unpin" : "Pin";
	const highlighted = blockerId !== null;
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: pointer hover previews blocker links without changing focus or click behavior
		<div
			data-blocker-id={blockerId ?? undefined}
			onMouseEnter={
				onHoverChange === undefined ? undefined : () => onHoverChange(true)
			}
			onMouseLeave={
				onHoverChange === undefined ? undefined : () => onHoverChange(false)
			}
			{...pendingRow(
				pending,
				showPending,
				cn(
					"group/item relative flex items-center rounded-md text-foreground hover:bg-foreground/[0.05] active:bg-foreground/[0.08]",
					current && "bg-accent hover:bg-accent active:bg-accent",
					className,
				),
			)}
		>
			{renaming && (
				<Rename
					conversation={conversation}
					refuse={refuse}
					onDone={() => setRenaming(false)}
				/>
			)}
			{confirm}
			{places !== null && (
				<MoveUnder
					conversation={conversation}
					places={places}
					open={moving}
					onOpenChange={setMoving}
					refuse={refuse}
				/>
			)}
			<button
				type="button"
				data-row
				aria-current={current ? "page" : undefined}
				onClick={onOpen}
				onDoubleClick={() => setRenaming(true)}
				title={where ? undefined : status.text}
				// Reserve the status column even when idle so new marks cannot overlap text.
				className={cn(
					"flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-9 pl-3 text-left group-focus-within/item:pr-20 group-hover/item:pr-20 pointer-coarse:pr-28",
					pinned && "pr-14",
					highlighted && "pr-[4.75rem]",
					renaming && "hidden",
					menu && "pr-20",
				)}
			>
				<ItemIcon
					conversation={conversation}
					agent={agent}
					nested={nested}
					autoQueued={
						task?.autoQueued === true || conversation.lastAutoQueued === true
					}
				/>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="flex items-center gap-1.5">
						<span
							className={cn(
								"min-w-0 flex-1 truncate text-[13px]",
								unnamed(conversation) && "text-muted-foreground italic",
							)}
						>
							{nameOf(conversation)}
						</span>
						{preview !== undefined && ago !== null && (
							<span className="shrink-0 text-muted-foreground text-xs">
								{ago}
							</span>
						)}
					</span>
					{preview === undefined && (
						<span className="flex min-w-0 items-center gap-1.5">
							<BoardChip {...on} className="shrink overflow-hidden" />
							<span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground leading-4">
								{status.label}
							</span>
						</span>
					)}
					{preview !== undefined && (
						<span className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
							{project !== null && (
								<span className="max-w-[40%] shrink-0 truncate font-medium">
									{project}
								</span>
							)}
							{preview !== null && preview !== "" && (
								<span className="min-w-0 flex-1 truncate">· {preview}</span>
							)}
						</span>
					)}
				</span>
				{pinned && (
					<PinIcon
						aria-label="Pinned"
						// Gone while its buttons show, Unpin among them. Sits where that
						// button does, so the row's icons keep one spacing with or without
						// hover.
						className={cn(
							"-translate-y-1/2 absolute top-1/2 right-[33px] size-3.5 text-muted-foreground group-focus-within/item:hidden group-hover/item:hidden pointer-coarse:hidden",
							menu && "hidden",
						)}
					/>
				)}
				{where && whereOf(conversation, trunk) !== null && (
					<span className="shrink-0 truncate text-muted-foreground text-xs">
						{whereOf(conversation, trunk)}
					</span>
				)}
				{preview === undefined && ago !== null && (
					<span className="shrink-0 text-muted-foreground text-xs">{ago}</span>
				)}
				{preview === undefined && project !== null && (
					<span className="max-w-[40%] shrink-0 truncate text-muted-foreground text-xs">
						{project}
					</span>
				)}
			</button>
			<span
				className={cn(
					"pointer-events-none absolute right-1 flex items-center gap-1.5 pr-[5px] pointer-coarse:right-[84px]",
					renaming && "hidden",
					menu
						? "hidden"
						: hint === null &&
								"group-focus-within/item:hidden group-hover/item:hidden",
				)}
			>
				{hint !== null ? (
					<Kbd aria-hidden>{hint}</Kbd>
				) : (
					<>
						{blockerId !== null && <BlockerPill id={blockerId} subtle />}
						<Mark
							signal={waiting}
							queued={conversation?.heldForTask != null}
							starting={conversation.status === "starting"}
							picking={conversation.picking}
							need={need}
							reported={reported}
							unread={conversation.unread}
							hosting={hosting}
							quiet={quiet}
							background={backgrounded(conversation)}
							leftover={leftRunning(conversation).length > 0}
							blockedNeedsYou={blockedNeedsYou}
							disconnected={disconnected}
						/>
					</>
				)}
			</span>
			<span
				className={cn(
					"absolute right-1 flex items-center",
					// Its keys show in their place while ⌥⌘ is held.
					(renaming || (hint !== null && !menu)) && "hidden",
					!menu &&
						"opacity-0 group-focus-within/item:opacity-100 group-hover/item:opacity-100 pointer-coarse:opacity-100",
				)}
			>
				<DropdownMenu open={menu} onOpenChange={setMenu}>
					<DropdownMenuTrigger
						render={
							<Button
								size="icon-xs"
								variant="ghost"
								className="[&_svg:not([class*='size-'])]:size-3.5"
								aria-label={`More for ${nameOf(conversation)}`}
							/>
						}
					>
						<EllipsisVerticalIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-44">
						<DropdownMenuItem
							closeOnClick={false}
							title={copied.state === "failed" ? copied.error : undefined}
							onClick={() =>
								copy(
									`${location.origin}${location.pathname}#conversations/${id}`,
								)
							}
						>
							{copied.state === "copied" ? <CheckIcon /> : <LinkIcon />}
							<span aria-live="polite">{copiedLabel(copied, "Copy link")}</span>
						</DropdownMenuItem>
						<DropdownMenuItem onClick={() => setRenaming(true)}>
							<PencilIcon />
							Rename
						</DropdownMenuItem>
						{/* The one open would be read again at once. */}
						{!current && !conversation.unread && !archived && (
							<DropdownMenuItem
								disabled={pending}
								onClick={() =>
									void expect(id, { unread: true }, markUnread(id, true)).catch(
										(error: unknown) => refuse("Not marked unread", error),
									)
								}
							>
								<CircleDotIcon />
								Mark as unread
							</DropdownMenuItem>
						)}
						{places !== null && !archived && (
							<DropdownMenuItem onClick={() => setMoving(true)}>
								<ListTreeIcon />
								Move under…
							</DropdownMenuItem>
						)}
						{quiet !== null && (
							<DropdownMenuItem
								disabled={pending}
								onClick={() => stopTurn(conversation, expect, refuse)}
							>
								<SquareIcon />
								Stop turn
							</DropdownMenuItem>
						)}
						{
							<DropdownMenuItem
								disabled={pending}
								onClick={() => file(archived ? undefined : onLeft)}
							>
								<Put />
								{put}
							</DropdownMenuItem>
						}
					</DropdownMenuContent>
				</DropdownMenu>
				{pins && (
					<Button
						size="icon-xs"
						variant="ghost"
						className="[&_svg:not([class*='size-'])]:size-3.5"
						disabled={pending}
						aria-label={`${pin} ${nameOf(conversation)}`}
						onClick={() =>
							void expect(
								id,
								{ pinned: !pinned },
								pinConversation(id, !pinned),
							).catch((error: unknown) =>
								refuse(pinned ? "Not unpinned" : "Not pinned", error),
							)
						}
					>
						<Pin />
					</Button>
				)}
				{
					<Button
						size="icon-xs"
						variant="ghost"
						className="[&_svg:not([class*='size-'])]:size-3.5"
						aria-label={`${put} ${nameOf(conversation)}`}
						onClick={() => file(archived ? undefined : onLeft)}
					>
						<Put />
					</Button>
				}
			</span>
			<Refusal refusal={refusal} className="w-full px-3 pb-1.5" />
		</div>
	);
}

/**
 * Renames a conversation in place of its name. Enter keeps what is typed, and
 * a blank name goes back to the agent's title; Escape or leaving the box keeps
 * the old name.
 */
export function Rename({
	conversation,
	refuse,
	onDone,
}: {
	conversation: ConversationState;
	refuse: Refuse;
	onDone: () => void;
}): JSX.Element {
	const nameOf = useNameOf();
	const expect = useExpect();
	// "Not started" is no name to edit from.
	const [value, setValue] = useState(
		unnamed(conversation)
			? (openingOf(conversation) ?? "")
			: nameOf(conversation),
	);
	const box = useRef<HTMLInputElement>(null);
	useEffect(() => {
		// After the menu that asked for it hands focus back to its trigger.
		const later = systemTimer.setTimeout(
			() => box.current?.select(),
			Duration.ms(0),
		);
		return () => later.dispose();
	}, []);
	return (
		<input
			ref={box}
			aria-label={`Rename ${nameOf(conversation)}`}
			value={value}
			onChange={(event) => setValue(event.target.value)}
			onBlur={onDone}
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					onDone();
					void expect(
						conversation.id,
						{ name: nameIn(value) },
						renameConversation(conversation.id, value),
					).catch((error: unknown) => refuse("Not renamed", error));
				} else if (event.key === "Escape") {
					event.preventDefault();
					onDone();
				}
			}}
			className="mx-1 h-7 pointer-coarse:h-10 min-w-0 flex-1 rounded-md border bg-background px-2 text-[13px] pointer-coarse:text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
		/>
	);
}

/** The name renaming a conversation to `typed` gives it, as the server keeps it. */
export function nameIn(typed: string): string | null {
	return typed.trim() || null;
}

/**
 * Where a conversation runs, for a list not grouped by task: nothing when its
 * name already says so, as a finished task's name does.
 */
export function whereOf(
	conversation: ConversationState,
	trunk: string | null,
): string | null {
	if (namedForTask(conversation)) {
		return null;
	}
	return whereRuns(conversation.task, trunk);
}
