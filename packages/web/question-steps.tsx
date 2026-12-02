import { CheckIcon, ShieldCheckIcon } from "lucide-react";
import { type JSX, useEffect, useRef, useState } from "react";
import { cn } from "#web/lib/utils.ts";

/**
 * Where a question stands, as its step shows it: no answer yet, an answer
 * the agent picked that the person has not looked at, or an answer they
 * have seen.
 */
export type StepState = "unanswered" | "picked" | "seen";

const stateWords: Record<StepState, string> = {
	unanswered: "unanswered",
	picked: "picked, not yet seen",
	seen: "answered and seen",
};

const stateStyle: Record<StepState, string> = {
	unanswered:
		"border-dashed border-foreground/20 bg-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground",
	picked: "border-border bg-muted text-foreground hover:bg-muted/70",
	seen: "border-success/35 bg-success/[0.12] text-success hover:bg-success/20",
};

/**
 * Compact single-row step bar above a stepped card (on both desktop and phone
 * sheets): a horizontally scrollable rail of color-coded numbered micro-pills
 * on the left, with Decide, Review, and desktop's optional Show all pinned on
 * the right so long question lists never wrap.
 */
export function QuestionSteps({
	states,
	page,
	ruled,
	planned = false,
	deciding = false,
	reviewing = true,
	onTurn,
	onWhole,
}: {
	/** Where each question stands, in order. */
	states: StepState[];
	/** The step shown, by position. */
	page: number;
	/** Whether a rule sets it apart from what is above it. */
	ruled: boolean;
	/** Whether the plan is a step of its own ahead of the questions, at 0. */
	planned?: boolean;
	/** Whether a plan's decision follows the questions as a step of its own, at `states.length`. */
	deciding?: boolean;
	/** Whether a final Review & send step follows the questions (and decision, when present). */
	reviewing?: boolean;
	onTurn: (to: number) => void;
	/** Desktop-only callback to expand every question down the card. */
	onWhole?: () => void;
}): JSX.Element {
	const lead = planned ? 1 : 0;
	const decisionPage = deciding ? lead + states.length : null;
	const reviewPage = deciding ? lead + states.length + 1 : lead + states.length;
	const rail = useRef<HTMLDivElement>(null);
	const [fade, setFade] = useState<{ start: boolean; end: boolean }>({
		start: false,
		end: false,
	});

	// Keep the active question micro-pill visible when stepping across a long rail
	// without scrolling any vertical ancestor container.
	useEffect(() => {
		const container = rail.current;
		const at = page - lead;
		if (container === null || at < 0 || at >= states.length) {
			return;
		}
		const pill = container.children[at];
		if (!(pill instanceof HTMLElement)) {
			return;
		}
		const box = container.getBoundingClientRect();
		if (box.width <= 0) {
			return;
		}
		const item = pill.getBoundingClientRect();
		const pad = 16;
		if (item.left < box.left + pad) {
			container.scrollLeft += item.left - box.left - pad;
		} else if (item.right > box.right - pad) {
			container.scrollLeft += item.right - box.right + pad;
		}
	}, [page, states.length, lead]);

	// Show edge fades only on sides that actually overflow horizontally.
	useEffect(() => {
		const el = rail.current;
		if (el === null) {
			setFade({ start: false, end: false });
			return;
		}
		const measure = () => {
			const start = el.scrollLeft > 1;
			const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
			setFade((prev) =>
				prev.start === start && prev.end === end ? prev : { start, end },
			);
		};
		measure();
		el.addEventListener("scroll", measure, { passive: true });
		const observer =
			typeof ResizeObserver === "undefined"
				? null
				: new ResizeObserver(measure);
		observer?.observe(el);
		return () => {
			el.removeEventListener("scroll", measure);
			observer?.disconnect();
		};
	}, []);

	const fadeMask =
		fade.start && fade.end
			? "[mask-image:linear-gradient(to_right,transparent,black_16px,black_calc(100%-20px),transparent)]"
			: fade.end
				? "[mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent)]"
				: fade.start
					? "[mask-image:linear-gradient(to_right,transparent,black_16px)]"
					: undefined;

	return (
		<nav
			aria-label="question steps"
			className={cn(
				"flex items-center gap-1.5 border-b px-4 py-1.5",
				ruled && "rule-t",
			)}
		>
			{planned && (
				<button
					type="button"
					aria-current={page === 0 ? "step" : undefined}
					aria-label="plan"
					onClick={() => onTurn(0)}
					className={cn(
						"inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full border px-2 font-medium text-[11px] outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/40",
						page === 0
							? "border-primary bg-primary text-primary-foreground"
							: "border-border bg-muted text-foreground hover:bg-muted/70",
					)}
				>
					Plan
				</button>
			)}
			{states.length > 0 && (
				<div
					ref={rail}
					data-slot="step-rail"
					data-fade-start={fade.start || undefined}
					data-fade-end={fade.end || undefined}
					className={cn(
						"no-scrollbar -mx-0.5 -my-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-0.5 py-1",
						fadeMask,
					)}
				>
					{states.map((state, at) => {
						const current = at + lead === page;
						return (
							<button
								// biome-ignore lint/suspicious/noArrayIndexKey: a step is its position
								key={at}
								type="button"
								aria-current={current ? "step" : undefined}
								aria-label={`question ${at + 1}, ${stateWords[state]}`}
								data-state={state}
								onClick={() => onTurn(at + lead)}
								className={cn(
									"inline-flex h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border px-1.5 font-semibold text-[11px] tabular-nums outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/40",
									current
										? "border-primary bg-primary text-primary-foreground"
										: stateStyle[state],
								)}
							>
								{at + 1}
							</button>
						);
					})}
				</div>
			)}
			<div
				className={cn(
					"flex shrink-0 items-center gap-1.5",
					states.length === 0 && "flex-1",
				)}
			>
				{decisionPage !== null && (
					<button
						type="button"
						aria-current={page === decisionPage ? "step" : undefined}
						aria-label="plan decision"
						onClick={() => onTurn(decisionPage)}
						className={cn(
							"inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 font-medium text-[11px] outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/40",
							page === decisionPage
								? "border-success bg-success text-white dark:text-success-foreground"
								: "border-success/30 bg-success/[0.08] text-success hover:bg-success/15",
						)}
					>
						<ShieldCheckIcon aria-hidden className="size-3 shrink-0" />
						Decide
					</button>
				)}
				{reviewing && (
					<button
						type="button"
						aria-current={page === reviewPage ? "step" : undefined}
						aria-label="review and send"
						onClick={() => onTurn(reviewPage)}
						className={cn(
							"inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 font-medium text-[11px] outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/40",
							page === reviewPage
								? "border-primary bg-primary text-primary-foreground"
								: "border-border bg-muted text-foreground hover:bg-muted/70",
						)}
					>
						<CheckIcon aria-hidden className="size-3 shrink-0" />
						Review
					</button>
				)}
				{onWhole !== undefined && (
					<button
						type="button"
						onClick={onWhole}
						className={cn(
							"shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40",
							states.length === 0 && "ml-auto",
						)}
					>
						Show all
					</button>
				)}
			</div>
		</nav>
	);
}
