import type { Change } from "@splates/server/plans/browser";
import { Maximize2Icon } from "lucide-react";
import { type JSX, useState } from "react";
import { cn } from "#web/lib/utils.ts";
import { fileUrl } from "./api";
import { type CardRecord, plainLine, sideOf } from "./before-after";
import { useImagePreviewsExpanded } from "./image-previews";
import { GROUP, ITEM, type Shown, useLightbox } from "./lightbox";
import { Markdown } from "./markdown";

/**
 * A review that lists what it built: a short track from how things were
 * (a hollow dot) to a headline on what was built (a green dot), then a row for each change with its picture.
 * `record` is the task's record, when it has one; `summary` stands in for
 * its After otherwise.
 */
export function ReviewChanges({
	record,
	summary,
	changes,
}: {
	record: CardRecord | null;
	summary: string;
	changes: readonly Change[];
}): JSX.Element {
	const before = record === null ? "" : plainLine(firstLine(record.before));
	const built = record === null ? summary : firstLine(record.after) || summary;
	const expanded = useImagePreviewsExpanded();
	const { open, lightbox } = useLightbox();
	return (
		<div
			{...{ [GROUP]: "" }}
			className="flex min-w-0 flex-col px-4 py-3.5 text-sm @max-md:py-2.5"
		>
			{before !== "" && built !== "" ? (
				<ol
					aria-label="before and after"
					className="relative m-0 mb-3 flex list-none flex-col gap-2 p-0 pl-[22px]"
				>
					<li className="relative text-muted-foreground leading-relaxed before:absolute before:top-[17px] before:-bottom-3.5 before:-left-[17px] before:w-px before:bg-border">
						<span
							aria-hidden
							className="absolute top-1.5 -left-[22px] size-[11px] rounded-full border-[1.5px] border-muted-foreground/70 bg-card"
						/>
						{beforeLine(before)}
					</li>
					<li className="relative">
						<span
							aria-hidden
							className="absolute top-1.5 -left-[22px] size-[11px] rounded-full bg-success"
						/>
						<Headline text={built} className="mb-0" />
					</li>
				</ol>
			) : (
				built !== "" && <Headline text={built} className="mb-3" />
			)}
			<ul aria-label="changes" className="m-0 flex list-none flex-col p-0">
				{changes.map((change, at) => (
					<li
						// biome-ignore lint/suspicious/noArrayIndexKey: changes keep the card's order
						key={at}
						className={cn(
							"flex min-w-0 border-t first:border-t-0 first:pt-0 last:pb-0",
							expanded ? "flex-col gap-2 py-3.5" : "gap-3 py-3",
						)}
					>
						{change.picture !== null && (
							<Picture
								picture={change.picture}
								expanded={expanded}
								open={open}
							/>
						)}
						<div
							className={cn(
								"min-w-0 text-muted-foreground leading-relaxed",
								!expanded && "flex-1",
							)}
						>
							{change.lead !== "" && (
								<Markdown
									inline
									text={change.lead}
									className="font-semibold text-foreground"
								/>
							)}
							{change.lead !== "" && change.body !== "" && " "}
							{change.body !== "" && <Markdown inline text={change.body} />}
						</div>
					</li>
				))}
			</ul>
			{lightbox}
		</div>
	);
}

/** What was built, in the card's headline type. */
function Headline({
	text,
	className,
}: {
	text: string;
	className: string;
}): JSX.Element {
	return (
		<Markdown
			text={text}
			grouped={false}
			className={`${className} font-medium text-[0.95rem] text-foreground leading-relaxed [&_p:first-child]:mt-0 [&_p:last-child]:mb-0`}
		/>
	);
}

/**
 * A change's picture: a compact thumbnail beside the text when inline previews
 * are collapsed, or an expanded preview above the text when toggled on.
 * Clicking opens the lightbox.
 */
function Picture({
	picture,
	expanded,
	open,
}: {
	picture: { src: string; alt: string };
	expanded: boolean;
	open: (from: Element) => void;
}): JSX.Element | null {
	const [failed, setFailed] = useState(false);
	// Only a file splates holds can be shown; anything else is left to the words.
	if (!picture.src.startsWith("/") || failed) {
		return null;
	}
	const shown: Shown = {
		url: fileUrl(picture.src),
		alt: picture.alt,
		video: VIDEO.test(picture.src),
	};
	if (expanded) {
		if (shown.video) {
			return (
				<span
					{...{ [ITEM]: JSON.stringify(shown) }}
					className="group/media relative flex w-fit min-w-0 max-w-full flex-col self-start overflow-hidden rounded-lg border bg-card text-card-foreground"
				>
					{/* biome-ignore lint/a11y/useMediaCaption: an agent's screen recording has no captions to give */}
					<video
						src={shown.url}
						title={picture.alt}
						controls
						preload="metadata"
						onError={() => setFailed(true)}
						className="block h-auto max-h-96 max-w-full"
					/>
					<button
						type="button"
						aria-label={`view ${picture.alt || "recording"}`}
						onClick={(event) => open(event.currentTarget)}
						className="absolute top-2 right-2 flex size-7 cursor-zoom-in items-center justify-center rounded-md bg-black/60 text-white opacity-0 transition-opacity group-hover/media:opacity-100 focus-visible:opacity-100"
					>
						<Maximize2Icon className="size-3.5" />
					</button>
				</span>
			);
		}
		return (
			<button
				type="button"
				{...{ [ITEM]: JSON.stringify(shown) }}
				aria-label={`view ${picture.alt || "image"}`}
				onClick={(event) => open(event.currentTarget)}
				className="group/thumb relative flex w-fit min-w-0 max-w-full cursor-zoom-in self-start overflow-hidden rounded-lg border bg-white transition-colors hover:border-foreground/25"
			>
				<img
					src={shown.url}
					alt={picture.alt}
					loading="lazy"
					onError={() => setFailed(true)}
					className="block h-auto max-h-96 w-auto max-w-full object-contain"
				/>
				<span className="pointer-events-none absolute top-2 right-2 flex size-7 items-center justify-center rounded-md bg-black/60 text-white opacity-0 transition-opacity group-hover/thumb:opacity-100 group-focus-visible/thumb:opacity-100">
					<Maximize2Icon className="size-3.5" />
				</span>
			</button>
		);
	}
	return (
		<button
			type="button"
			{...{ [ITEM]: JSON.stringify(shown) }}
			aria-label={`view ${picture.alt || (shown.video ? "recording" : "image")}`}
			onClick={(event) => open(event.currentTarget)}
			className="group/thumb relative h-16 w-24 shrink-0 cursor-zoom-in overflow-hidden rounded-lg border bg-white transition-colors hover:border-foreground/25"
		>
			{shown.video ? (
				<video
					src={shown.url}
					muted
					preload="metadata"
					onError={() => setFailed(true)}
					className="size-full object-cover object-top"
				/>
			) : (
				<img
					src={shown.url}
					alt={picture.alt}
					loading="lazy"
					onError={() => setFailed(true)}
					className="size-full object-cover object-top"
				/>
			)}
			<span className="pointer-events-none absolute top-1 right-1 flex size-5 items-center justify-center rounded bg-black/60 text-white opacity-0 transition-opacity group-hover/thumb:opacity-100 group-focus-visible/thumb:opacity-100">
				<Maximize2Icon className="size-3" />
			</span>
		</button>
	);
}

/** The recordings a change may show, by extension, as `media.tsx` knows them. */
const VIDEO = /\.(mp4|webm|mov)$/i;

/** A record side's first line of words, its pictures and labels set aside. */
function firstLine(text: string): string {
	const side = sideOf(text);
	return (
		[
			...side.words,
			...side.variants.actual.words,
			...side.variants.expected.words,
		][0] ?? ""
	);
}

/** The Before line as the track says it, a leading "Before:" dropped since the hollow dot says it. */
export function beforeLine(text: string): string {
	return text.replace(/^before\s*[:,]\s*/i, "");
}
