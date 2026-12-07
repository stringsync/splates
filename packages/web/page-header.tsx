import type { ComponentProps, JSX, ReactNode } from "react";
import { cn } from "#web/lib/utils.ts";

/**
 * Calm centered page header rendered inside the standard page column
 * (`max-w-[840px]` on desktop, full width on phone). Holds a 22px semibold
 * title, a 1-line muted subtitle, optional quiet utility icon button(s),
 * at most one crisp high-contrast pill primary CTA, and an optional inline
 * row below (such as `FilterPills`).
 */
export function PageHeader({
	leading,
	title,
	description,
	utility,
	primaryAction,
	children,
	className,
}: {
	/** Optional quiet mark, such as a logo tile, left of the title and subtitle. */
	leading?: ReactNode;
	/** Page title rendered as an `h1` when given as a string. */
	title: ReactNode;
	/** 1-line muted subtitle beneath the title. */
	description?: ReactNode;
	/** Optional quiet icon button(s) such as search or refresh. */
	utility?: ReactNode;
	/** At most one high-contrast pill primary CTA. */
	primaryAction?: ReactNode;
	/** Optional inline row directly below the header (for example `FilterPills`). */
	children?: ReactNode;
	className?: string;
}): JSX.Element {
	const hasDescription =
		description !== undefined &&
		description !== null &&
		description !== false &&
		description !== "";
	const hasTrailing =
		(utility !== undefined && utility !== null && utility !== false) ||
		(primaryAction !== undefined &&
			primaryAction !== null &&
			primaryAction !== false);

	return (
		<div
			data-slot="page-header"
			className={cn("flex min-w-0 flex-col gap-3.5", className)}
		>
			<div className="flex min-w-0 items-start justify-between gap-4">
				{leading}
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					{typeof title === "string" ? (
						<h1
							title={title}
							className="min-w-0 truncate font-semibold text-[22px] text-foreground leading-[1.2] tracking-[-0.02em]"
						>
							{title}
						</h1>
					) : (
						title
					)}
					{hasDescription && (
						<p
							data-slot="page-header-description"
							className="m-0 truncate text-[13.5px] text-muted-foreground leading-[1.45]"
						>
							{description}
						</p>
					)}
				</div>
				{hasTrailing && (
					<div
						data-slot="page-header-actions"
						className="flex shrink-0 items-center gap-2 pt-0.5"
					>
						{utility}
						{primaryAction}
					</div>
				)}
			</div>
			{children}
		</div>
	);
}

/**
 * Quiet icon utility button for `PageHeader`'s `utility` slot (for example
 * search or refresh), matching the calm gallery visual rhythm.
 */
export function PageHeaderIconButton({
	label,
	className,
	type = "button",
	...props
}: Omit<ComponentProps<"button">, "aria-label"> & {
	label: string;
}): JSX.Element {
	return (
		<button
			type={type}
			aria-label={label}
			title={label}
			data-slot="page-header-icon-button"
			className={cn(
				"inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none transition-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4",
				className,
			)}
			{...props}
		/>
	);
}

/**
 * Crisp high-contrast pill primary CTA for `PageHeader`'s `primaryAction` slot.
 * Standard pages carry at most one primary CTA.
 */
export function PageHeaderCta({
	className,
	type = "button",
	...props
}: ComponentProps<"button">): JSX.Element {
	return (
		<button
			type={type}
			data-slot="page-header-cta"
			className={cn(
				"inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-primary px-3.5 font-medium text-[13px] text-primary-foreground outline-none transition-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5",
				className,
			)}
			{...props}
		/>
	);
}
