import {
	planFields,
	planHasInvasiveTag,
	planHasOneWayTag,
	planTags,
} from "@splates/server/plans/browser";
import {
	ArchiveIcon,
	CheckIcon,
	EyeIcon,
	GitMergeIcon,
	LockIcon,
	MessageSquareIcon,
	ShieldCheckIcon,
} from "lucide-react";
import { type JSX, type KeyboardEvent, type ReactNode, useId } from "react";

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

/** A plan can stay open, pause for review, or merge after checks. */
export type PlanMode = "reply" | "review" | "merge";

/** Select a plan outcome independently from archiving after merge. */
export function PlanDecision({
	mode,
	onMode,
	archive,
	onArchive,
	reviewRequired,
	unanswered,
	number = 1,
	roomy = false,
	ruled = false,
	stop,
	onNext,
	note,
}: {
	mode: PlanMode;
	onMode: (mode: PlanMode) => void;
	archive: boolean;
	onArchive: (archive: boolean) => void;
	reviewRequired: PlanReviewRequired;
	/** Whether a question is still unanswered, which holds approval back. */
	unanswered: boolean;
	/** Question number shown in the tinted badge beside the prompt. */
	number?: number;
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
	const group = useId();
	const heading = useId();
	const choices = [
		{
			value: "reply",
			title: "Reply only",
			detail: "Keep the plan open",
			Icon: MessageSquareIcon,
		},
		{
			value: "review",
			title: "Approve & review",
			detail: "Build, then wait for my review",
			Icon: EyeIcon,
		},
		{
			value: "merge",
			title: "Approve & merge",
			detail: reviewRequired
				? "Review required for this plan"
				: "Build and merge without my review",
			Icon: GitMergeIcon,
		},
	] as const;
	return (
		<section
			aria-label="Plan decision"
			className={cn(
				"flex gap-3",
				roomy ? "px-5 pt-2 pb-5" : "px-4 py-4",
				ruled && "rule-t",
			)}
		>
			{!roomy && (
				<span
					className={cn(
						"mt-px flex size-5 shrink-0 items-center justify-center rounded-full font-semibold text-[11px] tabular-nums",
						mode === "reply"
							? "bg-warning/10 text-warning"
							: "bg-success/10 text-success",
					)}
				>
					{number}
				</span>
			)}
			<div className="flex min-w-0 flex-1 flex-col">
				<p
					id={heading}
					className={cn(
						"leading-snug",
						roomy ? "font-semibold text-lg" : "font-medium text-sm",
						unanswered ? "mb-1" : "mb-3",
					)}
				>
					Approve this plan?
				</p>
				{unanswered && (
					<p className="mb-3 text-muted-foreground text-xs">
						Answer every question first
					</p>
				)}
				<fieldset
					aria-labelledby={heading}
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
					className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
				>
					<div className="flex flex-col gap-1">
						{choices.map(({ value, title, detail, Icon }) => {
							const selected = mode === value;
							const locked = value === "merge" && reviewRequired !== null;
							const disabled = locked || (unanswered && value !== "reply");
							const description = group + value;
							return (
								<label
									key={value}
									className={cn(
										"flex min-h-14 items-center gap-3 rounded-lg border border-transparent px-3 py-2.5 has-focus-visible:ring-2 has-focus-visible:ring-ring",
										disabled
											? "cursor-default text-muted-foreground"
											: "cursor-pointer hover:bg-foreground/[0.035]",
										selected &&
											(value === "reply"
												? "border-warning/35 bg-warning/[0.06] hover:border-warning/50 hover:bg-warning/[0.06]"
												: "border-success/50 bg-success/10 hover:bg-success/15"),
									)}
								>
									<Icon
										className={cn(
											"size-[18px] shrink-0",
											selected
												? value === "reply"
													? "text-warning"
													: "text-success"
												: "text-muted-foreground",
										)}
									/>
									<span className="flex min-w-0 flex-1 flex-col gap-0.5">
										<span className="font-medium text-sm">{title}</span>
										<span
											id={description}
											className="text-xs text-muted-foreground"
										>
											{detail}
										</span>
									</span>
									<input
										type="radio"
										name={group}
										aria-label={title}
										aria-describedby={description}
										checked={selected}
										disabled={disabled}
										onChange={() => onMode(value)}
										data-stop={selected ? stop : undefined}
										className="sr-only"
									/>
									{locked ? (
										<LockIcon className="size-4" />
									) : (
										<span
											aria-hidden="true"
											className={cn(
												"size-4 shrink-0 rounded-full",
												selected
													? cn(
															"border-[5px]",
															value === "reply"
																? "border-warning"
																: "border-success",
														)
													: "border-[1.5px] border-muted-foreground/60",
											)}
										/>
									)}
								</label>
							);
						})}
					</div>
					<div className="mt-1 border-t border-border/60 pt-1.5">
						<label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-transparent px-3 py-2 font-medium text-sm hover:bg-foreground/[0.035] has-focus-visible:ring-2 has-focus-visible:ring-ring">
							<ArchiveIcon className="size-[18px] shrink-0 text-muted-foreground" />
							<span className="min-w-0 flex-1">Archive after merge</span>
							<input
								className="peer sr-only"
								type="checkbox"
								checked={archive}
								onChange={(event) => onArchive(event.currentTarget.checked)}
							/>
							<span
								aria-hidden="true"
								className={cn(
									"flex size-4 shrink-0 items-center justify-center rounded-[4px] border-[1.5px] transition-colors",
									archive
										? "border-success bg-success text-success-foreground"
										: "border-muted-foreground/60",
								)}
							>
								{archive && <CheckIcon className="size-3 stroke-[3]" />}
							</span>
						</label>
					</div>
				</fieldset>
				{note !== undefined && (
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
				)}
			</div>
		</section>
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

/**
 * The section a decision is asked in: a heading "Your decision" with the
 * question it asks, over its choices. Always sits flat directly on the card or
 * sheet surface without a nested tinted frame.
 */
export function DecisionPanel({
	label,
	title,
	hint,
	className,
	onKeyDown,
	footer,
	children,
}: {
	/** What the section is called for assistive tech. */
	label: string;
	/** The question heading, or null to label the group with “Your decision” alone. */
	title: ReactNode;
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
					"button[aria-pressed]:not(:disabled)",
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
			<p
				id={title === null ? heading : undefined}
				className={cn(
					"flex items-center gap-1.5 font-semibold text-xs uppercase tracking-wide",
					title === null ? "mb-3 text-muted-foreground" : "text-success",
				)}
			>
				<ShieldCheckIcon className="size-4" />
				Your decision
			</p>
			{title !== null && (
				<div
					className={cn(
						"mt-1.5 flex flex-wrap items-center gap-2",
						hint === undefined ? "mb-3" : "mb-1",
					)}
				>
					<p id={heading} className="font-semibold text-base">
						{title}
					</p>
				</div>
			)}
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
