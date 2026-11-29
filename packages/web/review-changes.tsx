import type { Change } from "@splates/server/plans/browser";
import { Maximize2Icon } from "lucide-react";
import { type JSX, useState } from "react";
import { fileUrl } from "./api";
import { type CardRecord, plainLine, sideOf } from "./before-after";
import { GROUP, ITEM, type Shown, useLightbox } from "./lightbox";
import { Markdown } from "./markdown";

/**
 * A review that lists what it built: one quiet line on how things were, a
 * headline on what was built, then a row for each change with its picture.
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
	const { open, lightbox } = useLightbox();
	return (
		<div
			{...{ [GROUP]: "" }}
			className="flex min-w-0 flex-col px-4 py-3.5 text-sm @max-md:py-2.5"
		>
			{before !== "" && (
				<p className="m-0 mb-1 text-muted-foreground">{beforeLine(before)}</p>
			)}
			{built !== "" && (
				<Markdown
					text={built}
					grouped={false}
					className="mb-3 font-medium text-[0.95rem] text-foreground leading-relaxed [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
				/>
			)}
			<ul aria-label="changes" className="m-0 flex list-none flex-col p-0">
				{changes.map((change, at) => (
					<li
						// biome-ignore lint/suspicious/noArrayIndexKey: changes keep the card's order
						key={at}
						className="flex min-w-0 gap-3 border-t py-3 first:border-t-0 first:pt-0 last:pb-0"
					>
						{change.picture !== null && (
							<Thumb picture={change.picture} open={open} />
						)}
						<div className="min-w-0 flex-1 text-muted-foreground leading-relaxed">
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

/** A change's picture, small beside it; clicking opens it full size. */
function Thumb({
	picture,
	open,
}: {
	picture: { src: string; alt: string };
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
	return (
		<button
			type="button"
			{...{ [ITEM]: JSON.stringify(shown) }}
			aria-label={`view ${picture.alt || "image"}`}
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

/** The Before line as the card says it: "Before, …" unless it already opens that way. */
export function beforeLine(text: string): string {
	return /^(before|was|previously)\b/i.test(text) ? text : `Before: ${text}`;
}
