import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type {
	WorkflowDetour,
	WorkflowRun,
	WorkflowRunStep,
} from "@splates/server/workflows/browser";
import { messageOf } from "core/error";
import {
	CheckCircle2Icon,
	CheckIcon,
	CircleDotIcon,
	ListChecksIcon,
	MoreHorizontalIcon,
	XIcon,
} from "lucide-react";
import { type JSX, useCallback, useEffect, useState } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { cn } from "#web/lib/utils.ts";
import { completeWorkflowStep, listRuns } from "./api";
import { ThreadBar } from "./thread-bar";
import { WidgetCard } from "./widget-card";
import { WORKFLOW_BUS } from "./workflow-bus";

/** Live workflow run state and manual external-step escape hatch for a conversation. */
export interface ConversationWorkflowState {
	run: WorkflowRun | null;
	completing: boolean;
	error: string | null;
	completeExternal: (note?: string) => Promise<void>;
}

/**
 * Loads the most recent workflow run attached to `conversationId` and keeps it
 * updated from the project's `/events` SSE stream via `WORKFLOW_BUS`.
 */
export function useConversationWorkflowRun(
	conversationId: string,
	active = true,
): ConversationWorkflowState {
	const [run, setRun] = useState<WorkflowRun | null>(null);
	const [completing, setCompleting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		if (!active || conversationId === "" || conversationId.startsWith("new/")) {
			setRun(null);
			return;
		}
		try {
			const page = await listRuns({ conversationId, limit: 1 });
			setRun(page.items[0] ?? null);
		} catch {
			// Leave the last known state intact on transient read failures.
		}
	}, [active, conversationId]);

	useEffect(() => {
		void load();
	}, [load]);

	useEffect(() => {
		if (!active || conversationId === "") {
			return;
		}
		const offChanged = WORKFLOW_BUS.events.on("changed", (event) => {
			if (
				event.kind === "sync" ||
				(event.kind === "run" &&
					(event.conversationId === conversationId || event.runId === run?.id))
			) {
				void load();
			}
		});
		const offOpen = WORKFLOW_BUS.events.on("open", (again) => {
			if (again) {
				void load();
			}
		});
		return () => {
			offChanged();
			offOpen();
		};
	}, [active, conversationId, load, run?.id]);

	const completeExternal = useCallback(
		async (note?: string) => {
			if (run === null || completing) {
				return;
			}
			setCompleting(true);
			setError(null);
			try {
				const updated = await completeWorkflowStep(run.id, note);
				setRun(updated.run);
			} catch (err: unknown) {
				setError(messageOf(err));
			} finally {
				setCompleting(false);
			}
		},
		[completing, run],
	);

	return { run, completing, error, completeExternal };
}

/** Whether the active step allows the quiet manual completion escape hatch. */
export function canCompleteExternalStep(run: WorkflowRun): boolean {
	if (run.status !== "active" && run.status !== "paused") {
		return false;
	}
	const step = run.steps[run.currentStepIndex];
	if (step === undefined) {
		return false;
	}
	if (step.detours.some((detour) => detour.status === "active")) {
		return false;
	}
	return step.markers.includes("external") || step.markers.includes("user");
}

/** Whether the active step is waiting on human action. */
function isWaitingOnHuman(run: WorkflowRun, step: WorkflowRunStep): boolean {
	if (step.status !== "active") {
		return false;
	}
	return (
		run.status === "paused" ||
		step.markers.includes("external") ||
		step.markers.includes("user")
	);
}

/** Display name for a workflow run (template slug or one-off title). */
function workflowDisplayName(run: WorkflowRun): string {
	return run.workflow ?? run.title;
}

/** 1-based current step number clamped to `run.steps.length`. */
function currentStepNumber(run: WorkflowRun): number {
	if (run.steps.length === 0) {
		return 0;
	}
	return Math.min(run.currentStepIndex + 1, run.steps.length);
}

/**
 * Desktop right-rail `WidgetCard` displaying the conversation's live workflow
 * stepper alongside Artifacts and Rigs.
 */
export function WorkflowStepperCard({
	state,
}: {
	state: ConversationWorkflowState;
}): JSX.Element | null {
	const { run, completing, error, completeExternal } = state;
	if (run === null) {
		return null;
	}
	const total = run.steps.length;
	const progress =
		run.status === "completed"
			? "Done"
			: `${currentStepNumber(run)} / ${total}`;
	const showEscapeHatch = canCompleteExternalStep(run);

	return (
		<WidgetCard
			label="workflow"
			Icon={ListChecksIcon}
			title={workflowDisplayName(run)}
			aside={
				<span className="inline-flex items-center gap-1 tabular-nums">
					<span>{progress}</span>
					{showEscapeHatch && (
						<ManualCompleteMenu
							disabled={completing}
							onComplete={() => void completeExternal()}
						/>
					)}
				</span>
			}
		>
			<div className="px-3 pt-1 pb-2">
				<WorkflowStepTimeline run={run} compact={false} />
				{error !== null && (
					<p
						role="alert"
						className="mt-2 text-destructive text-xs leading-snug"
					>
						{error}
					</p>
				)}
			</div>
		</WidgetCard>
	);
}

/**
 * Phone single-line `ThreadBar` pinned cleanly above the conversation thread
 * that opens the full vertical workflow timeline in a bottom sheet.
 */
export function WorkflowStepperBar({
	state,
}: {
	state: ConversationWorkflowState;
}): JSX.Element | null {
	const [open, setOpen] = useState(false);
	const { run, completing, error, completeExternal } = state;
	if (run === null) {
		return null;
	}
	const total = run.steps.length;
	const stepNumber = currentStepNumber(run);
	const activeStep = run.steps[run.currentStepIndex] ?? null;
	const activeDetour =
		activeStep?.detours.find((detour) => detour.status === "active") ?? null;
	const waiting = activeStep !== null && isWaitingOnHuman(run, activeStep);
	const completed = run.status === "completed";
	const showEscapeHatch = canCompleteExternalStep(run);

	const suffix =
		activeDetour !== null
			? activeStep !== null && activeStep.round > 0
				? ` · ${activeDetour.name} r${activeStep.round}`
				: ` · ${activeDetour.name}`
			: activeStep !== null && activeStep.round > 0
				? ` · r${activeStep.round}`
				: "";

	const label = completed ? (
		<>
			<span className="font-medium">{workflowDisplayName(run)}</span>
			<span className="text-muted-foreground"> · Done</span>
		</>
	) : (
		<>
			<span className="font-medium tabular-nums">
				{stepNumber}/{total}
			</span>{" "}
			<span className="font-medium">
				{activeStep?.title ?? workflowDisplayName(run)}
			</span>
			{suffix !== "" && <span className="text-muted-foreground">{suffix}</span>}
		</>
	);

	return (
		<div className="shrink-0 px-3 pt-1">
			<ThreadBar
				Icon={completed ? CheckCircle2Icon : CircleDotIcon}
				iconTone={completed ? "success" : waiting ? "warning" : "neutral"}
				label={label}
				cta="Steps"
				aria-label={`Open workflow steps for ${workflowDisplayName(run)}`}
				onPress={() => setOpen(true)}
			/>
			<DialogPrimitive.Root open={open} onOpenChange={setOpen}>
				<DialogPrimitive.Portal>
					<DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/35 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
					<DialogPrimitive.Popup className="fixed inset-x-0 bottom-0 z-50 flex max-h-[82dvh] flex-col rounded-t-2xl border-t bg-background shadow-lg outline-none transition-transform duration-200 ease-out data-ending-style:translate-y-full data-starting-style:translate-y-full">
						<div className="flex justify-center pt-2.5 pb-1">
							<span aria-hidden className="h-1 w-9 rounded-full bg-border" />
						</div>
						<header className="flex items-center gap-2 border-b px-4 pt-1 pb-3">
							<DialogPrimitive.Title className="min-w-0 flex-1 truncate font-semibold text-base">
								{workflowDisplayName(run)}
							</DialogPrimitive.Title>
							<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
								{completed ? "Completed" : `Step ${stepNumber} of ${total}`}
							</span>
							{showEscapeHatch && (
								<ManualCompleteMenu
									disabled={completing}
									onComplete={() => void completeExternal()}
								/>
							)}
							<DialogPrimitive.Close
								aria-label="Close workflow steps"
								className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted"
							>
								<XIcon className="size-4" />
							</DialogPrimitive.Close>
						</header>
						<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
							<WorkflowStepTimeline run={run} compact />
							{error !== null && (
								<p
									role="alert"
									className="mt-3 text-destructive text-xs leading-snug"
								>
									{error}
								</p>
							)}
						</div>
					</DialogPrimitive.Popup>
				</DialogPrimitive.Portal>
			</DialogPrimitive.Root>
		</div>
	);
}

/**
 * Vertical timeline shared by the desktop right-rail `WidgetCard` and the
 * phone bottom sheet. Uses a uniform border on nested detour containers (no
 * colored side stripe).
 */
export function WorkflowStepTimeline({
	run,
	compact,
}: {
	run: WorkflowRun;
	compact: boolean;
}): JSX.Element {
	return (
		<ol
			aria-label={`${workflowDisplayName(run)} steps`}
			className="flex flex-col"
		>
			{run.steps.map((step, idx) => {
				const isLast = idx === run.steps.length - 1;
				const waiting = isWaitingOnHuman(run, step);
				const done = step.status === "done";
				const active = step.status === "active";

				return (
					<li key={step.id} className="relative flex gap-2.5">
						<div className="flex flex-col items-center">
							<span
								aria-hidden
								className={cn(
									"mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-medium tabular-nums",
									done &&
										"bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
									active &&
										waiting &&
										"border border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300",
									active &&
										!waiting &&
										"border border-foreground/30 bg-foreground/10 text-foreground",
									!done &&
										!active &&
										"border border-border bg-muted/40 text-muted-foreground",
								)}
							>
								{done ? <CheckIcon className="size-3" /> : step.index}
							</span>
							{!isLast && (
								<span aria-hidden className="my-1 w-px flex-1 bg-border/80" />
							)}
						</div>

						<div className={cn("min-w-0 flex-1", !isLast && "pb-3")}>
							<div className="flex flex-wrap items-center gap-1.5">
								<span
									className={cn(
										"text-[13px] leading-snug",
										done && "text-foreground",
										active && "font-medium text-foreground",
										!done && !active && "text-muted-foreground",
									)}
								>
									{step.title}
								</span>
								{waiting && (
									<span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 font-medium text-[11px] text-amber-800 leading-none dark:text-amber-300">
										{compact ? "You" : "Waiting on you"}
									</span>
								)}
							</div>

							{done && step.note !== null && (
								<p className="mt-0.5 truncate text-muted-foreground text-xs">
									{step.note}
								</p>
							)}

							{step.linkedTasks.length > 0 && (
								<div className="mt-1.5 flex flex-wrap gap-1">
									{step.linkedTasks.map((linked) => (
										<span
											key={linked.task}
											className="inline-flex max-w-full items-center truncate rounded-md border border-border/80 bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground"
										>
											{linked.label ?? linked.task}
										</span>
									))}
								</div>
							)}

							{step.detours.map((detour) => (
								<DetourBox key={detour.id} detour={detour} round={step.round} />
							))}

							{step.detours.length === 0 && step.rounds.length > 0 && (
								<div
									data-loop-rounds
									className="mt-2 rounded-md border border-border bg-muted/25 px-2.5 py-2"
								>
									<ul className="flex flex-col gap-1">
										{step.rounds.map((entry) => (
											<li
												key={entry.round}
												className="truncate text-muted-foreground text-xs"
											>
												✓ r{entry.round}: {entry.note}
											</li>
										))}
									</ul>
								</div>
							)}
						</div>
					</li>
				);
			})}
		</ol>
	);
}

/**
 * Nested detour container with a clean uniform border and subtle indentation
 * (deliberately no colored left border stripe).
 */
function DetourBox({
	detour,
	round,
}: {
	detour: WorkflowDetour;
	round: number;
}): JSX.Element {
	const meta =
		detour.status === "done"
			? "done"
			: round > 0
				? `round ${round}`
				: `${detour.currentStepIndex + 1}/${detour.steps.length}`;
	return (
		<div
			data-detour-box
			className="mt-2 rounded-md border border-border bg-muted/25 px-2.5 py-2"
		>
			<div className="flex items-center justify-between gap-2 text-xs">
				<span className="min-w-0 truncate font-medium text-foreground">
					↳ {detour.name}
				</span>
				<span className="shrink-0 text-muted-foreground tabular-nums">
					{meta}
				</span>
			</div>
			<ul className="mt-1.5 flex flex-col gap-1">
				{detour.steps.map((detourStep) => {
					const done = detourStep.status === "done";
					const active = detourStep.status === "active";
					return (
						<li
							key={detourStep.id}
							className={cn(
								"truncate text-xs",
								done && "text-muted-foreground",
								active && "font-medium text-foreground",
								!done && !active && "text-muted-foreground/80",
							)}
						>
							<span aria-hidden className="mr-1">
								{done ? "✓" : active ? "●" : "○"}
							</span>
							{detourStep.title}
							{done && detourStep.note !== null ? `: ${detourStep.note}` : ""}
						</li>
					);
				})}
			</ul>
		</div>
	);
}

/**
 * Quiet secondary overflow menu for manually marking an external off-repo step
 * done when the agent cannot verify it itself.
 */
function ManualCompleteMenu({
	disabled,
	onComplete,
}: {
	disabled: boolean;
	onComplete: () => void;
}): JSX.Element {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<button
						type="button"
						aria-label="Workflow step actions"
						disabled={disabled}
						className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
					>
						<MoreHorizontalIcon className="size-3.5" />
					</button>
				}
			/>
			<DropdownMenuContent align="end">
				<DropdownMenuItem disabled={disabled} onClick={onComplete}>
					Mark external step done
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
