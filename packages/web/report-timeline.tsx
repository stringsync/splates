import {
	parseTimeline,
	reportBody,
	type TimelineItem,
	type TimelineKind,
} from "@splates/server/plans/browser";
import { type JSX, useMemo, useState } from "react";
import {
	ToggleGroup,
	ToggleGroupItem,
} from "#web/components/ui/toggle-group.tsx";
import { cn } from "#web/lib/utils.ts";
import { type CardRecord, sideOf } from "./before-after";
import { CardSection } from "./card-section";
import { GROUP } from "./lightbox";
import { Markdown } from "./markdown";
import { paragraphs } from "./merged-body";

export interface TerminalContent {
	summaryLead: string;
	/** Whether summaryLead came from a title reason, so CSS capitalizes its opening letter without changing DOM text. */
	leadReason: boolean;
	summaryDetail: string;
	before: string;
	after: string;
	timeline: TimelineItem[];
	legacyRest: string;
}

/**
 * Resolves what a terminal card (`Done` or `Removed`) shows from the report's
 * title reason, its markdown body, and (for merged tasks) its saved outcome.
 */
export function terminalContent({
	reason,
	body,
	record,
	legacyOutcome,
}: {
	reason: string | null;
	body: string;
	record: CardRecord | null;
	/** Raw `landed.outcome.outcome` when `record` is null (older `## Outcome` records). */
	legacyOutcome?: string;
}): TerminalContent {
	const parsed = reportBody(body);
	const before = combineSides(record?.before ?? "", parsed.before);
	const after = combineSides(record?.after ?? "", parsed.after);
	const timeline =
		parsed.timeline.length > 0
			? parsed.timeline
			: parseTimeline(record?.timeline ?? "");

	const [summaryLead, summaryDetail, leadReason] = buildSummary(
		reason,
		parsed.summary,
		record === null ? (legacyOutcome ?? "") : "",
	);
	const legacyParts = [
		parsed.rest,
		record === null &&
		(reason !== null || parsed.summary !== "") &&
		legacyOutcome !== undefined &&
		legacyOutcome.trim() !== ""
			? legacyOutcome.trim()
			: "",
		record === null &&
		reason === null &&
		parsed.summary === "" &&
		legacyOutcome !== undefined
			? paragraphs(legacyOutcome).slice(1).join("\n\n")
			: "",
	].filter((each) => each !== "");

	return {
		summaryLead,
		leadReason,
		summaryDetail,
		before,
		after,
		timeline,
		legacyRest: legacyParts.join("\n\n"),
	};
}

/** True when `content` has any visible section to render inside the card. */
export function hasTerminalContent(content: TerminalContent): boolean {
	return (
		content.summaryLead !== "" ||
		content.summaryDetail !== "" ||
		content.before !== "" ||
		content.after !== "" ||
		content.timeline.length > 0 ||
		content.legacyRest !== ""
	);
}

/**
 * The body of a terminal card (`Done` or `Removed`): a concise Summary lead,
 * followed by a connected rail Timeline that bookends Before and After
 * (reusing Splates's standard lightbox media cards) and highlights Pivot,
 * Decision, and Caveat callouts.
 */
export function TerminalBody({
	content,
}: {
	content: TerminalContent;
}): JSX.Element | null {
	const hasSummary =
		content.summaryLead !== "" ||
		content.summaryDetail !== "" ||
		content.legacyRest !== "";
	const hasTimeline =
		content.before !== "" ||
		content.after !== "" ||
		content.timeline.length > 0;
	if (!hasSummary && !hasTimeline) {
		return null;
	}
	return (
		<div
			{...{ [GROUP]: "" }}
			className="flex min-w-0 flex-col gap-0 px-4 py-3.5 text-sm @max-md:py-2.5"
		>
			{hasSummary && (
				<CardSection label="Summary" title="Summary" ruled={false}>
					<div className="flex min-w-0 flex-col gap-2">
						{content.summaryLead !== "" && (
							<Markdown
								text={content.summaryLead}
								grouped={false}
								className={cn(
									"font-medium text-[0.95rem] text-foreground leading-relaxed [&_p:first-child]:mt-0 [&_p:last-child]:mb-0",
									content.leadReason &&
										"[&_p:first-child]:first-letter:uppercase",
								)}
							/>
						)}
						{content.summaryDetail !== "" && (
							<Markdown
								text={content.summaryDetail}
								grouped={false}
								className="text-muted-foreground leading-relaxed [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
							/>
						)}
						{content.legacyRest !== "" && (
							<section
								aria-label="outcome"
								className="flex min-w-0 flex-col gap-2"
							>
								<Markdown
									text={content.legacyRest}
									grouped={false}
									className="leading-relaxed [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
								/>
							</section>
						)}
					</div>
				</CardSection>
			)}
			{hasTimeline && (
				<CardSection label="Timeline" title="Timeline" ruled={hasSummary}>
					<TimelineRail
						before={content.before}
						after={content.after}
						items={content.timeline}
					/>
				</CardSection>
			)}
		</div>
	);
}

function TimelineRail({
	before,
	after,
	items,
}: {
	before: string;
	after: string;
	items: readonly TimelineItem[];
}): JSX.Element {
	const hasBefore = before !== "";
	const hasAfter = after !== "";
	const total = (hasBefore ? 1 : 0) + items.length + (hasAfter ? 1 : 0);
	let index = 0;

	return (
		<ol aria-label="timeline" className="relative flex min-w-0 flex-col">
			{hasBefore && (
				<BookendNode kind="before" text={before} last={++index === total} />
			)}
			{items.map((item, at) => {
				const isLast = ++index === total;
				return (
					<TimelineStepNode
						// biome-ignore lint/suspicious/noArrayIndexKey: timeline entries are rendered in fixed report order
						key={at}
						item={item}
						last={isLast}
					/>
				);
			})}
			{hasAfter && (
				<BookendNode kind="after" text={after} last={++index === total} />
			)}
		</ol>
	);
}

const CALLOUT_STYLE: Record<
	Exclude<TimelineKind, "step">,
	{ label: string; dot: string; pill: string }
> = {
	pivot: {
		label: "Pivot",
		dot: "bg-warning ring-3 ring-warning/15",
		pill: "bg-warning/12 text-warning",
	},
	decision: {
		label: "Decision",
		dot: "bg-info ring-3 ring-info/15",
		pill: "bg-info/12 text-info",
	},
	caveat: {
		label: "Caveat",
		dot: "bg-destructive ring-3 ring-destructive/15",
		pill: "bg-destructive/12 text-destructive",
	},
};

function TimelineStepNode({
	item,
	last,
}: {
	item: TimelineItem;
	last: boolean;
}): JSX.Element {
	const callout = item.kind === "step" ? null : CALLOUT_STYLE[item.kind];
	return (
		<li className={cn("relative min-w-0 pl-6", !last && "pb-4")}>
			<span
				aria-hidden
				className={cn(
					"absolute top-[0.45rem] left-1 size-2 rounded-full",
					callout === null ? "bg-muted-foreground/45" : callout.dot,
				)}
			/>
			{!last && (
				<span
					aria-hidden
					className="absolute top-[1.2rem] bottom-0 left-[0.47rem] w-px bg-border"
				/>
			)}
			<div className="min-w-0 text-muted-foreground leading-relaxed">
				{callout !== null && (
					<span
						className={cn(
							"mr-1.5 inline-block rounded px-1.5 py-0.5 align-[1px] font-semibold text-[0.65rem] uppercase tracking-[0.06em]",
							callout.pill,
						)}
					>
						{callout.label}
					</span>
				)}
				{item.lead !== "" && (
					<Markdown
						inline
						text={item.lead}
						className="font-semibold text-foreground"
					/>
				)}
				{item.lead !== "" && item.body !== "" && " "}
				{item.body !== "" && <Markdown inline text={item.body} />}
			</div>
		</li>
	);
}

type Variant = "expected" | "actual";
const VARIANTS: readonly Variant[] = ["expected", "actual"];
const VARIANT_NAMES: Record<Variant, string> = {
	expected: "Expected",
	actual: "Actual",
};

function BookendNode({
	kind,
	text,
	last,
}: {
	kind: "before" | "after";
	text: string;
	last: boolean;
}): JSX.Element {
	const side = useMemo(() => sideOf(text), [text]);
	const holds = (each: Variant) =>
		side.variants[each].pictures.length + side.variants[each].words.length > 0;
	const both = holds("expected") && holds("actual");
	const [chosen, choose] = useState<Variant>("actual");
	const only = holds("actual") ? "actual" : "expected";
	const shown = both ? chosen : only;
	const pictures = [...side.pictures, ...side.variants[shown].pictures];
	const words = [...side.words, ...side.variants[shown].words];
	const isAfter = kind === "after";

	return (
		<li
			aria-label={kind}
			className={cn("relative min-w-0 pl-6", !last && "pb-4")}
		>
			<span
				aria-hidden
				className={cn(
					"absolute top-[0.45rem] left-1 size-2 rounded-full",
					isAfter
						? "bg-success ring-3 ring-success/15"
						: "border-2 border-muted-foreground/70 bg-card",
				)}
			/>
			{!last && (
				<span
					aria-hidden
					className="absolute top-[1.2rem] bottom-0 left-[0.47rem] w-px bg-border"
				/>
			)}
			<div className="mb-1 flex flex-wrap items-center justify-between gap-2">
				<span
					className={cn(
						"inline-block rounded px-1.5 py-0.5 font-semibold text-[0.65rem] uppercase tracking-[0.06em]",
						isAfter
							? "bg-success/10 text-success"
							: "bg-muted text-muted-foreground",
					)}
				>
					{isAfter ? "After" : "Before"}
					{!both && holds(only) && (
						<span className="font-normal"> · {VARIANT_NAMES[shown]}</span>
					)}
				</span>
				{both && (
					<ToggleGroup
						aria-label="Expected or Actual"
						variant="outline"
						size="sm"
						spacing={0}
						value={[chosen]}
						onValueChange={(value: string[]) => {
							const next = value[0];
							if (next === "expected" || next === "actual") {
								choose(next);
							}
						}}
					>
						{VARIANTS.map((each) => (
							<ToggleGroupItem
								key={each}
								value={each}
								className="data-pressed:bg-foreground data-pressed:text-background data-pressed:hover:bg-foreground data-pressed:hover:text-background pointer-coarse:h-9 pointer-coarse:px-3 pointer-coarse:text-sm"
							>
								{VARIANT_NAMES[each]}
							</ToggleGroupItem>
						))}
					</ToggleGroup>
				)}
			</div>
			<div className="flex min-w-0 flex-col gap-1.5">
				{words.length > 0 && (
					<Markdown
						text={words.join("\n\n")}
						grouped={false}
						className="text-foreground leading-relaxed [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
					/>
				)}
				{pictures.length > 0 && (
					<div className="min-w-0">
						<Markdown text={pictures.join("\n\n")} grouped={false} />
					</div>
				)}
			</div>
		</li>
	);
}

/** Combines Before/After from SPLATES.md and any inline report headings without repeating text or media. */
function combineSides(fromRecord: string, fromReport: string): string {
	const recordSide = fromRecord.trim();
	const reportSide = fromReport.trim();
	if (recordSide === "") {
		return reportSide;
	}
	if (reportSide === "" || recordSide.includes(reportSide)) {
		return recordSide;
	}
	if (reportSide.includes(recordSide)) {
		return reportSide;
	}
	const parsedRecord = sideOf(recordSide);
	const parsedReport = sideOf(reportSide);
	const recordPictures = [
		...parsedRecord.pictures,
		...parsedRecord.variants.expected.pictures,
		...parsedRecord.variants.actual.pictures,
	];
	const extraPictures = parsedReport.pictures.filter(
		(pic) =>
			!recordSide.includes(pic) &&
			!recordPictures.some((existing) => samePicture(existing, pic)),
	);
	const extraWords =
		parsedRecord.words.length === 0
			? parsedReport.words
			: parsedReport.words.filter((word) => !recordSide.includes(word));
	return [recordSide, ...extraWords, ...extraPictures]
		.filter(Boolean)
		.join("\n\n");
}

const MARKDOWN_IMAGE =
	/^!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+[^)]*)?\)$/;
const CAPTURED_PREFIX = /^([0-9a-f]{16})-(.+)$/i;

interface PictureIdentity {
	dest: string;
	hash: string | null;
	base: string;
}

function pictureIdentity(pic: string): PictureIdentity | null {
	const match = MARKDOWN_IMAGE.exec(pic.trim());
	if (match === null) {
		return null;
	}
	const rawDest = (match[2] ?? match[3] ?? "").trim();
	if (rawDest === "") {
		return null;
	}
	const path = destinationPath(rawDest);
	const file = path.slice(
		Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
	);
	if (file === "") {
		return null;
	}
	const captured = CAPTURED_PREFIX.exec(file);
	const hash = captured === null ? null : (captured[1] ?? "").toLowerCase();
	const rawBase = captured === null ? file : (captured[2] ?? file);
	const base = rawBase.replace(/[^\w.-]+/g, "-") || "media";
	return { dest: rawDest, hash, base };
}

function destinationPath(dest: string): string {
	const queryStart = dest.indexOf("?");
	if (queryStart !== -1) {
		const params = new URLSearchParams(
			dest.slice(queryStart + 1).split("#")[0],
		);
		const paramPath = params.get("path");
		if (paramPath !== null && paramPath !== "") {
			return paramPath;
		}
		return dest.slice(0, queryStart);
	}
	const hashStart = dest.indexOf("#");
	return hashStart === -1 ? dest : dest.slice(0, hashStart);
}

/**
 * Whether two Markdown pictures refer to the same media file even when
 * `SPLATES.md` archived one copy under `finished/` and the conversation reply
 * captured another under `conversations/<id>/attached/`.
 */
function samePicture(first: string, second: string): boolean {
	if (first === second) {
		return true;
	}
	const left = pictureIdentity(first);
	const right = pictureIdentity(second);
	if (left === null || right === null) {
		return false;
	}
	if (left.dest === right.dest) {
		return true;
	}
	if (left.hash !== null && right.hash !== null) {
		return left.hash === right.hash;
	}
	return left.base === right.base;
}

function buildSummary(
	reason: string | null,
	summary: string,
	legacyOutcome: string,
): [string, string, boolean] {
	const cleanReason = reason === null ? "" : reason.trim();
	const cleanSummary = summary.trim();
	if (cleanReason !== "" && cleanSummary !== "") {
		return [cleanReason, cleanSummary, true];
	}
	if (cleanReason !== "") {
		return [cleanReason, "", true];
	}
	if (cleanSummary !== "") {
		const [first = "", ...rest] = paragraphs(cleanSummary);
		return [first, rest.join("\n\n"), false];
	}
	if (legacyOutcome.trim() !== "") {
		const [first = ""] = paragraphs(legacyOutcome);
		return [first, "", false];
	}
	return ["", "", false];
}
