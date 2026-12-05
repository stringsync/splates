import {
	ChevronDownIcon,
	ChevronRightIcon,
	type LucideIcon,
	XIcon,
} from "lucide-react";
import type { JSX, ReactNode, Ref } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { cn } from "#web/lib/utils.ts";
import { TONES, type Tone } from "./card-shell";

/** Visual and interaction mode for `ThreadBar`'s trailing CTA. */
export type ThreadBarCtaKind = "navigation" | "action" | "toggle";

/** Props for `ThreadBar`, the unified single-line bar in conversation threads. */
export interface ThreadBarProps {
	/** Leading icon, tinted by `iconTone`. */
	Icon: LucideIcon;
	/** Semantic tone coloring the leading icon. Defaults to `"neutral"`. */
	iconTone?: Tone;
	/** Single-line text truncated with an ellipsis when narrow. */
	label: ReactNode;
	/** Trailing CTA label; omitted for read-only bars. */
	cta?: string;
	/**
	 * `"navigation"` (default) makes the whole bar clickable with quiet ghost
	 * text and a chevron; `"action"` keeps the bar static and renders a compact
	 * secondary button without a chevron; `"toggle"` makes the bar expand or
	 * collapse an inline tray attached beneath it.
	 */
	ctaKind?: ThreadBarCtaKind;
	/** Whether an expandable tray (`ctaKind="toggle"`) is currently open. */
	expanded?: boolean;
	/** Optional compact secondary button beside a toggle bar's chevron. */
	trailingAction?: {
		label: string;
		onPress: () => void;
		disabled?: boolean;
		"aria-label"?: string;
	};
	/** Optional quiet trailing dismiss button beside a clickable bar. */
	dismiss?: {
		onPress: () => void;
		"aria-label"?: string;
	};
	/** Inline tray content rendered seamlessly inside the bar frame when `expanded`. */
	children?: ReactNode;
	/** Click handler when rendered as an interactive bar or action button. */
	onPress?: () => void;
	/** Destination URL when rendered as a link. */
	href?: string;
	/** Accessible label override for the bar or action button. */
	"aria-label"?: string;
	/** Tooltip shown on hover. */
	title?: string;
	disabled?: boolean;
	className?: string;
	ref?: Ref<HTMLButtonElement | HTMLAnchorElement | HTMLDivElement>;
}

/**
 * A single-line bar in a conversation thread: one uniform card surface with
 * strictly three slots (leading icon, single truncated line, and an optional
 * trailing CTA). Navigation bars render as a clickable link or button with
 * quiet ghost text and a chevron; action bars keep the bar static and render a
 * compact secondary button with no chevron; toggle bars expand an attached
 * inline tray beneath the header line.
 */
export function ThreadBar({
	Icon,
	iconTone = "neutral",
	label,
	cta,
	ctaKind = "navigation",
	expanded = false,
	trailingAction,
	dismiss,
	children,
	onPress,
	href,
	"aria-label": ariaLabel,
	title,
	disabled = false,
	className,
	ref,
}: ThreadBarProps): JSX.Element {
	const action = ctaKind === "action";
	const toggle = ctaKind === "toggle";
	const trayOpen = toggle && expanded && children !== undefined;
	const interactive = !action && (href !== undefined || onPress !== undefined);
	const rowClasses = cn(
		"@container group/bar flex min-h-11 w-full min-w-0 items-center gap-2.5 overflow-hidden px-4 text-left text-card-foreground text-sm",
		action ? "py-2" : "py-2.5",
		interactive &&
			"cursor-pointer outline-none transition-colors hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/40 active:bg-muted/60 disabled:pointer-events-none disabled:opacity-50",
	);
	const frameClasses = cn(
		"rounded-xl border bg-card text-card-foreground shadow-xs",
		className,
	);
	const classes = cn(rowClasses, frameClasses);
	const trailing =
		cta === undefined ? null : action ? (
			<Button
				type="button"
				variant="secondary"
				size="sm"
				aria-label={ariaLabel}
				disabled={disabled}
				onClick={onPress}
			>
				{cta}
			</Button>
		) : toggle ? (
			<span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[0.8rem] text-muted-foreground transition-colors group-hover/bar:text-foreground">
				{cta}
				<ChevronDownIcon
					aria-hidden
					className={cn(
						"size-4 transition-transform duration-150",
						expanded && "rotate-180",
					)}
				/>
			</span>
		) : (
			<span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[0.8rem] text-muted-foreground transition-colors group-hover/bar:text-foreground">
				{cta}
				<ChevronRightIcon aria-hidden className="size-4" />
			</span>
		);
	const body = (
		<>
			<Icon
				aria-hidden
				className={cn("size-4 shrink-0", TONES[iconTone].icon)}
			/>
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{trailing}
		</>
	);
	if (toggle && trailingAction !== undefined) {
		return (
			<div
				data-thread-bar
				data-expanded={trayOpen ? "true" : undefined}
				title={title}
				className={cn("overflow-hidden", frameClasses)}
			>
				<div
					className={cn(
						"flex min-h-11 w-full min-w-0 items-center gap-2 pr-3",
						trayOpen && "border-b",
					)}
				>
					<button
						ref={ref as Ref<HTMLButtonElement>}
						type="button"
						aria-label={ariaLabel}
						aria-expanded={expanded}
						disabled={disabled}
						onClick={onPress}
						className={cn(rowClasses, "flex-1 py-2 pr-0 pl-4")}
					>
						{body}
					</button>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						className="shrink-0"
						aria-label={trailingAction["aria-label"]}
						disabled={trailingAction.disabled}
						onClick={trailingAction.onPress}
					>
						{trailingAction.label}
					</Button>
				</div>
				{trayOpen && children}
			</div>
		);
	}
	if (trayOpen) {
		return (
			<div
				data-thread-bar
				data-expanded="true"
				className={cn("overflow-hidden", frameClasses)}
			>
				<button
					ref={ref as Ref<HTMLButtonElement>}
					type="button"
					aria-label={ariaLabel}
					aria-expanded={true}
					title={title}
					disabled={disabled}
					onClick={onPress}
					className={cn(rowClasses, "border-b")}
				>
					{body}
				</button>
				{children}
			</div>
		);
	}
	if (!action && href !== undefined) {
		return (
			<a
				ref={ref as Ref<HTMLAnchorElement>}
				href={href}
				aria-label={ariaLabel}
				title={title}
				data-thread-bar
				onClick={onPress}
				className={classes}
			>
				{body}
			</a>
		);
	}
	if (!action && onPress !== undefined && dismiss !== undefined) {
		return (
			<div
				data-thread-bar
				title={title}
				className={cn(
					"flex min-h-11 w-full min-w-0 items-center overflow-hidden",
					frameClasses,
				)}
			>
				<button
					ref={ref as Ref<HTMLButtonElement>}
					type="button"
					aria-label={ariaLabel}
					disabled={disabled}
					onClick={onPress}
					className={cn(rowClasses, "min-w-0 flex-1 pr-2.5")}
				>
					{body}
				</button>
				<span aria-hidden className="h-4.5 w-px shrink-0 bg-border" />
				<button
					type="button"
					aria-label={dismiss["aria-label"] ?? "Dismiss"}
					onClick={dismiss.onPress}
					className="flex h-11 w-9 shrink-0 cursor-pointer items-center justify-center text-muted-foreground/70 outline-none transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40 active:bg-muted/60"
				>
					<XIcon aria-hidden className="size-3.5" />
				</button>
			</div>
		);
	}
	if (!action && onPress !== undefined) {
		return (
			<button
				ref={ref as Ref<HTMLButtonElement>}
				type="button"
				aria-label={ariaLabel}
				aria-expanded={toggle ? expanded : undefined}
				title={title}
				data-thread-bar
				disabled={disabled}
				onClick={onPress}
				className={classes}
			>
				{body}
			</button>
		);
	}
	return (
		<div
			ref={ref as Ref<HTMLDivElement>}
			title={title}
			data-thread-bar
			className={classes}
		>
			{body}
		</div>
	);
}
