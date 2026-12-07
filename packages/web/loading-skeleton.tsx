import type { Duration } from "core/time";
import type { JSX, ReactNode } from "react";
import { Card } from "#web/components/ui/card.tsx";
import { Skeleton } from "#web/components/ui/skeleton.tsx";
import { cn } from "#web/lib/utils.ts";
import { StillWaiting } from "./countdown";
import { GalleryGrid } from "./gallery-card";

/** Controls whether a skeleton shows `StillWaiting` when a load drags on. */
export type SkeletonWaiting =
	| boolean
	| {
			within?: Duration;
			doing?: string;
	  };

/**
 * Calm static card-grid skeleton for gallery pages (Ships, Signals, Rigs,
 * Creds, Setup). Pass `checkbox` to reserve a leading checkbox slot.
 */
export function CardGridSkeleton({
	label = "Loading",
	count = 4,
	checkbox = false,
	header = true,
	waiting = true,
	className,
}: {
	label?: string;
	count?: number;
	checkbox?: boolean;
	header?: boolean;
	waiting?: SkeletonWaiting;
	className?: string;
}): JSX.Element {
	return (
		<section
			aria-label={label}
			aria-busy="true"
			data-slot="loading-skeleton"
			data-shape="card-grid"
			className={cn("flex min-w-0 flex-col gap-3", className)}
		>
			<SectionBar header={header} waiting={waiting} />
			<GalleryGrid>
				{Array.from({ length: count }, (_, index) => (
					<Card
						// biome-ignore lint/suspicious/noArrayIndexKey: fixed static placeholder cards
						key={index}
						className="flex h-[64px] flex-row items-center gap-3 px-3.5 shadow-none"
					>
						{checkbox && <Skeleton className="size-4 shrink-0 rounded" />}
						<Skeleton className="size-9 shrink-0 rounded-[9px]" />
						<span className="flex min-w-0 flex-1 flex-col gap-1.5">
							<Skeleton className="h-3 w-2/5" />
							<Skeleton className="h-2.5 w-3/5 bg-muted/70" />
						</span>
					</Card>
				))}
			</GalleryGrid>
		</section>
	);
}

/**
 * Calm static stacked metric and chart card skeleton for analytical pages
 * (Stats, Billing, Autopick).
 */
export function StackedBlocksSkeleton({
	label = "Loading",
	blocks = 2,
	header = false,
	waiting = true,
	className,
}: {
	label?: string;
	blocks?: number;
	header?: boolean;
	waiting?: SkeletonWaiting;
	className?: string;
}): JSX.Element {
	return (
		<section
			aria-label={label}
			aria-busy="true"
			data-slot="loading-skeleton"
			data-shape="stacked-blocks"
			className={cn("flex min-w-0 flex-col gap-3", className)}
		>
			<SectionBar header={header} waiting={waiting} />
			<div className="flex min-w-0 flex-col gap-3">
				{Array.from({ length: blocks }, (_, index) =>
					index === 0 ? (
						<Card
							// biome-ignore lint/suspicious/noArrayIndexKey: fixed static placeholder cards
							key={index}
							className="flex flex-col gap-3 p-4 shadow-none"
						>
							<div className="flex items-center justify-between gap-3">
								<Skeleton className="h-3 w-28" />
								<Skeleton className="h-3 w-14" />
							</div>
							<Skeleton className="h-28 w-full rounded-lg bg-muted/70" />
						</Card>
					) : (
						<Card
							// biome-ignore lint/suspicious/noArrayIndexKey: fixed static placeholder cards
							key={index}
							className="flex flex-col gap-2.5 p-4 shadow-none"
						>
							<Skeleton className="h-3 w-2/5" />
							<Skeleton className="h-2.5 w-3/4 bg-muted/70" />
							<Skeleton className="h-2.5 w-3/5 bg-muted/70" />
						</Card>
					),
				)}
			</div>
		</section>
	);
}

/**
 * Calm static feed and detail card skeleton for Changelog, Rec, detail and
 * run screens, and initial project opening.
 */
export function DetailFeedSkeleton({
	label = "Loading",
	blocks = 2,
	header = false,
	heading,
	waiting = true,
	className,
}: {
	label?: string;
	blocks?: number;
	header?: boolean;
	heading?: ReactNode;
	waiting?: SkeletonWaiting;
	className?: string;
}): JSX.Element {
	return (
		<section
			aria-label={label}
			aria-busy="true"
			data-slot="loading-skeleton"
			data-shape="detail-feed"
			className={cn("flex min-w-0 flex-col gap-3", className)}
		>
			<SectionBar header={header} heading={heading} waiting={waiting} />
			<div className="flex min-w-0 flex-col gap-3">
				{Array.from({ length: blocks }, (_, index) =>
					index === 0 ? (
						<Card
							// biome-ignore lint/suspicious/noArrayIndexKey: fixed static placeholder cards
							key={index}
							className="flex flex-col gap-3 p-4 shadow-none"
						>
							<div className="flex flex-col gap-2">
								<Skeleton className="h-3 w-2/5" />
								<Skeleton className="h-2.5 w-3/4 bg-muted/70" />
							</div>
							<Skeleton className="h-16 w-full rounded-lg bg-muted/70" />
						</Card>
					) : (
						<Card
							// biome-ignore lint/suspicious/noArrayIndexKey: fixed static placeholder cards
							key={index}
							className="flex flex-col gap-2.5 p-4 shadow-none"
						>
							<Skeleton className="h-3 w-2/5" />
							<Skeleton className="h-2.5 w-3/4 bg-muted/70" />
							<Skeleton className="h-2.5 w-3/5 bg-muted/70" />
						</Card>
					),
				)}
			</div>
		</section>
	);
}

const ROW_WIDTHS = [
	["w-2/5", "w-3/4"],
	["w-1/2", "w-3/5"],
	["w-2/5", "w-3/4"],
	["w-1/2", "w-3/5"],
	["w-2/5", "w-3/4"],
] as const;

/**
 * Calm static list-row skeleton for the phone inbox and compact list views.
 */
export function ListRowsSkeleton({
	label = "Loading",
	role = "status",
	rows = 5,
	waiting = true,
	className,
}: {
	label?: string;
	role?: "status" | "region";
	rows?: number;
	waiting?: SkeletonWaiting;
	className?: string;
}): JSX.Element {
	const content = (
		<>
			{waiting !== false && (
				<div className="flex items-center justify-end px-4 pt-3 empty:hidden">
					<Waiting waiting={waiting} />
				</div>
			)}
			<div className="divide-y divide-border/60">
				{Array.from({ length: rows }, (_, index) => {
					const [titleWidth, previewWidth] =
						ROW_WIDTHS[index % ROW_WIDTHS.length] ?? ROW_WIDTHS[0];
					return (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: fixed static placeholder rows
							key={index}
							className="flex min-h-16 items-center gap-3 px-4 py-2.5"
						>
							<Skeleton className="size-10 shrink-0 rounded-full" />
							<span className="flex min-w-0 flex-1 flex-col gap-2">
								<Skeleton className={cn("h-3", titleWidth)} />
								<Skeleton className={cn("h-2.5 bg-muted/70", previewWidth)} />
							</span>
						</div>
					);
				})}
			</div>
		</>
	);
	const surface = cn("flex min-w-0 flex-col", className);
	if (role === "region") {
		return (
			<section
				aria-label={label}
				aria-busy="true"
				data-slot="loading-skeleton"
				data-shape="list-rows"
				className={surface}
			>
				{content}
			</section>
		);
	}
	return (
		<div
			role="status"
			aria-label={label}
			aria-busy="true"
			data-slot="loading-skeleton"
			data-shape="list-rows"
			className={surface}
		>
			{content}
		</div>
	);
}

function SectionBar({
	header,
	heading,
	waiting,
}: {
	header: boolean;
	heading?: ReactNode;
	waiting: SkeletonWaiting;
}): JSX.Element | null {
	if (!header && heading === undefined && waiting === false) {
		return null;
	}
	return (
		<div
			className={cn(
				"flex items-center justify-between gap-3",
				header || heading !== undefined ? "min-h-[18px]" : "empty:hidden",
			)}
		>
			{heading !== undefined ? (
				heading
			) : header ? (
				<Skeleton className="h-[18px] w-24" />
			) : null}
			<Waiting waiting={waiting} className="ml-auto" />
		</div>
	);
}

function Waiting({
	waiting,
	className,
}: {
	waiting: SkeletonWaiting;
	className?: string;
}): JSX.Element | null {
	if (waiting === false) {
		return null;
	}
	if (waiting === true) {
		return <StillWaiting className={className} />;
	}
	return (
		<StillWaiting
			within={waiting.within}
			doing={waiting.doing}
			className={className}
		/>
	);
}
