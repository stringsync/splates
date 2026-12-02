import {
	planFields,
	planHasInvasiveTag,
	planHasOneWayTag,
	planTags,
} from "@splates/server/plans/browser";
import {
	CheckIcon,
	LockIcon,
	MessageSquareIcon,
	ShieldCheckIcon,
} from "lucide-react";
import { type JSX, type KeyboardEvent, type ReactNode, useId } from "react";
import { Card } from "#web/components/ui/card.tsx";
import { cn } from "#web/lib/utils.ts";
import { CardBox } from "./card-box";
import type { Files } from "./files";

/** Why a plan's tags require a merge review before landing, or null when optional. */
export type PlanReviewRequired = "one-way" | "invasive" | null;

/** Tag-derived defaults for a plan's post-approval options. */
export interface PlanApprovalDefaults {
	/** Why review before merge is forced by a plan tag, or null when optional. */
	reviewRequired: PlanReviewRequired;
	/** Default Review before merge state (true when required by tags). */
	review: boolean;
	/** Default Archive after merge state (true for small, reversible, self-contained plans with no watch-out tags). */
	archive: boolean;
}

/**
 * A plan's optional approval decision: an `Approve` checkbox with always-visible
 * indented `Review before merge` and `Archive after merge` modifiers beneath it.
 * Leaving `Approve` unchecked replies without approving; checking either modifier
 * while unchecked automatically checks `Approve` in one tap.
 */
export function PlanDecision({
	approved,
	onApproved,
	review = false,
	onReview,
	archive = false,
	onArchive,
	reviewRequired = null,
	unanswered,
	roomy = false,
	ruled = false,
	stop,
	onNext,
	note,
}: {
	/** Whether the plan is checked for approval. */
	approved: boolean;
	onApproved: (approved: boolean) => void;
	/** Whether the approved plan should pause at Ready to merge before landing. */
	review?: boolean;
	onReview?: (review: boolean) => void;
	/** Whether the conversation should archive automatically after an uninterrupted merge. */
	archive?: boolean;
	onArchive?: (archive: boolean) => void;
	/** Whether One-way or Invasive tags force a merge review before landing. */
	reviewRequired?: PlanReviewRequired;
	/** Whether a question is still unanswered, which holds approval back. */
	unanswered: boolean;
	/** Whether it sits on the phone's sheet, with room for larger targets. */
	roomy?: boolean;
	/** Whether an inset top hairline sets it apart from what is above it. */
	ruled?: boolean;
	/** First keyboard stop id when this decision is its own step. */
	stop?: string;
	/** Advance to the next step on Enter when stepping through a card. */
	onNext?: () => void;
	/**
	 * A comment on the decision alone, asked under the choices whether or not
	 * approved: sent under the decision, apart from the card's Anything else.
	 */
	note?: {
		value: string;
		onValue: (value: string) => void;
		files: Files | null;
	};
}): JSX.Element {
	const effectiveApproved = !unanswered && approved;
	const locked = reviewRequired !== null;
	const effectiveReview = locked || review;
	const effectiveArchive = archive;
	const requiredLabel = reviewRequired === "one-way" ? "One-way" : "Invasive";
	const approveDetail = unanswered
		? "Answer every question first"
		: !effectiveApproved
			? "Build and merge"
			: effectiveReview && effectiveArchive
				? "Build, review, merge, and archive"
				: effectiveReview
					? "Build, then wait for your review"
					: effectiveArchive
						? "Build, merge, and archive"
						: "Build and merge";
	const toggleReview = () => {
		if (unanswered) {
			return;
		}
		if (!effectiveApproved) {
			onApproved(true);
			if (!locked) {
				onReview?.(true);
			}
			return;
		}
		if (!locked) {
			onReview?.(!effectiveReview);
		}
	};
	const toggleArchive = () => {
		if (unanswered) {
			return;
		}
		if (!effectiveApproved) {
			onApproved(true);
			onArchive?.(true);
			return;
		}
		onArchive?.(!archive);
	};
	return (
		<DecisionPanel
			label="Plan decision"
			title="Approve this plan?"
			badge={
				<span className="rounded-full border bg-foreground/[0.06] px-2 py-0.5 font-medium text-[11px] text-muted-foreground leading-snug">
					Optional
				</span>
			}
			hint="Leave unchecked to reply without approving."
			footer={
				note === undefined ? undefined : (
					<div className="mt-4 flex flex-col">
						<CardBox
							roomy={roomy}
							aria-label="Note on the decision"
							value={note.value}
							placeholder="Add a note (optional)"
							onValue={note.onValue}
							files={note.files}
							onKeyDown={
								onNext === undefined
									? undefined
									: (event) => {
											// Enter goes on, as on the choices; Shift+Enter is a new line.
											if (event.key === "Enter" && !event.shiftKey) {
												event.preventDefault();
												onNext();
											}
										}
							}
							className={roomy ? "min-h-12" : "min-h-9 pointer-coarse:min-h-11"}
						/>
					</div>
				)
			}
			onKeyDown={
				onNext === undefined
					? undefined
					: (event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								onNext();
							}
						}
			}
			className={cn("px-4 py-4", ruled && "rule-t")}
		>
			<Card
				className={cn(
					"shadow-none transition-[border-color,background-color,box-shadow]",
					!roomy && "rounded-lg",
					effectiveApproved && "border-success/50",
				)}
			>
				<label
					className={cn(
						"flex w-full cursor-pointer items-center gap-2.5 px-3 py-2.5 text-left outline-none transition-colors hover:bg-muted/20 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
						roomy && "px-3.5 py-3",
						effectiveApproved && "bg-success/[0.06] hover:bg-success/[0.08]",
						unanswered && "cursor-default opacity-60 hover:bg-transparent",
					)}
				>
					<input
						type="checkbox"
						checked={effectiveApproved}
						disabled={unanswered}
						aria-label="Approve"
						data-stop={!unanswered ? stop : undefined}
						onChange={() => onApproved(!effectiveApproved)}
						className="sr-only"
					/>
					<span
						aria-hidden="true"
						className={cn(
							"flex size-4 shrink-0 items-center justify-center rounded-[4.5px] border-[1.5px] border-muted-foreground/45 bg-card text-success-foreground transition-colors",
							effectiveApproved && "border-success bg-success",
						)}
					>
						{effectiveApproved && <CheckIcon className="size-3 stroke-[3]" />}
					</span>
					<span className="flex min-w-0 flex-1 flex-col">
						<span className="font-medium text-sm">Approve</span>
						<span className="truncate text-muted-foreground text-xs">
							{approveDetail}
						</span>
					</span>
				</label>
				<div className="border-t bg-foreground/[0.018] py-1">
					<NestedOption
						checked={effectiveReview}
						locked={locked}
						disabled={unanswered || (locked && effectiveApproved)}
						dimmed={!effectiveApproved}
						roomy={roomy}
						title="Review before merge"
						badge={locked ? `Required by ${requiredLabel}` : undefined}
						detail={
							locked
								? `${requiredLabel} plans pause at Ready to merge`
								: "Pause at Ready to merge before landing"
						}
						onToggle={toggleReview}
					/>
					<NestedOption
						checked={effectiveArchive}
						disabled={unanswered}
						dimmed={!effectiveApproved}
						roomy={roomy}
						title="Archive after merge"
						detail="Clear from your inbox once the task merges"
						onToggle={toggleArchive}
					/>
				</div>
			</Card>
		</DecisionPanel>
	);
}

/**
 * Computes default post-approval options from a plan's `**Tags:**` field:
 * One-way or Invasive locks Review before merge on; Small + Reversible +
 * Self-contained (with no watch-out tags) defaults Archive after merge on;
 * everything else defaults both off.
 */
export function planApprovalDefaults(body: string): PlanApprovalDefaults {
	const reviewRequired: PlanReviewRequired = planHasOneWayTag(body)
		? "one-way"
		: planHasInvasiveTag(body)
			? "invasive"
			: null;
	if (reviewRequired !== null) {
		return { reviewRequired, review: true, archive: false };
	}
	const parsed = planFields(body);
	if (parsed === null) {
		return { reviewRequired: null, review: false, archive: false };
	}
	const tags = new Set(
		parsed.fields
			.filter((field) => /^tags$/i.test(field.label))
			.flatMap((field) => planTags(field.body))
			.map((tag) =>
				tag.name
					.toLowerCase()
					.replace(/\s+until\b.*$/, "")
					.trim(),
			),
	);
	const small = tags.has("small");
	const reversible = tags.has("reversible") || tags.has("clean revert");
	const selfContained = tags.has("self-contained");
	const hasWatchOut = [...tags].some((tag) => WATCH_OUT_TAGS.has(tag));
	return {
		reviewRequired: null,
		review: false,
		archive: small && reversible && selfContained && !hasWatchOut,
	};
}

const WATCH_OUT_TAGS = new Set(["breaking", "security", "paid", "costs money"]);

/** Display summary for a plan's approval state including its Review and Archive options. */
export function planDecisionSummary({
	approved,
	review = false,
	archive = false,
}: {
	approved: boolean;
	review?: boolean;
	archive?: boolean;
}): { title: string; detail: string; accent: boolean; icon: JSX.Element } {
	if (!approved) {
		return {
			title: "Not approved",
			detail: "Your reply goes to the agent; the plan stays open",
			accent: false,
			icon: <MessageSquareIcon />,
		};
	}
	if (review && archive) {
		return {
			title: "Approve, review & archive",
			detail: "Build, review, merge, and archive",
			accent: true,
			icon: <CheckIcon />,
		};
	}
	if (review) {
		return {
			title: "Approve & review",
			detail: "Build, then wait for your review",
			accent: true,
			icon: <CheckIcon />,
		};
	}
	if (archive) {
		return {
			title: "Approve & archive",
			detail: "Build, merge, and archive",
			accent: true,
			icon: <CheckIcon />,
		};
	}
	return {
		title: "Approve",
		detail: "Build and merge",
		accent: true,
		icon: <CheckIcon />,
	};
}

/** One secondary checkbox nested inside the Approve card. */
function NestedOption({
	checked,
	locked = false,
	disabled = false,
	dimmed = false,
	roomy,
	title,
	badge,
	detail,
	onToggle,
}: {
	checked: boolean;
	locked?: boolean;
	disabled?: boolean;
	dimmed?: boolean;
	roomy: boolean;
	title: string;
	badge?: string;
	detail: string;
	onToggle: () => void;
}): JSX.Element {
	return (
		<label
			className={cn(
				"flex w-full cursor-pointer items-start gap-2.5 text-left transition-[background-color,opacity] hover:bg-foreground/[0.025] has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
				roomy ? "py-2.5 pr-3.5 pl-9" : "py-2 pr-3 pl-9.5",
				dimmed && !disabled && "opacity-55 hover:opacity-85",
				disabled && "cursor-default hover:bg-transparent",
				disabled && (!locked || dimmed) && "opacity-55",
			)}
		>
			<input
				type="checkbox"
				checked={checked}
				disabled={disabled}
				aria-label={title}
				onChange={onToggle}
				className="sr-only"
			/>
			<span
				aria-hidden="true"
				className={cn(
					"mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border-[1.5px] border-muted-foreground/45 bg-card text-primary-foreground",
					checked && !locked && "border-foreground bg-foreground",
					locked && "border-transparent bg-foreground/45",
				)}
			>
				{locked ? (
					<LockIcon className="size-2.5" />
				) : checked ? (
					<CheckIcon className="size-3" />
				) : null}
			</span>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="flex flex-wrap items-center gap-1.5">
					<span className="font-medium text-[13px] leading-snug">{title}</span>
					{badge !== undefined && (
						<span className="rounded-full bg-destructive/10 px-1.5 py-0.5 font-medium text-[10.5px] text-destructive leading-none">
							{badge}
						</span>
					)}
				</span>
				<span className="text-[11.5px] text-muted-foreground leading-snug">
					{detail}
				</span>
			</span>
		</label>
	);
}

/**
 * The section a decision is asked in: a heading "Your decision" with the
 * question it asks, over its choices. Always sits flat directly on the card or
 * sheet surface without a nested tinted frame.
 */
export function DecisionPanel({
	label,
	title,
	badge,
	hint,
	className,
	onKeyDown,
	footer,
	children,
}: {
	/** What the section is called for assistive tech. */
	label: string;
	/** The question asked, as the panel's heading. */
	title: ReactNode;
	/** Optional pill shown beside the heading (such as "Optional"). */
	badge?: ReactNode;
	/** Optional quiet helper line between the heading and choices. */
	hint?: ReactNode;
	className?: string;
	onKeyDown?: (event: KeyboardEvent<HTMLFieldSetElement>) => void;
	/** What follows the choices, outside their keys: a note box, say. */
	footer?: ReactNode;
	children: ReactNode;
}): JSX.Element {
	const heading = useId();
	const keys = (event: KeyboardEvent<HTMLFieldSetElement>) => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			const controls = [
				...event.currentTarget.querySelectorAll<HTMLElement>(
					'button[aria-pressed]:not(:disabled), input[type="checkbox"]:not(:disabled)',
				),
			];
			const at = controls.indexOf(event.target as HTMLElement);
			if (at !== -1 && controls.length > 0) {
				event.preventDefault();
				const step = event.key === "ArrowDown" ? 1 : -1;
				controls[(at + step + controls.length) % controls.length]?.focus();
				return;
			}
		}
		onKeyDown?.(event);
	};
	return (
		<section aria-label={label} className={className}>
			<p className="flex items-center gap-1.5 font-semibold text-success text-xs uppercase tracking-wide">
				<ShieldCheckIcon className="size-4" />
				Your decision
			</p>
			<div
				className={cn(
					"mt-1.5 flex flex-wrap items-center gap-2",
					hint === undefined ? "mb-3" : "mb-1",
				)}
			>
				<p id={heading} className="font-semibold text-base">
					{title}
				</p>
				{badge}
			</div>
			{hint !== undefined && (
				<p className="mb-3 text-muted-foreground text-xs">{hint}</p>
			)}
			<fieldset
				aria-labelledby={heading}
				onKeyDown={keys}
				className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
			>
				{children}
			</fieldset>
			{footer}
		</section>
	);
}

/**
 * One option of a `DecisionPanel`: a toggleable choice with an icon, a title
 * and a line under it. Clicking a picked option again undoes the pick.
 */
export function DecisionOption({
	picked,
	disabled = false,
	onPick,
	icon,
	title,
	detail,
	roomy,
	accent = false,
	stop,
}: {
	picked: boolean;
	disabled?: boolean;
	onPick: () => void;
	icon: ReactNode;
	title: string;
	detail: string;
	roomy: boolean;
	/** Whether its icon turns green when picked, as approval's check does. */
	accent?: boolean;
	/** The question it is the first stop of, for Tab and arrival. */
	stop?: string;
}): JSX.Element {
	return (
		<button
			type="button"
			aria-label={title}
			aria-pressed={picked}
			disabled={disabled}
			onClick={onPick}
			data-stop={stop}
			className={cn(
				"flex w-full cursor-pointer items-center gap-2.5 rounded-lg border bg-card px-3 py-2 text-left outline-none transition-[border-color,background-color,box-shadow] hover:border-foreground/20 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-60",
				roomy && "rounded-xl px-3.5 py-3",
				picked &&
					(accent
						? "border-success/50 bg-success/[0.06]"
						: "border-foreground/35 bg-muted/40"),
			)}
		>
			<span
				className={cn(
					"flex text-muted-foreground [&_svg]:size-4",
					picked && (accent ? "text-success" : "text-foreground"),
				)}
			>
				{icon}
			</span>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="font-medium text-sm">{title}</span>
				<span className="truncate text-muted-foreground text-xs">{detail}</span>
			</span>
			<span
				aria-hidden="true"
				className={cn(
					"size-4 shrink-0 rounded-full border-[1.5px] border-muted-foreground/40",
					picked &&
						(accent
							? "border-[5px] border-success"
							: "border-[5px] border-foreground"),
				)}
			/>
		</button>
	);
}
