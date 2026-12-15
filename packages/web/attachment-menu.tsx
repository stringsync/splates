import { useAui, useAuiState } from "@assistant-ui/react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { mergeRegister } from "@lexical/utils";
import {
	BLUR_COMMAND,
	COMMAND_PRIORITY_HIGH,
	FOCUS_COMMAND,
	KEY_DOWN_COMMAND,
	type LexicalEditor,
} from "lexical";
import { AlertCircleIcon, EyeIcon, PencilIcon, XIcon } from "lucide-react";
import { type JSX, use, useEffect, useRef, useState } from "react";
import { useAnnotate } from "./annotate";
import { Annotation } from "./annotation";
import {
	ATTACHMENT_CHIP,
	attachmentName,
	ChipFace,
	chippedAlready,
	ForgetAttachment,
	type Placed,
	shelfOf,
} from "./attachment-chips";
import {
	kindOf,
	shown,
} from "./components/assistant-ui/elements/attachment-thumb";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { Kbd } from "./components/ui/kbd";
import { Tooltip, TooltipContent } from "./components/ui/tooltip";
import { AttachmentChips } from "./composer-editor";
import { useFileSrc } from "./hooks/use-file-src";
import { useBinding, useShortcutLabel } from "./hooks/use-shortcut";
import { cn } from "./lib/utils";
import { useLightbox } from "./lightbox";
import { MarkupChipPopover, type MarkupNoteRow } from "./markup-chip-popover";
import { useMediaAnnotate } from "./media-annotate";
import { formatMediaRange, markOfPendingNote } from "./media-annotation";
import { usePendingMediaNotes } from "./media-note-chips";
import { Spinner } from "./pending";
import { matches } from "./shortcuts";

/** Where an SVG is kept, which cannot be marked up. */
const SVG = /\.svg$/i;

/**
 * The chip of an attachment on its way in the composer, the only place the
 * composer shows it: a tap opens a menu to view it in the lightbox, mark it
 * up when it is an image or media file, or remove it, its chips with it. Once
 * marked up, it opens the shared preview popover.
 */
export function AttachmentMenu({ placed }: { placed: Placed }): JSX.Element {
	const aui = useAui();
	const forget = use(ForgetAttachment);
	const attachment = useAuiState(
		(state) =>
			state.composer.attachments.filter(
				(each) => shelfOf(each.type) === placed.shelf,
			)[placed.at - 1],
	);
	const status = attachment?.status;
	return (
		<AttachedMenu
			placed={placed}
			attached={{
				file: attachment?.file,
				name: attachment?.name ?? "",
				kind: kindOf(attachment?.type ?? "", attachment?.contentType),
				image: attachment?.type === "image",
				uploading: status?.type === "running",
				failed:
					status?.type === "incomplete" && status.reason === "error"
						? (status.message ?? "Upload failed")
						: undefined,
				remove: () => {
					if (attachment === undefined) {
						return;
					}
					forget(placed);
					void aui.composer().attachment({ id: attachment.id }).remove();
				},
				replace: (marked) =>
					attachment === undefined
						? Promise.resolve()
						: replace(aui.composer(), attachment.id, marked),
			}}
		/>
	);
}

/** An attachment as its chip's menu works it, wherever it is attached. */
export interface Attached {
	file: File | undefined;
	name: string;
	kind: ReturnType<typeof kindOf>;
	/** Whether it is sent as an image, which can be marked up. */
	image: boolean;
	uploading: boolean;
	/** Why it failed to upload, if it did. */
	failed: string | undefined;
	/** Takes it off, its chips with it. */
	remove(): void;
	/** Puts `marked` in its place, as a mark up does. */
	replace(marked: File): Promise<void>;
}

/**
 * The chip of `attached`, an attachment on its way: unmarked attachments open
 * a quiet dropdown menu, while marked-up images, video, and audio open the
 * shared preview popover showing thumbnail/icon, mark notes, View, Edit marks,
 * and Remove. While the caret is just after an image chip, its shortcut marks
 * it up too.
 */
export function AttachedMenu({
	placed,
	attached,
}: {
	placed: Placed;
	attached: Attached;
}): JSX.Element {
	const [editor] = useLexicalComposerContext();
	const { file, name, kind, failed, uploading } = attached;
	const src = useFileSrc(file);
	const isMedia = kind === "video" || kind === "audio";
	const markable = attached.image && file !== undefined && !SVG.test(name);
	const mediaMarkable = isMedia && src !== undefined;
	// Marked up, the keyboard goes back to writing.
	const input = useRef<HTMLElement | null>(null);
	const annotator = useAnnotate(input);
	const mediaAnnotator = useMediaAnnotate(input);
	const { notesForAttachment, replaceAttachmentNotes, removeAttachmentNotes } =
		usePendingMediaNotes();
	const attachmentMediaNotes =
		isMedia && file !== undefined ? notesForAttachment(file) : [];

	const markUp = async () => {
		if (
			mediaMarkable &&
			file !== undefined &&
			(kind === "video" || kind === "audio")
		) {
			input.current = editor.getRootElement();
			const existing = attachmentMediaNotes.map(markOfPendingNote);
			const notes = await mediaAnnotator.open(
				{
					kind,
					title: name,
					url: src,
				},
				existing,
			);
			if (notes !== null) {
				replaceAttachmentNotes(file, notes);
				input.current?.focus();
			}
			return;
		}
		if (file === undefined) {
			return;
		}
		input.current = editor.getRootElement();
		const marked = await annotator.open(file);
		if (marked !== file) {
			// It keeps the chip the image it stands in for has.
			chippedAlready(marked);
			await attached.replace(marked);
			input.current?.focus();
		}
	};
	const { open, show, lightbox } = useLightbox(
		markable
			? {
					load: async () => {
						input.current = editor.getRootElement();
						return file ?? null;
					},
					save: async (marked) => {
						chippedAlready(marked);
						await attached.replace(marked);
						input.current?.focus();
					},
					finalFocus: input,
				}
			: undefined,
	);
	const chip = useRef<HTMLButtonElement>(null);
	const offering = useMarkUpAtCaret(
		editor,
		markable ? attachmentName(placed.shelf, placed.at - 1) : null,
		markUp,
	);
	const view = () => {
		if (kind === "audio" && src !== undefined) {
			show([{ url: src, alt: name, video: false, audio: true }], 0);
		} else if (kind === "file" || kind === "audio") {
			window.open(src, "_blank", "noreferrer");
		} else if (chip.current !== null) {
			open(chip.current);
		}
	};
	const imageMarks = Annotation.marksOf(file);
	const isMarked = imageMarks.length > 0 || attachmentMediaNotes.length > 0;
	const remove = () => {
		if (isMedia && file !== undefined) {
			removeAttachmentNotes(file);
		}
		attached.remove();
	};
	const chipStatus = uploading ? (
		<Spinner aria-hidden className="size-3 shrink-0 text-muted-foreground" />
	) : failed !== undefined ? (
		<AlertCircleIcon aria-hidden className="size-3 shrink-0 text-destructive" />
	) : null;
	const chipFace = (
		<>
			{chipStatus}
			<ChipFace
				{...placed}
				marked={isMarked}
				mediaKind={kind === "video" || kind === "audio" ? kind : undefined}
			/>
		</>
	);
	const lightboxAttrs =
		src !== undefined && kind !== "file" && kind !== "audio"
			? shown(src, name, kind)
			: undefined;

	const noteRows: MarkupNoteRow[] =
		imageMarks.length > 0
			? imageMarks.map((mark, idx) => ({
					id: `img-${idx}`,
					tag: `#${idx + 1}`,
					text: mark.note,
				}))
			: attachmentMediaNotes.map((note) => {
					const range = formatMediaRange(note.time, note.end);
					return {
						id: note.id,
						tag: note.stem ? `${note.stem} ${range}` : range,
						text: note.note,
					};
				});
	const thumbnailUrl =
		imageMarks.length > 0
			? src
			: attachmentMediaNotes.find((each) => each.thumbnailUrl !== undefined)
					?.thumbnailUrl;

	return (
		<>
			{isMarked &&
			(kind === "image" || kind === "video" || kind === "audio") ? (
				<MarkupChipPopover
					trigger={chipFace}
					triggerRef={chip}
					triggerProps={lightboxAttrs}
					title={failed === undefined ? name : `${name}: ${failed}`}
					kind={kind}
					heading={name || attachmentName(placed.shelf, placed.at - 1)}
					thumbnailUrl={thumbnailUrl}
					notes={noteRows}
					className={failed !== undefined ? "border-destructive/60" : undefined}
					canView={src !== undefined}
					onView={view}
					onEdit={() => void markUp()}
					onRemove={remove}
				/>
			) : (
				<DropdownMenu>
					<DropdownMenuTrigger
						ref={chip}
						{...(lightboxAttrs ?? {})}
						title={failed === undefined ? name : `${name}: ${failed}`}
						className={cn(
							ATTACHMENT_CHIP,
							"cursor-pointer hover:bg-muted data-popup-open:bg-muted",
							failed !== undefined && "border-destructive/60",
						)}
					>
						{chipFace}
					</DropdownMenuTrigger>
					<DropdownMenuContent className="w-auto">
						<DropdownMenuItem disabled={src === undefined} onClick={view}>
							<EyeIcon />
							View
						</DropdownMenuItem>
						{(markable || mediaMarkable) && (
							<DropdownMenuItem onClick={() => void markUp()}>
								<PencilIcon />
								Mark up
							</DropdownMenuItem>
						)}
						<DropdownMenuSeparator />
						<DropdownMenuItem variant="destructive" onClick={remove}>
							<XIcon />
							Remove
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			<Tooltip open={offering !== null}>
				<TooltipContent anchor={chip}>
					Mark up <Kbd>{offering}</Kbd>
				</TooltipContent>
			</Tooltip>
			{lightbox}
			{annotator.annotate}
			{mediaAnnotator.annotate}
		</>
	);
}

/**
 * The label of the shortcut that marks up attachment `id` with `markUp`,
 * while the caret in `editor` is just after its chip, and the shortcut
 * then; null otherwise, as for no `id` or on a touch device.
 */
function useMarkUpAtCaret(
	editor: LexicalEditor,
	id: string | null,
	markUp: () => Promise<void>,
): string | null {
	const label = useShortcutLabel("shortcuts.markUp");
	const shortcut = useBinding("shortcuts.markUp");
	const [at, setAt] = useState(false);
	const run = useRef(markUp);
	run.current = markUp;
	const on = id !== null && label !== null;
	useEffect(() => {
		if (!on) {
			return;
		}
		const chips = new AttachmentChips(editor);
		const here = () =>
			chips.beforeCaret() === id &&
			editor.getRootElement()?.contains(document.activeElement) === true;
		const check = () => setAt(here());
		check();
		return mergeRegister(
			editor.registerUpdateListener(check),
			// Focus lands after the command runs, and leaves after it too.
			editor.registerCommand(
				FOCUS_COMMAND,
				() => {
					queueMicrotask(check);
					return false;
				},
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				BLUR_COMMAND,
				() => {
					setAt(false);
					return false;
				},
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				KEY_DOWN_COMMAND,
				(event) => {
					if (!matches(event, shortcut) || !here()) {
						return false;
					}
					// Ahead of the paste it would otherwise be.
					event.preventDefault();
					void run.current();
					return true;
				},
				COMMAND_PRIORITY_HIGH,
			),
		);
	}, [editor, on, id, shortcut]);
	return on && at ? label : null;
}

/**
 * Puts `file` in the place of attachment `id` in `composer`. Nothing replaces
 * an attachment where it is, so it goes, with those after it, and they come
 * back in their order.
 */
async function replace(
	composer: ReturnType<ReturnType<typeof useAui>["composer"]>,
	id: string,
	file: File,
): Promise<void> {
	const all = composer.getState().attachments;
	const after = all.slice(all.findIndex((each) => each.id === id) + 1);
	for (const each of [{ id }, ...after]) {
		await composer.attachment({ id: each.id }).remove();
	}
	await composer.addAttachment(file);
	for (const each of after) {
		await composer.addAttachment(
			each.file ?? {
				type: each.type,
				name: each.name,
				contentType: each.contentType,
				content: each.content ?? [],
			},
		);
	}
}
