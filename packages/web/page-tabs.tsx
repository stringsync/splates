import type { JSX, ReactNode } from "react";
import { cn } from "#web/lib/utils.ts";

/**
 * Tier-1 underline tab bar rendered inside the slim top utility strip for
 * primary sub-views (for example `All signals` and `Subscriptions`). Switches
 * instantaneously with no transition or animation.
 */
export function TopBarTabs({
	label,
	className,
	children,
}: {
	/** Accessible label for the tab navigation landmark. */
	label: string;
	className?: string;
	children: ReactNode;
}): JSX.Element {
	return (
		<nav
			aria-label={label}
			data-slot="top-bar-tabs"
			className={cn(
				"flex h-full min-w-0 items-stretch gap-5 overflow-x-auto",
				className,
			)}
		>
			{children}
		</nav>
	);
}

/**
 * A single tier-1 underline tab inside `TopBarTabs`. Pass `href` for link-based
 * route tabs or `onClick` for state-driven tabs. Switches instantaneously with
 * zero animation.
 */
export function TopBarTab({
	active,
	count,
	href,
	onClick,
	className,
	children,
}: {
	active: boolean;
	/** Optional muted tabular count rendered beside the label. */
	count?: ReactNode;
	href?: string;
	onClick?: () => void;
	className?: string;
	children: ReactNode;
}): JSX.Element {
	const hasCount =
		count !== undefined && count !== null && count !== false && count !== "";
	const classes = cn(
		"relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap py-2.5 font-medium text-[13px] outline-none transition-none focus-visible:ring-2 focus-visible:ring-ring",
		active
			? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-foreground"
			: "text-muted-foreground hover:text-foreground",
		className,
	);
	const content = (
		<>
			<span>{children}</span>
			{hasCount && (
				<span
					data-slot="top-bar-tab-count"
					className="font-normal text-[12px] text-muted-foreground tabular-nums"
				>
					{count}
				</span>
			)}
		</>
	);

	if (href !== undefined) {
		return (
			<a
				href={href}
				aria-current={active ? "page" : undefined}
				data-slot="top-bar-tab"
				data-active={active || undefined}
				onClick={onClick}
				className={classes}
			>
				{content}
			</a>
		);
	}

	return (
		<button
			type="button"
			aria-pressed={active}
			data-slot="top-bar-tab"
			data-active={active || undefined}
			onClick={onClick}
			className={classes}
		>
			{content}
		</button>
	);
}

/**
 * Tier-2 inline pill tabs rendered directly beneath `PageHeader` for
 * category and filter views (for example project or status filters). Switches
 * instantaneously with zero animation.
 */
export function FilterPills({
	label,
	className,
	children,
}: {
	/** Accessible label for the filter group. */
	label: string;
	className?: string;
	children: ReactNode;
}): JSX.Element {
	return (
		<div
			role="tablist"
			aria-label={label}
			data-slot="filter-pills"
			className={cn("flex min-w-0 flex-wrap items-center gap-1.5", className)}
		>
			{children}
		</div>
	);
}

/**
 * A single tier-2 instant filter pill inside `FilterPills`.
 */
export function FilterPill({
	active,
	count,
	onClick,
	className,
	children,
}: {
	active: boolean;
	/** Optional muted tabular count rendered beside the label. */
	count?: ReactNode;
	onClick: () => void;
	className?: string;
	children: ReactNode;
}): JSX.Element {
	const hasCount =
		count !== undefined && count !== null && count !== false && count !== "";
	return (
		<button
			type="button"
			role="tab"
			aria-selected={active}
			data-slot="filter-pill"
			data-active={active || undefined}
			onClick={onClick}
			className={cn(
				"inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 font-medium text-[12.5px] outline-none transition-none focus-visible:ring-2 focus-visible:ring-ring",
				active
					? "bg-foreground/[0.09] text-foreground dark:bg-white/[0.12]"
					: "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
				className,
			)}
		>
			<span>{children}</span>
			{hasCount && (
				<span
					data-slot="filter-pill-count"
					className="font-normal text-[11.5px] text-muted-foreground tabular-nums"
				>
					{count}
				</span>
			)}
		</button>
	);
}
