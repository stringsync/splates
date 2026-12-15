import { AudioLinesIcon, FileIcon, FilmIcon, ImageIcon } from "lucide-react";
import { createContext, type JSX } from "react";
import { outsideCode } from "./markdown";

/**
 * Which count an attachment is named in: its images, which an agent that
 * takes images sees, and every other file, which it gets as a link.
 */
export type Shelf = "image" | "file";

/** Annotated media kinds that appear inline as `[Video N]` / `[Audio N]` chips. */
export type MediaMarkupKind = "video" | "audio";

const WORDS: Record<Shelf, string> = { image: "Image", file: "File" };
const MEDIA_WORDS: Record<MediaMarkupKind, string> = {
	video: "Video",
	audio: "Audio",
};

/** The shelf an attachment of `type` is counted on. */
export function shelfOf(type: string): Shelf {
	return type === "image" ? "image" : "file";
}

/**
 * An attachment named in a line, as the composer writes its chip: `[Image 2]`
 * for the second image the message carries and `[File 1]` for its first
 * other file, the order the agent is sent each in.
 */
export const ATTACHMENT_REFERENCE = /\[((?:Image|File) (\d+))\]/;

/**
 * A marked-up video or audio reference in a line, as the composer writes its
 * inline chip: `[Video 1]` or `[Audio 1]`.
 */
export const MEDIA_MARKUP_REFERENCE = /\[((?:Video|Audio) (\d+))\]/;

/** Where a link written by `linkAttachments` points, read back by `attachmentIn`. */
const ATTACHMENT_LINK = /^#attached-(image|file)=(\d+)$/;

/** Where a media markup link written by `linkAttachments` points, read back by `mediaMarkupIn`. */
const MEDIA_MARKUP_LINK = /^#media-markup-(video|audio)=(\d+)$/;

/** What the attachment at `at`, counted from 0, on its message's `shelf` is called. */
export function attachmentName(shelf: Shelf, at: number): string {
	return `${WORDS[shelf]} ${at + 1}`;
}

/** What the marked-up media asset at `at`, counted from 0, of `kind` is called. */
export function mediaMarkupName(kind: MediaMarkupKind, at: number): string {
	return `${MEDIA_WORDS[kind]} ${at + 1}`;
}

/** An attachment by its shelf and its place there, counted from 1. */
export interface Placed {
	shelf: Shelf;
	at: number;
}

/** A marked-up video or audio asset by its kind and its 1-based place there. */
export interface PlacedMedia {
	kind: MediaMarkupKind;
	at: number;
}

/**
 * Takes the chips of attachment `placed` out of the composer, as it is
 * removed.
 */
export const ForgetAttachment = createContext<(placed: Placed) => void>(
	() => undefined,
);

/**
 * Takes the chips of marked-up video/audio `placed` out of the composer, as it
 * is removed.
 */
export const ForgetMediaMarkup = createContext<(placed: PlacedMedia) => void>(
	() => undefined,
);

/** Which attachment `name` calls, or null when it names none. */
export function attachmentNumber(name: string): Placed | null {
	const found = /^(Image|File) (\d+)$/.exec(name);
	return found === null
		? null
		: {
				shelf: found[1] === "Image" ? "image" : "file",
				at: Number(found[2]),
			};
}

/** Which marked-up video/audio `name` calls, or null when it names none. */
export function mediaMarkupNumber(name: string): PlacedMedia | null {
	const found = /^(Video|Audio) (\d+)$/.exec(name);
	return found === null
		? null
		: {
				kind: found[1] === "Video" ? "video" : "audio",
				at: Number(found[2]),
			};
}

/**
 * The files a message carries whose chip is written already or was left out
 * on purpose, so attaching one writes its chip once: not again when it comes
 * back, marked up or sent back unsent.
 */
const chipped = new WeakSet<File>();

/**
 * Whether `file` is newly attached and wants its chip written, which it
 * wants only once.
 */
export function wantsChip(file: File): boolean {
	if (chipped.has(file)) {
		return false;
	}
	chipped.add(file);
	return true;
}

/** Takes `file` as chipped already, for one that stands in for another. */
export function chippedAlready(file: File): void {
	chipped.add(file);
}

/**
 * `text` with each attachment and media-markup chip outside code made a link
 * that `attachmentIn` / `mediaMarkupIn` reads back, so a sent message draws
 * it as its chip where it stands.
 */
export function linkAttachments(text: string): string {
	return outsideCode(text, (prose) =>
		prose
			.replace(
				new RegExp(ATTACHMENT_REFERENCE.source, "g"),
				(_, name: string, at: string) =>
					`[${name}](#attached-${attachmentNumber(name)?.shelf}=${at})`,
			)
			.replace(
				new RegExp(MEDIA_MARKUP_REFERENCE.source, "g"),
				(_, name: string, at: string) =>
					`[${name}](#media-markup-${mediaMarkupNumber(name)?.kind}=${at})`,
			),
	);
}

/** The attachment a link written by `linkAttachments` names, or null. */
export function attachmentIn(href: string | undefined): Placed | null {
	const link = ATTACHMENT_LINK.exec(href ?? "");
	return link === null
		? null
		: { shelf: link[1] as Shelf, at: Number(link[2]) };
}

/** The marked-up video/audio a link written by `linkAttachments` names, or null. */
export function mediaMarkupIn(href: string | undefined): PlacedMedia | null {
	const link = MEDIA_MARKUP_LINK.exec(href ?? "");
	return link === null
		? null
		: { kind: link[1] as MediaMarkupKind, at: Number(link[2]) };
}

/**
 * What an attachment's chip shows: its kind's icon, and its name, with a pink
 * dot on the chip's corner when `marked` (an image or media file marked up).
 * The chip must be positioned, as `ATTACHMENT_CHIP` is.
 */
export function ChipFace({
	shelf,
	at,
	marked = false,
	mediaKind,
}: Placed & {
	marked?: boolean;
	/** Optional media icon override when a file attachment is video or audio. */
	mediaKind?: MediaMarkupKind;
}): JSX.Element {
	const Icon =
		mediaKind === "video"
			? FilmIcon
			: mediaKind === "audio"
				? AudioLinesIcon
				: shelf === "image"
					? ImageIcon
					: FileIcon;
	return (
		<>
			<Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
			{attachmentName(shelf, at - 1)}
			{marked && <MarkedDot />}
		</>
	);
}

/**
 * What a marked-up video or audio chip shows: its media icon, its numbered
 * label (`Video 1`, `Audio 1`), and the binary pink dot when `marked`.
 */
export function MediaChipFace({
	kind,
	at,
	marked = false,
}: PlacedMedia & { marked?: boolean }): JSX.Element {
	const Icon = kind === "video" ? FilmIcon : AudioLinesIcon;
	return (
		<>
			<Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
			{mediaMarkupName(kind, at - 1)}
			{marked && <MarkedDot />}
		</>
	);
}

function MarkedDot(): JSX.Element {
	return (
		<span
			role="img"
			aria-label="marked up"
			className="-top-1 -right-1 absolute size-[7px] rounded-full bg-pink-500 ring-2 ring-background"
		/>
	);
}

export const ATTACHMENT_CHIP =
	"relative inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 align-middle font-medium text-foreground/90 text-xs";
