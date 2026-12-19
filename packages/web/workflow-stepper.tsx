import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type {
	WorkflowDetour,
	WorkflowRun,
	WorkflowRunStep,
} from "@splates/server/workflows/browser";
import { messageOf } from "core/error";
import {
	ArrowUpRightIcon,
	CheckCircle2Icon,
	CheckIcon,
	CircleDotIcon,
	CircleSlashIcon,
	ListChecksIcon,
	MoreHorizontalIcon,
	XIcon,
} from "lucide-react";
import { type JSX, useCallback, useContext, useEffect, useState } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { cn } from "#web/lib/utils.ts";
import { completeWorkflowStep, listRuns } from "./api";
import { Board, type BoardContext } from "./board";
import { ThreadBar } from "./thread-bar";
import { WidgetCard } from "./widget-card";
import { WORKFLOW_BUS } from "./workflow-bus";
import { workflowAddress } from "./workflows-format";

/** Live workflow run state and manual external-step escape hatch for a conversation. */
export interface ConversationWorkflowState {
	run: WorkflowRun | null;
	completing: boolean;
	error: string | null;
	completeExternal: (note?: string) => Promise<void>;
}

/**
 * Loads the most recent workflow run attached to `conversationId` (falling back
 * to `task` after conversation handoffs) and keeps it updated from the
 * project's `/events` SSE stream via `WORKFLOW_BUS`.
 */
export function useConversationWorkflowRun(
	conversationId: string,
	active = true,
	task: string | null = null,
	fetchRuns: typeof listRuns = listRuns,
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
			const page = await fetchRuns({ conversationId, limit: 1 });
			const direct = page.items[0] ?? null;
			if (direct !== null || task === null) {
				setRun(direct);
				return;
			}
			const byTask = await fetchRuns({ task, limit: 1 });
			setRun(byTask.items[0] ?? null);
		} catch {
			// Leave the last known state intact on transient read failures.
		}
	}, [active, conversationId, fetchRuns, task]);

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
					(event.conversationId === conversationId ||
						(task !== null && event.task === task) ||
						event.runId === run?.id))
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
	}, [active, conversationId, load, run?.id, task]);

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

type ActiveStepState = "none" | "paused" | "running" | "waiting" | "active";

/** Resolves the visual status of `step` within `run`. */
function activeStepState(
	run: WorkflowRun,
	step: WorkflowRunStep,
	running: boolean,
): ActiveStepState {
	if (
		run.status === "completed" ||
		run.status === "cancelled" ||
		step.status !== "active"
	) {
		return "none";
	}
	if (run.status === "paused") {
		return "paused";
	}
	if (running) {
		return "running";
	}
	if (step.markers.includes("external") || step.markers.includes("user")) {
		return "waiting";
	}
	return "active";
}

/** Active round number for a loop step (including Round 1 before any round finishes). */
function activeLoopRound(step: WorkflowRunStep): number {
	if (step.round > 0) {
		return step.round;
	}
	if (step.markers.includes("loop")) {
		return 1;
	}
	return 0;
}

/** Display name for a workflow run (template slug or one-off title). */
function workflowDisplayName(run: WorkflowRun): string {
	return run.workflow ?? run.title;
}

/** Custom run title when distinct from the workflow template name. */
function workflowCustomTitle(run: WorkflowRun): string | null {
	if (run.workflow === null) {
		return null;
	}
	const trimmed = run.title.trim();
	return trimmed !== "" && trimmed !== run.workflow.trim() ? trimmed : null;
}

/** 1-based current step number clamped to `run.steps.length`. */
function currentStepNumber(run: WorkflowRun): number {
	if (run.steps.length === 0) {
		return 0;
	}
	return Math.min(run.currentStepIndex + 1, run.steps.length);
}

/** Resolves a linked task chip to an action that opens the task or todo when known. */
function resolveLinkedTask(
	linked: WorkflowRunStep["linkedTasks"][number],
	board: BoardContext,
): (() => void) | null {
	if (!board.linked) {
		return null;
	}
	if (board.tasks.includes(linked.task)) {
		return () => board.openTask(linked.task);
	}
	const byTaken = board.todos.find((todo) => todo.takenBy === linked.task);
	if (byTaken !== undefined) {
		return () => board.open(byTaken.id);
	}
	const idMatch = /#(\d+)/.exec(linked.label ?? linked.task);
	if (idMatch !== null) {
		const id = Number(idMatch[1]);
		if (board.todos.some((todo) => todo.id === id)) {
			return () => board.open(id);
		}
	}
	return null;
}

/**
 * Desktop right-rail `WidgetCard` displaying the conversation's live workflow
 * stepper alongside Artifacts and Rigs.
 */
export function WorkflowStepperCard({
	state,
	running = false,
}: {
	state: ConversationWorkflowState;
	running?: boolean;
}): JSX.Element | null {
	const { run, completing, error, completeExternal } = state;
	if (run === null) {
		return null;
	}
	const total = run.steps.length;
	const progress =
		run.status === "completed"
			? "Done"
			: run.status === "cancelled"
				? "Cancelled"
				: `${currentStepNumber(run)} / ${total}`;
	const showEscapeHatch = canCompleteExternalStep(run);
	const customTitle = workflowCustomTitle(run);
	const displayName = workflowDisplayName(run);

	return (
		<WidgetCard
			label="workflow"
			Icon={ListChecksIcon}
			title={
				run.workflow !== null ? (
					<a
						href={workflowAddress(run.workflow)}
						className="outline-none hover:underline focus-visible:underline"
					>
						{displayName}
					</a>
				) : (
					displayName
				)
			}
			aside={
				<span className="inline-flex items-center gap-1.5 tabular-nums">
					{run.version > 0 && (
						<span className="rounded bg-muted px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground leading-none">
							v{run.version}
						</span>
					)}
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
			{customTitle !== null && (
				<p
					title={customTitle}
					className="truncate px-3 pb-1 text-muted-foreground text-xs"
				>
					{customTitle}
				</p>
			)}
			<div className="px-3 pt-1 pb-2">
				<WorkflowStepTimeline run={run} compact={false} running={running} />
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
 * Single-line `ThreadBar` for a live workflow run. In `"sheet"` mode (phone),
 * opens the vertical workflow timeline in a bottom sheet and allows dismissing
 * a completed run; in `"inline"` mode (desktop with docked Widgets closed),
 * expands an attached inline tray directly inside `ThreadBar`.
 */
export function WorkflowStepperBar({
	state,
	mode = "sheet",
	running = false,
	className,
}: {
	state: ConversationWorkflowState;
	mode?: "sheet" | "inline";
	running?: boolean;
	className?: string;
}): JSX.Element | null {
	const [open, setOpen] = useState(false);
	const [dismissedRunId, setDismissedRunId] = useState<string | null>(null);
	const { run, completing, error, completeExternal } = state;
	if (run === null) {
		return null;
	}
	const completed = run.status === "completed";
	const cancelled = run.status === "cancelled";
	if (mode === "sheet" && completed && dismissedRunId === run.id) {
		return null;
	}

	const total = run.steps.length;
	const stepNumber = currentStepNumber(run);
	const activeStep = run.steps[run.currentStepIndex] ?? null;
	const activeDetour =
		activeStep?.detours.find((detour) => detour.status === "active") ?? null;
	const stepState =
		activeStep !== null
			? activeStepState(run, activeStep, running)
			: ("none" as const);
	const activeRound = activeStep !== null ? activeLoopRound(activeStep) : 0;
	const showEscapeHatch = canCompleteExternalStep(run);
	const displayName = workflowDisplayName(run);
	const customTitle = workflowCustomTitle(run);

	const detourChip =
		!completed && !cancelled
			? activeDetour !== null
				? activeRound > 0
					? `↳ ${activeDetour.name} r${activeRound}`
					: `↳ ${activeDetour.name}`
				: activeRound > 0
					? `r${activeRound}`
					: null
			: null;

	const statusPill =
		stepState === "paused"
			? {
					text: "Paused",
					tone: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
				}
			: stepState === "running"
				? {
						text: "Running",
						tone: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
					}
				: stepState === "waiting"
					? {
							text: "Waiting",
							tone: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
						}
					: null;

	const showStatusPill =
		statusPill !== null && (mode === "inline" || detourChip === null);

	const iconTone = completed
		? "success"
		: cancelled
			? "neutral"
			: stepState === "paused" || stepState === "waiting"
				? "warning"
				: stepState === "running"
					? "info"
					: "neutral";

	const label = completed ? (
		<span className="flex min-w-0 items-center gap-1.5">
			<span className="min-w-0 flex-1 truncate">
				<span className="font-medium">{displayName}</span>
				<span className="text-muted-foreground"> · Done</span>
			</span>
		</span>
	) : cancelled ? (
		<span className="flex min-w-0 items-center gap-1.5">
			<span className="min-w-0 flex-1 truncate">
				<span className="font-medium">{displayName}</span>
				<span className="text-muted-foreground"> · Cancelled</span>
			</span>
		</span>
	) : (
		<span className="flex min-w-0 items-center gap-2">
			<span className="min-w-0 flex-1 truncate">
				<span className="font-medium tabular-nums">
					{stepNumber}/{total}
				</span>{" "}
				<span className="font-medium">{activeStep?.title ?? displayName}</span>
			</span>
			{detourChip !== null && (
				<span
					data-workflow-chip
					className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground leading-none tabular-nums"
				>
					{detourChip}
				</span>
			)}
			{showStatusPill && (
				<span
					data-workflow-status-pill
					className={cn(
						"shrink-0 rounded-full px-1.5 py-0.5 font-medium text-[11px] leading-none",
						statusPill.tone,
					)}
				>
					{statusPill.text}
				</span>
			)}
		</span>
	);

	if (mode === "inline") {
		return (
			<div className={cn("min-w-0", className)}>
				<ThreadBar
					Icon={
						completed
							? CheckCircle2Icon
							: cancelled
								? CircleSlashIcon
								: CircleDotIcon
					}
					iconTone={iconTone}
					label={label}
					cta={open ? "Hide" : "Steps"}
					ctaKind="toggle"
					expanded={open}
					aria-label={
						open
							? `Hide workflow steps for ${displayName}`
							: `Open workflow steps for ${displayName}`
					}
					onPress={() => setOpen((was) => !was)}
				>
					<div className="max-h-[45dvh] overflow-y-auto px-4 pt-2.5 pb-3">
						<div className="mb-2 flex items-center justify-between gap-2 text-xs">
							<div className="flex min-w-0 items-center gap-1.5">
								{run.workflow !== null ? (
									<a
										href={workflowAddress(run.workflow)}
										className="min-w-0 truncate font-medium text-foreground outline-none hover:underline focus-visible:underline"
									>
										{displayName}
									</a>
								) : (
									<span className="min-w-0 truncate font-medium text-foreground">
										{displayName}
									</span>
								)}
								{run.version > 0 && (
									<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground leading-none tabular-nums">
										v{run.version}
									</span>
								)}
								{customTitle !== null && (
									<span className="min-w-0 truncate text-muted-foreground">
										· {customTitle}
									</span>
								)}
							</div>
							{showEscapeHatch && (
								<ManualCompleteMenu
									disabled={completing}
									onComplete={() => void completeExternal()}
								/>
							)}
						</div>
						<WorkflowStepTimeline run={run} compact={false} running={running} />
						{error !== null && (
							<p
								role="alert"
								className="mt-2 text-destructive text-xs leading-snug"
							>
								{error}
							</p>
						)}
					</div>
				</ThreadBar>
			</div>
		);
	}

	return (
		<div className={cn("min-w-0", className)}>
			<div className="flex min-w-0 items-center gap-1.5">
				<ThreadBar
					Icon={
						completed
							? CheckCircle2Icon
							: cancelled
								? CircleSlashIcon
								: CircleDotIcon
					}
					iconTone={iconTone}
					label={label}
					cta="Steps"
					aria-label={`Open workflow steps for ${displayName}`}
					onPress={() => setOpen(true)}
					className="min-w-0 flex-1"
				/>
				{completed && (
					<button
						type="button"
						aria-label={`Dismiss completed workflow ${displayName}`}
						onClick={() => setDismissedRunId(run.id)}
						className="flex size-11 shrink-0 items-center justify-center rounded-xl border bg-card text-muted-foreground shadow-xs transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40 active:bg-muted/60"
					>
						<XIcon className="size-4" />
					</button>
				)}
			</div>
			<DialogPrimitive.Root open={open} onOpenChange={setOpen}>
				<DialogPrimitive.Portal>
					<DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/35 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
					<DialogPrimitive.Popup className="fixed inset-x-0 bottom-0 z-50 flex max-h-[82dvh] flex-col rounded-t-2xl border-t bg-background shadow-lg outline-none transition-transform duration-200 ease-out data-ending-style:translate-y-full data-starting-style:translate-y-full">
						<div className="flex justify-center pt-2.5 pb-1">
							<span aria-hidden className="h-1 w-9 rounded-full bg-border" />
						</div>
						<header className="flex items-center gap-2 border-b px-4 pt-1 pb-3">
							<div className="min-w-0 flex-1">
								<DialogPrimitive.Title className="truncate font-semibold text-base">
									{run.workflow !== null ? (
										<a
											href={workflowAddress(run.workflow)}
											onClick={() => setOpen(false)}
											className="outline-none hover:underline focus-visible:underline"
										>
											{displayName}
										</a>
									) : (
										displayName
									)}
								</DialogPrimitive.Title>
								{customTitle !== null && (
									<p className="truncate text-muted-foreground text-xs">
										{customTitle}
									</p>
								)}
							</div>
							{run.version > 0 && (
								<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground leading-none tabular-nums">
									v{run.version}
								</span>
							)}
							<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
								{completed
									? "Completed"
									: cancelled
										? "Cancelled"
										: `Step ${stepNumber} of ${total}`}
							</span>
							{showEscapeHatch && (
								<ManualCompleteMenu
									disabled={completing}
									onComplete={() => void completeExternal()}
									touch
								/>
							)}
							<DialogPrimitive.Close
								aria-label="Close workflow steps"
								className="flex size-11 shrink-0 items-center justify-center rounded-full border border-border/80 text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted"
							>
								<XIcon className="size-4" />
							</DialogPrimitive.Close>
						</header>
						<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
							<WorkflowStepTimeline run={run} compact running={running} />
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
 * Vertical timeline shared by the desktop inline tray, right-rail `WidgetCard`,
 * and phone bottom sheet. Uses a uniform border on nested detour containers (no
 * colored side stripe) and click-to-expand inline disclosure for full notes and
 * step instructions.
 */
export function WorkflowStepTimeline({
	run,
	compact,
	running = false,
}: {
	run: WorkflowRun;
	compact: boolean;
	running?: boolean;
}): JSX.Element {
	const board = useContext(Board);
	const [expandedSteps, setExpandedSteps] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const toggleStep = useCallback((id: string) => {
		setExpandedSteps((was) => {
			const next = new Set(was);
			if (next.has(id)) {
				next.delete(id);
			} else {
				next.add(id);
			}
			return next;
		});
	}, []);
	const pauseReason =
		run.status === "paused" &&
		run.pauseReason !== null &&
		run.pauseReason.trim() !== ""
			? run.pauseReason.trim()
			: null;

	return (
		<div>
			{pauseReason !== null && (
				<div
					role="status"
					data-pause-reason
					className="mb-2.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-amber-900 text-xs leading-snug dark:text-amber-200"
				>
					<span className="font-medium">Paused:</span> {pauseReason}
				</div>
			)}
			<ol
				aria-label={`${workflowDisplayName(run)} steps`}
				className="flex flex-col"
			>
				{run.steps.map((step, idx) => {
					const isLast = idx === run.steps.length - 1;
					const state = activeStepState(run, step, running);
					const done = step.status === "done";
					const active = state !== "none";
					const expanded = expandedSteps.has(step.id);
					const activeRound = active ? activeLoopRound(step) : 0;
					const showActiveRoundLine =
						active &&
						activeRound > 0 &&
						!step.rounds.some((entry) => entry.round === activeRound);

					return (
						<li key={step.id} className="relative flex gap-2.5">
							<div className="flex flex-col items-center">
								<span
									aria-hidden
									className={cn(
										"mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full font-medium text-[11px] tabular-nums",
										done &&
											"bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
										(state === "paused" || state === "waiting") &&
											"border border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300",
										(state === "running" || state === "active") &&
											"border border-foreground/45 bg-foreground/10 text-foreground",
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
								<button
									type="button"
									aria-expanded={expanded}
									onClick={() => toggleStep(step.id)}
									className="-mx-1 -my-0.5 flex w-[calc(100%+0.5rem)] cursor-pointer flex-wrap items-center gap-1.5 rounded-md px-1 py-0.5 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40"
								>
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
									{state === "paused" && (
										<span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 font-medium text-[11px] text-amber-800 leading-none dark:text-amber-300">
											Paused
										</span>
									)}
									{state === "running" && (
										<span className="rounded-full bg-blue-500/15 px-1.5 py-0.5 font-medium text-[11px] text-blue-700 leading-none dark:text-blue-300">
											Running
										</span>
									)}
									{state === "waiting" && (
										<span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 font-medium text-[11px] text-amber-800 leading-none dark:text-amber-300">
											{compact ? "You" : "Waiting on you"}
										</span>
									)}
								</button>

								{activeRound > 0 && (
									<div className="mt-1">
										<span
											data-loop-round-pill
											className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 font-medium text-[11px] text-muted-foreground leading-none tabular-nums"
										>
											Round {activeRound}
										</span>
									</div>
								)}

								{step.note !== null && (done || expanded) && (
									<p
										className={cn(
											"mt-0.5 text-muted-foreground text-xs",
											expanded
												? "whitespace-pre-wrap break-words leading-relaxed"
												: "truncate",
										)}
									>
										{step.note}
									</p>
								)}

								{step.linkedTasks.length > 0 && (
									<div className="mt-1.5 flex flex-wrap gap-1">
										{step.linkedTasks.map((linked) => {
											const openLinked = resolveLinkedTask(linked, board);
											const label = linked.label ?? linked.task;
											if (openLinked !== null) {
												return (
													<button
														key={linked.task}
														type="button"
														onClick={(event) => {
															event.stopPropagation();
															openLinked();
														}}
														className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-muted/40 px-2 py-0.5 text-[11px] text-foreground/85 outline-none transition-colors hover:border-foreground/30 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
													>
														<span className="min-w-0 truncate">{label}</span>
														<ArrowUpRightIcon
															aria-hidden
															className="size-3 shrink-0 opacity-70"
														/>
													</button>
												);
											}
											return (
												<span
													key={linked.task}
													className="inline-flex max-w-full items-center truncate rounded-md border border-border/80 bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground"
												>
													{label}
												</span>
											);
										})}
									</div>
								)}

								{step.detours.map((detour) => (
									<DetourBox
										key={detour.id}
										detour={detour}
										round={step.round}
										expanded={expanded}
									/>
								))}

								{step.detours.length === 0 &&
									(step.rounds.length > 0 || showActiveRoundLine) &&
									step.rounds.length > 0 && (
										<div
											data-loop-rounds
											className="mt-2 rounded-md border border-border bg-muted/25 px-2.5 py-2"
										>
											<ul className="flex flex-col gap-1">
												{step.rounds.map((entry) => (
													<li
														key={entry.round}
														className={cn(
															"text-muted-foreground text-xs",
															expanded
																? "whitespace-pre-wrap break-words leading-snug"
																: "truncate",
														)}
													>
														✓ r{entry.round}: {entry.note}
													</li>
												))}
												{showActiveRoundLine && (
													<li
														data-active-round
														className="font-medium text-foreground text-xs"
													>
														<span aria-hidden className="mr-1">
															●
														</span>
														r{activeRound}:{" "}
														{running ? "iterating…" : "in progress"}
													</li>
												)}
											</ul>
										</div>
									)}

								{expanded && step.body.trim() !== "" && (
									<div
										data-step-instructions
										className="mt-2 whitespace-pre-wrap break-words rounded-md border border-border bg-muted/25 px-2.5 py-2 text-foreground/90 text-xs leading-relaxed"
									>
										<span className="font-medium text-foreground">
											Instructions:{" "}
										</span>
										{step.body}
									</div>
								)}
							</div>
						</li>
					);
				})}
			</ol>
		</div>
	);
}

/**
 * Nested detour container with a clean uniform border and subtle indentation
 * (deliberately no colored left border stripe).
 */
function DetourBox({
	detour,
	round,
	expanded,
}: {
	detour: WorkflowDetour;
	round: number;
	expanded: boolean;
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
								"text-xs",
								expanded
									? "whitespace-pre-wrap break-words leading-snug"
									: "truncate",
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
	touch = false,
}: {
	disabled: boolean;
	onComplete: () => void;
	touch?: boolean;
}): JSX.Element {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<button
						type="button"
						aria-label="Workflow step actions"
						disabled={disabled}
						className={cn(
							"inline-flex shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50",
							touch
								? "size-11 rounded-full border border-border/80 hover:bg-muted"
								: "size-6 rounded-md",
						)}
					>
						<MoreHorizontalIcon className={touch ? "size-4" : "size-3.5"} />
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
