import type { JSX, ReactNode, RefObject } from "react";
import { cn } from "#web/lib/utils.ts";

/**
 * The slim calm top strip of a full-viewport workspace (the Board and the
 * Queue) on a desktop: its title or breadcrumb, a quiet muted count, any
 * detail and status, and its controls on the right, in one line as tall as
 * the top bar. No boxed icon, no description, no pill.
 */
export function DesktopWorkspaceStrip({
	title,
	badge,
	detail,
	status,
	tabs,
	controls,
	sidebarHidden = false,
	roomRef,
	titledRef,
	detailedRef,
	statedRef,
}: {
	title: ReactNode;
	badge: ReactNode;
	detail?: ReactNode;
	status?: ReactNode;
	tabs?: ReactNode;
	controls: ReactNode;
	sidebarHidden?: boolean;
	roomRef: RefObject<HTMLDivElement | null>;
	titledRef: RefObject<HTMLDivElement | null>;
	detailedRef: RefObject<HTMLDivElement | null>;
	statedRef: RefObject<HTMLDivElement | null>;
}): JSX.Element {
	return (
		<div
			data-slot="workspace-strip"
			className={cn(
				"flex h-(--top-bar-height) w-full min-w-0 items-center justify-between gap-3 border-b px-4",
				sidebarHidden && "pl-(--top-bar-start)",
			)}
		>
			<div
				ref={roomRef}
				className="flex h-full min-w-0 flex-1 items-center gap-3"
			>
				<div ref={titledRef} className="flex min-w-0 items-center gap-1.5">
					<StripTitle title={title} />
				</div>
				<StripCount badge={badge} />
				{Boolean(detail) && (
					<div
						ref={detailedRef}
						className="flex min-w-0 max-w-60 shrink-0 items-center text-muted-foreground"
					>
						{detail}
					</div>
				)}
				<div
					ref={statedRef}
					className="flex shrink-0 items-center gap-2 empty:hidden"
				>
					{status}
				</div>
				{tabs}
			</div>
			<div className="flex shrink-0 items-center gap-1">{controls}</div>
		</div>
	);
}

/**
 * The same slim strip on a phone, under the sticky project bar: the title or
 * breadcrumb and its quiet count, in one line.
 */
export function PhoneWorkspaceStrip({
	title,
	badge,
	tabs,
}: {
	title: ReactNode;
	badge: ReactNode;
	tabs?: ReactNode;
}): JSX.Element {
	return (
		<div
			data-slot="workspace-strip"
			className="flex min-h-11 w-full min-w-0 items-center gap-2.5 overflow-x-hidden border-b bg-background px-4 py-1"
		>
			<div className="flex min-w-0 flex-1 items-center gap-1.5">
				<StripTitle title={title} />
			</div>
			<StripCount badge={badge} />
			{tabs}
		</div>
	);
}

function StripTitle({ title }: { title: ReactNode }): ReactNode {
	return typeof title === "string" ? (
		<h2
			title={title}
			className="min-w-0 truncate font-semibold text-[15px] text-foreground leading-[1.2] tracking-[-0.01em]"
		>
			{title}
		</h2>
	) : (
		title
	);
}

/** The workspace's count, as quiet muted text rather than a pill. */
function StripCount({ badge }: { badge: ReactNode }): ReactNode {
	if (badge === null || badge === undefined || badge === false) {
		return null;
	}
	return (
		<span
			data-slot="workspace-strip-count"
			className="shrink-0 whitespace-nowrap text-[12.5px] text-muted-foreground tabular-nums"
		>
			{badge}
		</span>
	);
}
