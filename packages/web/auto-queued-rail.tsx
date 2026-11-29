import type { ChainNode, ChainStatus } from "@splates/server/queue/browser";
import {
	ArrowUpRightIcon,
	BotIcon,
	ChevronRightIcon,
	CornerDownRightIcon,
} from "lucide-react";
import type { JSX, ReactNode } from "react";
import { Card } from "#web/components/ui/card.tsx";
import { cn } from "#web/lib/utils.ts";
import { ago } from "./signal-of";

/** Status dot classes shared across chain dialogs, sibling pills, and branch-out cards. */
export const CHAIN_DOT: Record<ChainStatus, string> = {
	running: "bg-info",
	merged: "bg-success",
	queued: "border-[1.5px] border-muted-foreground",
	held: "bg-warning",
	removed: "bg-muted-foreground/50",
};

/** Short status word shown beside a task in chain views. */
export const CHAIN_SAID: Record<ChainStatus, string> = {
	running: "running",
	merged: "merged",
	queued: "queued",
	held: "reserve",
	removed: "removed",
};

/** Compact pill button used for `Open ↗` and `Chain (N) ›` controls on fork rails. */
const PILL_BUTTON =
	"inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 font-medium text-[11.5px] text-muted-foreground outline-none transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

/**
 * The branch-in header atop an auto-queued conversation (both while queued and
 * once running): a branch-marked line naming the parent above a full-width
 * handoff card showing who auto-queued it, why, and any sibling tasks.
 */
export function BranchInHandoffCard({
	taskId,
	parentTitle,
	parentMeta,
	agentLabel,
	why,
	siblings,
	chainCount,
	onOpenParent,
	onOpenChain,
	onOpenSibling,
}: {
	taskId: number;
	parentTitle: string;
	/** Optional short parent finish detail like `merged 6m ago`. */
	parentMeta?: string | null;
	/** Display name of the parent agent (e.g. `Claude`), when known. */
	agentLabel?: string | null;
	/** The parent agent's one-line `Why:` reason, when written. */
	why?: string | null;
	/** Sibling tasks auto-queued by the same parent conversation. */
	siblings: readonly ChainNode[];
	/** Total conversations in the chain (root + tasks), or null when unavailable. */
	chainCount: number | null;
	/** Opens the parent conversation scrolled to where it queued this task. */
	onOpenParent: (() => void) | null;
	/** Opens the connected-conversations chain dialog. */
	onOpenChain: (() => void) | null;
	/** Opens a sibling task's conversation or queued page. */
	onOpenSibling: (sibling: ChainNode) => void;
}): JSX.Element {
	const hasWhy = why !== undefined && why !== null && why.trim() !== "";
	const hasBody = hasWhy || siblings.length > 0;
	const chainLabel = chainCount === null ? "Chain" : `Chain (${chainCount})`;
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<div className="flex min-h-7 items-center justify-between gap-2 pb-1">
				<div className="flex min-w-0 items-baseline gap-1.5 text-[12.5px] text-muted-foreground">
					<CornerDownRightIcon
						aria-hidden="true"
						className="size-3.5 shrink-0 self-center"
					/>
					<span className="shrink-0">From</span>
					<strong className="min-w-0 truncate font-medium text-foreground">
						{parentTitle}
					</strong>
					{parentMeta != null && parentMeta !== "" && (
						<span className="hidden shrink-0 sm:inline">· {parentMeta}</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					{onOpenParent !== null && (
						<button
							type="button"
							aria-label={`Open ${parentTitle}`}
							onClick={onOpenParent}
							className={PILL_BUTTON}
						>
							<span>Open</span>
							<ArrowUpRightIcon aria-hidden="true" className="size-3" />
						</button>
					)}
					{onOpenChain !== null && (
						<button
							type="button"
							aria-label={`${chainLabel}: connected conversations`}
							onClick={onOpenChain}
							className={cn(PILL_BUTTON, "hidden sm:inline-flex")}
						>
							<span>{chainLabel}</span>
							<ChevronRightIcon aria-hidden="true" className="size-3" />
						</button>
					)}
				</div>
			</div>

			<Card className="border-foreground/12">
				<div
					className={cn(
						"flex items-center gap-1.5 bg-foreground/[0.03] px-3 py-2 text-muted-foreground text-xs",
						hasBody && "border-b",
					)}
				>
					<BotIcon aria-hidden="true" className="size-3.5 shrink-0" />
					<strong className="shrink-0 font-semibold text-foreground tabular-nums">
						Auto-queued #{taskId}
					</strong>
					{agentLabel != null && agentLabel !== "" && (
						<span className="hidden truncate sm:inline">· by {agentLabel}</span>
					)}
					{onOpenChain !== null && (
						<button
							type="button"
							aria-label={`${chainLabel}: connected conversations`}
							onClick={onOpenChain}
							className={cn(PILL_BUTTON, "ml-auto sm:hidden")}
						>
							<span>{chainLabel}</span>
							<ChevronRightIcon aria-hidden="true" className="size-3" />
						</button>
					)}
				</div>

				{hasBody && (
					<div className="flex flex-col gap-2 px-3 py-2.5">
						{hasWhy && (
							<p className="text-[13px] text-foreground leading-relaxed wrap-anywhere">
								<span className="mr-1.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wider">
									Why
								</span>
								<InlineCodeText text={why.trim()} />
							</p>
						)}
						{siblings.length > 0 && (
							<div
								className={cn(
									"flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs",
									hasWhy && "border-t pt-2",
								)}
							>
								<span className="shrink-0">Also queued:</span>
								{siblings.map((sibling) => (
									<button
										key={sibling.id}
										type="button"
										onClick={() => onOpenSibling(sibling)}
										className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2 py-0.5 text-[11.5px] text-foreground outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
									>
										<span
											aria-hidden="true"
											className={cn(
												"size-1.5 shrink-0 rounded-full",
												CHAIN_DOT[sibling.status],
											)}
										/>
										<span className="truncate">
											#{sibling.id} {sibling.title}
										</span>
									</button>
								))}
							</div>
						)}
					</div>
				)}
			</Card>
		</div>
	);
}

/** One task card rendered along the origin conversation's branch-out rail. */
export interface BranchOutItem {
	id: number;
	subject: string;
	why?: string;
	status: ChainStatus | null;
	statusLabel: string | null;
	ringed: boolean;
	onOpen: (() => void) | null;
}

/** One lane section along a shared multi-lane branch-out rail. */
export interface BranchOutGroup {
	key: string;
	label: string;
	onBoard?: (() => void) | null;
	items: readonly BranchOutItem[];
	empty?: string;
}

type RailEntry =
	| {
			kind: "group";
			key: string;
			label: string;
			onBoard: (() => void) | null;
			firstGroup: boolean;
	  }
	| { kind: "item"; item: BranchOutItem; startTrunk: boolean }
	| { kind: "empty"; key: string; text: string };

/**
 * The inline branch-out rail in the origin conversation where an agent
 * auto-queued tasks or lane(s): a header with the Chain button over one
 * continuous opaque rail branching into each task card (with inline lane
 * labels when multiple lanes share the tree).
 */
export function BranchOutRail({
	label,
	ids,
	caption,
	onBoard,
	chainCount,
	onOpenChain,
	items,
	groups,
	empty,
}: {
	label: string;
	ids: readonly number[];
	caption: ReactNode;
	onBoard?: (() => void) | null;
	chainCount: number | null;
	onOpenChain: (() => void) | null;
	items?: readonly BranchOutItem[];
	groups?: readonly BranchOutGroup[];
	empty?: string;
}): JSX.Element {
	const chainLabel = chainCount === null ? "Chain" : `Chain (${chainCount})`;
	const entries: RailEntry[] =
		groups !== undefined
			? groups.flatMap((group, groupIndex): RailEntry[] => [
					{
						kind: "group",
						key: group.key,
						label: group.label,
						onBoard: group.onBoard ?? null,
						firstGroup: groupIndex === 0,
					},
					...(group.items.length > 0
						? group.items.map(
								(item): RailEntry => ({
									kind: "item",
									item,
									startTrunk: false,
								}),
							)
						: group.empty !== undefined
							? [{ kind: "empty" as const, key: group.key, text: group.empty }]
							: []),
				])
			: (items ?? []).map(
					(item, index): RailEntry => ({
						kind: "item",
						item,
						startTrunk: index === 0,
					}),
				);
	return (
		<section
			aria-label={label}
			className="my-4"
			data-queued-tasks={ids.join(",")}
		>
			<div className="flex items-center gap-1.5 px-0.5 pb-1.5 text-muted-foreground text-xs">
				<BotIcon aria-hidden="true" className="size-3.5 shrink-0" />
				<span className="min-w-0 truncate">{caption}</span>
				{onBoard != null && (
					<>
						<span aria-hidden="true">·</span>
						<button
							type="button"
							className="shrink-0 cursor-pointer text-foreground underline underline-offset-2"
							onClick={onBoard}
						>
							Board
						</button>
					</>
				)}
				{onOpenChain !== null && (
					<button
						type="button"
						aria-label={`${chainLabel}: connected conversations`}
						onClick={onOpenChain}
						className={cn(PILL_BUTTON, "ml-auto")}
					>
						<span>{chainLabel}</span>
						<ChevronRightIcon aria-hidden="true" className="size-3" />
					</button>
				)}
			</div>

			{entries.length > 0 ? (
				<ul className="flex flex-col">
					{entries.map((entry, index) => {
						const last = index === entries.length - 1;
						if (entry.kind === "group") {
							return (
								<BranchOutGroupRow
									key={`lane-${entry.key}`}
									laneKey={entry.key}
									label={entry.label}
									onBoard={entry.onBoard}
									first={entry.firstGroup}
									last={last}
								/>
							);
						}
						if (entry.kind === "empty") {
							return (
								<BranchOutEmptyRow
									key={`empty-${entry.key}`}
									text={entry.text}
									last={last}
								/>
							);
						}
						return (
							<BranchOutRow
								key={entry.item.id}
								item={entry.item}
								first={entry.startTrunk}
								last={last}
							/>
						);
					})}
				</ul>
			) : (
				<p className="px-1 text-muted-foreground text-sm">{empty}</p>
			)}
		</section>
	);
}

function BranchOutGroupRow({
	laneKey,
	label,
	onBoard,
	first,
	last,
}: {
	laneKey: string;
	label: string;
	onBoard: (() => void) | null;
	first: boolean;
	last: boolean;
}): JSX.Element {
	const height = first ? 26 : 30;
	const cy = first ? 13 : 17;
	return (
		<li
			data-queued-lane={laneKey}
			className="grid grid-cols-[22px_minmax(0,1fr)] items-stretch gap-x-1 sm:grid-cols-[28px_minmax(0,1fr)] sm:gap-x-1.5"
		>
			<div aria-hidden="true" className="relative flex flex-col items-start">
				<svg
					aria-hidden="true"
					viewBox={`0 0 22 ${height}`}
					style={{ height }}
					className="block w-[22px] shrink-0 overflow-visible sm:hidden"
				>
					{!first && (
						<line
							x1="8"
							y1="0"
							x2="8"
							y2={cy}
							className="stroke-rail"
							strokeWidth="2"
						/>
					)}
					{!last && (
						<line
							x1="8"
							y1={cy}
							x2="8"
							y2={height}
							className="stroke-rail"
							strokeWidth="2"
						/>
					)}
					<circle
						cx="8"
						cy={cy}
						r="3.5"
						className={
							first ? "fill-foreground" : "fill-background stroke-rail"
						}
						strokeWidth={first ? undefined : "2"}
					/>
				</svg>
				<svg
					aria-hidden="true"
					viewBox={`0 0 28 ${height}`}
					style={{ height }}
					className="hidden w-7 shrink-0 overflow-visible sm:block"
				>
					{!first && (
						<line
							x1="10"
							y1="0"
							x2="10"
							y2={cy}
							className="stroke-rail"
							strokeWidth="2"
						/>
					)}
					{!last && (
						<line
							x1="10"
							y1={cy}
							x2="10"
							y2={height}
							className="stroke-rail"
							strokeWidth="2"
						/>
					)}
					<circle
						cx="10"
						cy={cy}
						r="3.7"
						className={
							first ? "fill-foreground" : "fill-background stroke-rail"
						}
						strokeWidth={first ? undefined : "2"}
					/>
				</svg>
				{!last && (
					<div className="ml-[7px] w-[2px] flex-1 bg-rail sm:ml-[9px]" />
				)}
			</div>
			<div
				className={cn(
					"flex min-w-0 items-center gap-1.5 px-0.5 pb-1.5 text-muted-foreground text-xs",
					first ? "pt-1" : "pt-2",
				)}
			>
				<span className="min-w-0 truncate font-semibold text-foreground/90">
					{label}
				</span>
				{onBoard !== null && (
					<>
						<span aria-hidden="true">·</span>
						<button
							type="button"
							className="shrink-0 cursor-pointer text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground"
							onClick={onBoard}
						>
							Board
						</button>
					</>
				)}
			</div>
		</li>
	);
}

function BranchOutEmptyRow({
	text,
	last,
}: {
	text: string;
	last: boolean;
}): JSX.Element {
	return (
		<li className="grid grid-cols-[22px_minmax(0,1fr)] items-stretch gap-x-1 sm:grid-cols-[28px_minmax(0,1fr)] sm:gap-x-1.5">
			<div aria-hidden="true" className="relative flex flex-col items-start">
				{!last && (
					<div className="ml-[7px] w-[2px] flex-1 bg-rail sm:ml-[9px]" />
				)}
			</div>
			<p
				className={cn(
					"px-1 py-1 text-muted-foreground text-xs",
					!last && "mb-2",
				)}
			>
				{text}
			</p>
		</li>
	);
}

function BranchOutRow({
	item,
	first,
	last,
}: {
	item: BranchOutItem;
	first: boolean;
	last: boolean;
}): JSX.Element {
	const hasWhy = item.why !== undefined && item.why.trim() !== "";
	const cardClasses = cn(
		"group/branch flex w-full min-w-0 flex-col gap-1 rounded-xl border border-foreground/12 bg-card px-3 py-2 text-left text-card-foreground shadow-xs outline-none transition-colors",
		!last && "mb-2",
		item.onOpen !== null &&
			"cursor-pointer hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring active:bg-muted/60",
		item.ringed && "ring-2 ring-primary/60",
	);
	const body = (
		<>
			<div className="flex min-w-0 items-center gap-2">
				{item.status !== null && (
					<span
						aria-hidden="true"
						className={cn(
							"size-2 shrink-0 rounded-full",
							CHAIN_DOT[item.status],
						)}
					/>
				)}
				<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
					#{item.id}
				</span>
				<span className="min-w-0 flex-1 truncate font-medium text-[13px] text-foreground">
					{item.subject}
				</span>
				{item.statusLabel !== null && (
					<span className="hidden shrink-0 text-muted-foreground text-xs sm:inline">
						{item.statusLabel}
					</span>
				)}
				{item.onOpen !== null && (
					<span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-border bg-card px-2 py-0.5 font-medium text-[11.5px] text-muted-foreground transition-colors group-hover/branch:text-foreground">
						Open
						<ArrowUpRightIcon aria-hidden="true" className="size-3" />
					</span>
				)}
			</div>
			{hasWhy && (
				<p className="line-clamp-2 pl-4 text-muted-foreground text-xs leading-snug sm:line-clamp-none">
					Why: <InlineCodeText text={(item.why ?? "").trim()} />
				</p>
			)}
		</>
	);
	const branchY = first ? 22 : 21;
	const curveStartY = first ? 14 : 13;
	return (
		<li
			data-queued-task={item.id}
			className="grid grid-cols-[22px_minmax(0,1fr)] items-stretch gap-x-1 sm:grid-cols-[28px_minmax(0,1fr)] sm:gap-x-1.5"
		>
			<div aria-hidden="true" className="relative flex flex-col items-start">
				<svg
					aria-hidden="true"
					viewBox="0 0 22 44"
					className="block h-11 w-[22px] shrink-0 overflow-visible sm:hidden"
				>
					{first && (
						<circle cx="8" cy="7" r="3.4" className="fill-foreground" />
					)}
					<path
						d={
							first
								? `M 8 10 L 8 ${curveStartY} Q 8 ${branchY} 18 ${branchY} L 22 ${branchY}`
								: `M 8 0 L 8 ${curveStartY} Q 8 ${branchY} 18 ${branchY} L 22 ${branchY}`
						}
						fill="none"
						className="stroke-rail"
						strokeWidth="2"
					/>
					{!last && (
						<line
							x1="8"
							y1={curveStartY}
							x2="8"
							y2="44"
							className="stroke-rail"
							strokeWidth="2"
						/>
					)}
					<circle cx="18" cy={branchY} r="3.2" className="fill-foreground" />
				</svg>
				<svg
					aria-hidden="true"
					viewBox="0 0 28 44"
					className="hidden h-11 w-7 shrink-0 overflow-visible sm:block"
				>
					{first && (
						<circle cx="10" cy="7" r="3.6" className="fill-foreground" />
					)}
					<path
						d={
							first
								? `M 10 10 L 10 ${curveStartY} Q 10 ${branchY} 22 ${branchY} L 28 ${branchY}`
								: `M 10 0 L 10 ${curveStartY} Q 10 ${branchY} 22 ${branchY} L 28 ${branchY}`
						}
						fill="none"
						className="stroke-rail"
						strokeWidth="2"
					/>
					{!last && (
						<line
							x1="10"
							y1={curveStartY}
							x2="10"
							y2="44"
							className="stroke-rail"
							strokeWidth="2"
						/>
					)}
					<circle cx="22" cy={branchY} r="3.4" className="fill-foreground" />
				</svg>
				{!last && (
					<div className="ml-[7px] w-[2px] flex-1 bg-rail sm:ml-[9px]" />
				)}
			</div>
			{item.onOpen !== null ? (
				<button type="button" onClick={item.onOpen} className={cardClasses}>
					{body}
				</button>
			) : (
				<div className={cardClasses}>{body}</div>
			)}
		</li>
	);
}

/** Formats a parent's finish state (`merged 6m ago`, `removed 2h ago`), or null when active/unknown. */
export function parentFinishMeta(
	ended: "merged" | "removed" | undefined,
	endedAt: string | undefined,
	now: number,
): string | null {
	if (ended === undefined) {
		return null;
	}
	if (endedAt === undefined || endedAt === "") {
		return ended;
	}
	return `${ended} ${ago(endedAt, now)}`;
}

/** Formats an agent id (`claude`, `gemini`, `codex`) when no roster name is provided. */
export function displayAgent(id: string | undefined): string | null {
	if (id === undefined || id === "") {
		return null;
	}
	return id[0]?.toUpperCase() + id.slice(1);
}

/**
 * Renders inline backticked spans inside a short `Why:` line as monospace chips
 * without pulling in a full markdown block renderer.
 */
function InlineCodeText({ text }: { text: string }): JSX.Element {
	const parts = text.split(/(`[^`]+`)/g);
	return (
		<>
			{parts.map((part, index) =>
				part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
					<code
						// biome-ignore lint/suspicious/noArrayIndexKey: static text segments in order
						key={index}
						className="rounded bg-muted px-1 py-0.5 font-mono text-[0.88em] text-foreground"
					>
						{part.slice(1, -1)}
					</code>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: static text segments in order
					<span key={index}>{part}</span>
				),
			)}
		</>
	);
}
