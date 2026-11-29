import type { ComponentProps, JSX, ReactNode } from "react";
import { cn } from "#web/lib/utils.ts";

/** Subtle semantic color accents for leading rounded-square icon badges. */
export type IconBadgeTone =
	| "neutral"
	| "blue"
	| "teal"
	| "green"
	| "violet"
	| "indigo"
	| "amber"
	| "rose";

/**
 * Shared calm gallery card primitive: tinted rounded-square leading icon badge,
 * title plus single-line clamped description, strictly one compact trailing
 * CTA (or sparkline/chevron), uniform unmistakable hover fill, and optional
 * desktop-only hover corner/trailing affordances.
 */
export function GalleryCard({
	icon,
	tone = "neutral",
	title,
	description,
	trailing,
	hoverCue,
	cornerCue,
	href,
	onClick,
	className,
	"aria-label": ariaLabel,
	"aria-expanded": ariaExpanded,
}: {
	/** Leading icon rendered inside a tinted `IconBadge`. */
	icon?: ReactNode;
	/** Color accent for the leading `IconBadge`. */
	tone?: IconBadgeTone;
	/** Primary card title, truncated to one line. */
	title: ReactNode;
	/** Secondary summary line, strictly clamped to one line. */
	description?: ReactNode;
	/** Strictly one compact trailing secondary CTA, sparkline, or chevron. */
	trailing?: ReactNode;
	/** Subtle desktop-only hover trailing control (for example `Options` or `···`). */
	hoverCue?: ReactNode;
	/** Subtle desktop-only hover top-right corner cue (for example `Inspect ↗`). */
	cornerCue?: ReactNode;
	/** Makes the whole card a link when provided. */
	href?: string;
	/** Makes the whole card clickable when provided (without `href`). */
	onClick?: () => void;
	className?: string;
	/** Names the link or button for a screen reader, in place of its text. */
	"aria-label"?: string;
	/** For a card that opens something below it, whether that shows. */
	"aria-expanded"?: boolean;
}): JSX.Element {
	const hasDescription =
		description !== undefined &&
		description !== null &&
		description !== false &&
		description !== "";
	const hasHoverCue =
		hoverCue !== undefined && hoverCue !== null && hoverCue !== false;
	const hasCornerCue =
		cornerCue !== undefined && cornerCue !== null && cornerCue !== false;
	const hasTrailing =
		trailing !== undefined && trailing !== null && trailing !== false;
	const interactive = href !== undefined || onClick !== undefined;

	const surfaceClass = cn(
		"group/gallery-card interactive-surface relative flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-3 text-left text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
		interactive && "cursor-pointer",
		className,
	);

	const body = (
		<>
			{icon !== undefined && icon !== null && (
				<IconBadge tone={tone}>{icon}</IconBadge>
			)}
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<div
					data-slot="gallery-card-title"
					className="min-w-0 truncate font-medium text-[14px] text-foreground leading-[1.3]"
				>
					{title}
				</div>
				{hasDescription && (
					<p
						data-slot="gallery-card-description"
						className="m-0 min-w-0 truncate text-[12.5px] text-muted-foreground leading-[1.35]"
					>
						{description}
					</p>
				)}
			</div>
			{hasHoverCue && (
				<div
					data-slot="gallery-card-hover-cue"
					className="hidden shrink-0 items-center sm:inline-flex sm:opacity-0 sm:group-focus-within/gallery-card:opacity-100 sm:group-hover/gallery-card:opacity-100"
				>
					{hoverCue}
				</div>
			)}
			{hasTrailing && (
				<div
					data-slot="gallery-card-trailing"
					className="flex shrink-0 items-center"
				>
					{trailing}
				</div>
			)}
			{hasCornerCue && (
				<span
					data-slot="gallery-card-corner-cue"
					className="pointer-events-none absolute top-2 right-2.5 hidden items-center gap-0.5 font-medium text-[11px] text-muted-foreground sm:inline-flex sm:opacity-0 sm:group-focus-within/gallery-card:opacity-100 sm:group-hover/gallery-card:opacity-100"
				>
					{cornerCue}
				</span>
			)}
		</>
	);

	if (href !== undefined) {
		return (
			<a
				href={href}
				onClick={onClick}
				aria-label={ariaLabel}
				data-slot="gallery-card"
				className={surfaceClass}
			>
				{body}
			</a>
		);
	}

	if (onClick !== undefined) {
		return (
			<button
				type="button"
				onClick={onClick}
				aria-label={ariaLabel}
				aria-expanded={ariaExpanded}
				data-slot="gallery-card"
				className={cn(surfaceClass, "w-full")}
			>
				{body}
			</button>
		);
	}

	return (
		<div data-slot="gallery-card" className={surfaceClass}>
			{body}
		</div>
	);
}

/**
 * Responsive 2-column gallery grid on desktop (`sm:grid-cols-2`) and 1-column
 * stack on phone. Pass `as="ul"` when wrapping `<li>` items.
 */
export function GalleryGrid({
	as = "div",
	className,
	children,
}: {
	as?: "div" | "ul";
	className?: string;
	children: ReactNode;
}): JSX.Element {
	const Tag = as;
	return (
		<Tag
			data-slot="gallery-grid"
			className={cn("grid grid-cols-1 gap-2.5 sm:grid-cols-2", className)}
		>
			{children}
		</Tag>
	);
}

/**
 * Compact secondary action button for `GalleryCard`'s `trailing` slot (for
 * example `Start` or `Open`).
 */
export function GalleryCardAction({
	className,
	type = "button",
	...props
}: ComponentProps<"button">): JSX.Element {
	return (
		<button
			type={type}
			data-slot="gallery-card-action"
			className={cn(
				"inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-md border border-border bg-secondary/70 px-2.5 font-medium text-[12px] text-foreground outline-none transition-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
				className,
			)}
			{...props}
		/>
	);
}

/**
 * Tinted rounded-square icon badge used as the leading visual anchor on
 * `GalleryCard` items.
 */
export function IconBadge({
	tone = "neutral",
	className,
	children,
}: {
	tone?: IconBadgeTone;
	className?: string;
	children: ReactNode;
}): JSX.Element {
	return (
		<span
			aria-hidden="true"
			data-slot="icon-badge"
			data-tone={tone}
			className={cn(
				"flex size-9 shrink-0 items-center justify-center rounded-[9px] [&_svg]:size-[17px]",
				ICON_BADGE_TONES[tone],
				className,
			)}
		>
			{children}
		</span>
	);
}

const ICON_BADGE_TONES: Record<IconBadgeTone, string> = {
	neutral: "bg-muted text-muted-foreground",
	blue: "bg-blue-500/12 text-blue-600 dark:bg-blue-400/15 dark:text-blue-400",
	teal: "bg-teal-500/12 text-teal-600 dark:bg-teal-400/15 dark:text-teal-400",
	green:
		"bg-emerald-500/12 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400",
	violet:
		"bg-violet-500/12 text-violet-600 dark:bg-violet-400/15 dark:text-violet-400",
	indigo:
		"bg-indigo-500/12 text-indigo-600 dark:bg-indigo-400/15 dark:text-indigo-400",
	amber:
		"bg-amber-500/14 text-amber-600 dark:bg-amber-400/15 dark:text-amber-400",
	rose: "bg-rose-500/12 text-rose-600 dark:bg-rose-400/15 dark:text-rose-400",
};
