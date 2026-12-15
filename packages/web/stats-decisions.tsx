import type { JSX } from "react";
import { Card } from "#web/components/ui/card.tsx";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#web/components/ui/tooltip.tsx";
import { PageSection } from "./page-section";
import { NONE } from "./stats-columns";
import { axis, type Period } from "./stats-report";

/** One time bucket of skipped, asked, and overruled questions. */
export interface DecisionBar {
	start: string;
	label: string;
	skipped: number;
	asked: number;
	overruled: number;
}

/** Period totals and per-bucket bars for the Decisions section on Stats. */
export interface DecisionStats {
	bars: DecisionBar[];
	skipped: number;
	asked: number;
	overruled: number;
	previousSkipped: number | null;
	previousAsked: number | null;
}

const SKIPPED_COLOR = "var(--series-3)";
const ASKED_COLOR = "var(--series-1)";

/**
 * How often agents skipped asking a question using prior decisions vs asking
 * directly, plus how often those skips were overruled.
 */
export function StatsDecisions({
	decisions,
	period,
	weekly,
}: {
	decisions: DecisionStats;
	period: Period;
	/** Whether a bar is a week, so the newest is "This week" rather than "Now". */
	weekly: boolean;
}): JSX.Element {
	const { bars, skipped, asked, overruled, previousSkipped, previousAsked } =
		decisions;
	const total = skipped + asked;
	const skipPct = total === 0 ? null : Math.round((skipped / total) * 100);
	const overrulePct =
		skipped === 0 ? null : Math.round((overruled / skipped) * 100);
	const held = Math.max(0, skipped - overruled);
	const prevTotal =
		previousSkipped !== null && previousAsked !== null
			? previousSkipped + previousAsked
			: 0;
	const prevSkipPct =
		previousSkipped !== null && prevTotal > 0
			? Math.round((previousSkipped / prevTotal) * 100)
			: null;
	const moved =
		skipPct === null || prevSkipPct === null || period.span === null
			? null
			: movement(skipPct, prevSkipPct, period.span);
	const max = Math.max(0, ...bars.map((bar) => bar.skipped + bar.asked));
	const scale = axis(max);

	return (
		<PageSection title="Decisions" as="h3" className="text-foreground">
			<Card
				render={<figure />}
				aria-label="Questions skipped by precedent over the period"
				className="flex flex-col gap-3 p-4"
			>
				<figcaption className="flex flex-col gap-3">
					<ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
						<li className="flex items-center gap-1.5">
							<span
								aria-hidden
								className="size-2.5 rounded-[3px]"
								style={{ background: SKIPPED_COLOR }}
							/>
							Skipped by precedent
						</li>
						<li className="flex items-center gap-1.5">
							<span
								aria-hidden
								className="size-2.5 rounded-[3px]"
								style={{ background: ASKED_COLOR }}
							/>
							Asked directly
						</li>
					</ul>
					<div className="grid grid-cols-2 gap-3">
						<div className="flex min-w-0 flex-col gap-0.5">
							<span className="text-muted-foreground text-xs">
								Skipped by precedent
							</span>
							<span className="font-semibold text-2xl tabular-nums">
								{skipPct === null ? NONE : `${skipPct}%`}
								<span className="font-normal text-muted-foreground text-sm">
									{" "}
									{skipped} of {total}
								</span>
							</span>
							<span className="text-muted-foreground text-xs">
								{moved ??
									(period.span === null
										? "All time"
										: `In the last ${period.span}`)}
							</span>
						</div>
						<div className="flex min-w-0 flex-col gap-0.5">
							<span className="text-muted-foreground text-xs">
								Overrule rate
							</span>
							<span className="font-semibold text-2xl tabular-nums">
								{overrulePct === null ? NONE : `${overrulePct}%`}
								{skipped > 0 && (
									<span className="font-normal text-muted-foreground text-sm">
										{" "}
										{overruled} of {skipped}
									</span>
								)}
							</span>
							<span className="text-muted-foreground text-xs">
								{skipped === 0
									? "No decision skipped yet"
									: `${held} held without intervention`}
							</span>
						</div>
					</div>
				</figcaption>
				<div className="flex flex-col gap-1">
					<div className="flex gap-2">
						<div
							aria-hidden
							className="relative h-32 w-8 shrink-0 text-right text-muted-foreground text-xs tabular-nums"
						>
							{scale.ticks.map((each) => (
								<span
									key={each.at}
									className="absolute right-0 translate-y-1/2 leading-none"
									style={{ bottom: `${(each.at / scale.max) * 100}%` }}
								>
									{each.label}
								</span>
							))}
						</div>
						<div className="relative h-32 min-w-0 flex-1 border-b">
							{scale.ticks.slice(1).map((each) => (
								<div
									key={each.at}
									aria-hidden
									className="pointer-events-none absolute inset-x-0 border-border/60 border-t border-dashed"
									style={{ bottom: `${(each.at / scale.max) * 100}%` }}
								/>
							))}
							<div className="absolute inset-0 flex gap-px">
								{bars.map((bar) => {
									const label = barTooltip(bar);
									return (
										<Tooltip key={bar.start}>
											<TooltipTrigger
												render={<div />}
												aria-label={label}
												className="flex h-full min-w-0 flex-1 cursor-default justify-center outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
											>
												<div className="flex h-full w-3/4 flex-col justify-end gap-[2px]">
													{bar.asked > 0 && (
														<div
															className="shrink-0 rounded-[2px]"
															style={{
																background: ASKED_COLOR,
																height: `calc(${(bar.asked / scale.max) * 100}% - 2px)`,
															}}
														/>
													)}
													{bar.skipped > 0 && (
														<div
															className="shrink-0 rounded-[2px]"
															style={{
																background: SKIPPED_COLOR,
																height: `calc(${(bar.skipped / scale.max) * 100}% - 2px)`,
															}}
														/>
													)}
												</div>
											</TooltipTrigger>
											<TooltipContent>{label}</TooltipContent>
										</Tooltip>
									);
								})}
							</div>
						</div>
					</div>
					<div className="flex justify-between pl-10 text-muted-foreground text-xs tabular-nums">
						<span>{bars[0]?.label}</span>
						<span>{weekly ? "This week" : "Now"}</span>
					</div>
				</div>
				<p className="text-muted-foreground text-xs">
					Counts questions settled by Decided cards against questions asked
					directly. Hover any bar for overrules.
				</p>
			</Card>
		</PageSection>
	);
}

function movement(now: number, before: number, span: string): string {
	const delta = now - before;
	if (delta === 0) {
		return `Flat vs the ${span} before`;
	}
	return `${delta > 0 ? "Up" : "Down"} ${Math.abs(delta)}% from the ${span} before`;
}

function barTooltip(bar: DecisionBar): string {
	if (bar.skipped === 0 && bar.asked === 0) {
		return `${bar.label}: no questions`;
	}
	const over = bar.overruled > 0 ? ` (${bar.overruled} overruled)` : "";
	return `${bar.label}: ${bar.skipped} skipped${over}, ${bar.asked} asked`;
}
