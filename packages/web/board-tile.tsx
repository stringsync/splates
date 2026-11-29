import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { BoardRecord, TaskRecord } from "@splates/server/board/browser";
import { SquareKanbanIcon } from "lucide-react";
import type { JSX, ReactNode } from "react";
import { cn } from "#web/lib/utils.ts";
import {
	GalleryCard,
	GalleryCardAction,
	type IconBadgeTone,
} from "./gallery-card";

/**
 * A board as a calm gallery card on the board index: a leading icon in its
 * cover color, its name, how many tasks are on it and how many of them are
 * queued, then `summary` (its lanes, say), and one `Open` button. Pass
 * `action` for the card's ⋯ menu, which shows on hover with a mouse and
 * always on a touch screen.
 */
export function BoardTile({
	name,
	id,
	tasks,
	current,
	onOpen,
	action,
	title,
	icon,
	summary,
}: {
	name: string;
	id: number;
	tasks: TaskRecord[];
	current?: boolean;
	onOpen: () => void;
	action?: ReactNode;
	title?: string;
	icon?: ReactNode;
	/** Words after the counts, such as the board's lane names. */
	summary?: string;
}): JSX.Element {
	const queuedCount = tasks.filter((task) => task.stage === "queued").length;
	const counts = `${plural(tasks.length, "task")} · ${queuedCount} queued`;
	return (
		<div title={title} data-accent={coverOf(id).accent}>
			<GalleryCard
				icon={icon ?? <SquareKanbanIcon />}
				tone={toneOf(id)}
				title={name}
				description={
					summary === undefined || summary === ""
						? counts
						: `${counts} · ${summary}`
				}
				className={cn(current && "border-foreground/25")}
				trailing={
					<span className="flex items-center gap-1">
						{action === undefined ? null : (
							<span className="flex items-center [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/gallery-card:opacity-100 [@media(hover:hover)]:group-hover/gallery-card:opacity-100">
								{action}
							</span>
						)}
						<GalleryCardAction aria-label={`Open ${name}`} onClick={onOpen}>
							Open
						</GalleryCardAction>
					</span>
				}
			/>
		</div>
	);
}

/** The icon badge tone a board wears: its cover's accent, neutral for the Queue. */
export function toneOf(id: number): IconBadgeTone {
	const accent = coverOf(id).accent;
	return accent === undefined ? "neutral" : accent;
}

/**
 * Trello-like covers: muted, mid-dark blues, greens and the like that keep
 * white text readable without glaring. A board takes one by its id, so it
 * keeps its color. The classes are written out whole so Tailwind finds them.
 */
const COVERS = [
	{
		accent: "blue",
		gradient:
			"bg-gradient-to-br from-[oklch(0.52_0.12_252)] to-[oklch(0.42_0.12_258)]",
	},
	{
		accent: "green",
		gradient:
			"bg-gradient-to-br from-[oklch(0.52_0.1_155)] to-[oklch(0.42_0.1_160)]",
	},
	{
		accent: "amber",
		gradient:
			"bg-gradient-to-br from-[oklch(0.6_0.11_65)] to-[oklch(0.5_0.11_58)]",
	},
	{
		accent: "rose",
		gradient:
			"bg-gradient-to-br from-[oklch(0.54_0.12_15)] to-[oklch(0.44_0.12_10)]",
	},
	{
		accent: "violet",
		gradient:
			"bg-gradient-to-br from-[oklch(0.52_0.12_300)] to-[oklch(0.42_0.12_305)]",
	},
	{
		accent: "teal",
		gradient:
			"bg-gradient-to-br from-[oklch(0.52_0.09_200)] to-[oklch(0.42_0.09_205)]",
	},
	{
		accent: "indigo",
		gradient:
			"bg-gradient-to-br from-[oklch(0.5_0.12_272)] to-[oklch(0.4_0.12_275)]",
	},
] as const;

/**
 * A board's cover: the color it wears (slate for the Queue, id 0) and the
 * gradient and text classes that read on it.
 */
export function coverOf(id: number): {
	accent: (typeof COVERS)[number]["accent"] | undefined;
	className: string;
} {
	const text = "text-white [--cover-muted:rgb(255_255_255/0.85)]";
	if (id === 0) {
		return {
			accent: undefined,
			className: `bg-gradient-to-br from-slate-600 to-slate-800 ${text}`,
		};
	}
	const cover = COVERS[(id - 1 + COVERS.length) % COVERS.length] ?? COVERS[0];
	return {
		accent: cover.accent,
		className: `${cover.gradient} ${text}`,
	};
}

/** Wraps a tile so it can be dragged to another place; `locked` turns that off. */
export function SortableTile({
	board,
	locked,
	children,
}: {
	board: BoardRecord;
	locked: boolean;
	children: ReactNode;
}): JSX.Element {
	const { listeners, setNodeRef, transform, transition, isDragging } =
		useSortable({ id: board.id, disabled: locked });
	return (
		<li
			ref={setNodeRef}
			style={{ transform: CSS.Translate.toString(transform), transition }}
			className={cn(
				"relative list-none select-none [-webkit-touch-callout:none]",
				isDragging && "z-10 scale-[1.02] opacity-90 shadow-lg",
			)}
			{...(locked ? {} : listeners)}
		>
			{children}
		</li>
	);
}

/** `count` and `word`, made plural unless it is one. */
function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}
