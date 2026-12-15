import {
	AudioLinesIcon,
	EyeIcon,
	FilmIcon,
	ImageIcon,
	PencilIcon,
	XIcon,
} from "lucide-react";
import { type JSX, type ReactNode, type Ref, useRef, useState } from "react";
import { ATTACHMENT_CHIP } from "./attachment-chips";
import { Button } from "./components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "./components/ui/dialog";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "./components/ui/popover";
import { cn } from "./lib/utils";

/** One mark row shown inside the shared markup preview popover. */
export interface MarkupNoteRow {
	id: string;
	/** Short leading label such as `#1`, `0:12`, or `Drums 0:14–0:20`. */
	tag: string;
	/** Note text written for the mark; falls back to `(no note)` when blank. */
	text: string;
}

export interface MarkupChipPopoverProps {
	/** Inline chip contents rendered inside the trigger button. */
	trigger: ReactNode;
	/** Optional ref attached to the trigger button (for lightbox or tooltips). */
	triggerRef?: Ref<HTMLButtonElement>;
	/** Extra data attributes spread onto the trigger button (such as `data-lightbox`). */
	triggerProps?: Record<string, string>;
	/** Tooltip title on the trigger button. */
	title: string;
	/** Media kind used for fallback icon and remove confirmation wording. */
	kind: "image" | "video" | "audio";
	/** File or media title shown in the popover header. */
	heading: string;
	/** Optional 36×36 thumbnail URL (marked-up image or captured video frame). */
	thumbnailUrl?: string;
	/** Ordered list of marks/notes shown inside the popover. */
	notes: readonly MarkupNoteRow[];
	/** Extra classes appended to the trigger button. */
	className?: string;
	/** Whether `View` is clickable (defaults to true). */
	canView?: boolean;
	onView: () => void;
	onEdit: () => void;
	onRemove: () => void;
}

/**
 * Shared inline chip and preview popover for marked-up images, video, and audio
 * in the composer: displays a compact thumbnail or icon, title, scannable list
 * of marks, and View / Edit marks / Remove actions with removal confirmation.
 */
export function MarkupChipPopover({
	trigger,
	triggerRef,
	triggerProps,
	title,
	kind,
	heading,
	thumbnailUrl,
	notes,
	className,
	canView = true,
	onView,
	onEdit,
	onRemove,
}: MarkupChipPopoverProps): JSX.Element {
	const [open, setOpen] = useState(false);
	const [asking, setAsking] = useState(false);
	const popup = useRef<HTMLDivElement>(null);
	const count = notes.length;

	return (
		<>
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger
					ref={triggerRef}
					{...triggerProps}
					title={title}
					className={cn(
						ATTACHMENT_CHIP,
						"cursor-pointer hover:bg-muted data-popup-open:bg-muted",
						className,
					)}
				>
					{trigger}
				</PopoverTrigger>
				<PopoverContent
					ref={popup}
					tabIndex={-1}
					initialFocus={popup}
					side="top"
					align="start"
					sideOffset={8}
					data-slot="markup-chip-popover"
					className="w-[300px] max-w-[calc(100vw-2rem)] gap-0 overflow-hidden rounded-xl p-0 shadow-lg"
				>
					<div className="flex items-center gap-2.5 border-b px-3 py-2.5">
						{thumbnailUrl !== undefined ? (
							<img
								src={thumbnailUrl}
								alt=""
								className="size-9 shrink-0 rounded-lg border border-foreground/8 object-cover"
							/>
						) : (
							<span
								aria-hidden
								className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
							>
								{kind === "audio" ? (
									<AudioLinesIcon className="size-4" />
								) : kind === "video" ? (
									<FilmIcon className="size-4" />
								) : (
									<ImageIcon className="size-4" />
								)}
							</span>
						)}
						<div className="min-w-0 flex-1">
							<div className="truncate font-semibold text-[13px] text-foreground leading-tight">
								{heading}
							</div>
							<div className="mt-0.5 text-muted-foreground text-xs leading-tight">
								{count === 1 ? "1 mark" : `${count} marks`}
							</div>
						</div>
					</div>
					{count > 0 && (
						<ul
							aria-label="Marks"
							className="flex max-h-40 flex-col gap-1.5 overflow-y-auto border-b bg-muted/25 px-3 py-2"
						>
							{notes.map((row) => (
								<li
									key={row.id}
									className="flex items-baseline gap-2 text-xs leading-snug"
								>
									<span className="shrink-0 font-semibold text-foreground tabular-nums">
										{row.tag}
									</span>
									<span className="min-w-0 truncate text-muted-foreground">
										{row.text.trim() || "(no note)"}
									</span>
								</li>
							))}
						</ul>
					)}
					<div className="flex items-center gap-0.5 p-1.5">
						<button
							type="button"
							disabled={!canView}
							onClick={() => {
								setOpen(false);
								onView();
							}}
							className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 font-medium text-foreground text-xs outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
						>
							<EyeIcon aria-hidden className="size-3.5 text-muted-foreground" />
							View
						</button>
						<button
							type="button"
							onClick={() => {
								setOpen(false);
								onEdit();
							}}
							className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 font-medium text-foreground text-xs outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
						>
							<PencilIcon
								aria-hidden
								className="size-3.5 text-muted-foreground"
							/>
							Edit marks
						</button>
						<button
							type="button"
							onClick={() => {
								setOpen(false);
								setAsking(true);
							}}
							className="ml-auto inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 font-medium text-destructive text-xs outline-none transition-colors hover:bg-destructive/10 focus-visible:ring-2 focus-visible:ring-ring"
						>
							<XIcon aria-hidden className="size-3.5" />
							Remove
						</button>
					</div>
				</PopoverContent>
			</Popover>
			<Dialog open={asking} onOpenChange={setAsking}>
				<DialogContent showCloseButton={false}>
					<DialogHeader>
						<DialogTitle>Remove this {kind}?</DialogTitle>
						<DialogDescription>
							{heading} goes, and{" "}
							{count === 1 ? "its mark" : `its ${count} marks`} with it.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={() => setAsking(false)}>
							Keep
						</Button>
						<Button
							variant="destructive"
							onClick={() => {
								setAsking(false);
								onRemove();
							}}
						>
							Remove
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
