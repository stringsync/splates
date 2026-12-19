import type {
	WorkflowRun,
	WorkflowStepDiff,
	WorkflowStepSpec,
} from "@splates/server/workflows/browser";
import { messageOf } from "core/error";
import { useDisposerEffect, useReactive } from "core/react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { type FormEvent, type JSX, useMemo, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import { Textarea } from "#web/components/ui/textarea.tsx";
import { cn } from "#web/lib/utils.ts";
import { useWide } from "./app-nav";
import type { ConversationFeed } from "./conversation-feed";
import { ReadFailed } from "./countdown";
import { DetailFeedSkeleton } from "./loading-skeleton";
import { Markdown } from "./markdown";
import { PageHeader, PageHeaderCta } from "./page-header";
import { PageSection } from "./page-section";
import { RouteTrail } from "./route-trail";
import { TopBar } from "./top-bar";
import { WorkflowDetailModel } from "./workflow-detail-model";
import {
	DEFAULT_WORKFLOWS_API,
	formatRelativeTime,
	formatRunSubtitle,
	isRunWaiting,
	launchWorkflowRun,
	pluralize,
	runConversationId,
	type WorkflowsApi,
} from "./workflows-format";

/**
 * Versioned workflow detail page (`#workflows/<name>`): horizontal version switcher,
 * step list with subtle diff markers vs the previous version, inline notes, and
 * separate standalone cards for paginated per-version live chats and past runs.
 */
export function WorkflowDetailView({
	name,
	feed,
	onBack,
	onOpen,
	api = DEFAULT_WORKFLOWS_API,
}: {
	name: string;
	feed: ConversationFeed | null;
	onBack: () => void;
	onOpen: (conversationId: string) => void;
	api?: WorkflowsApi;
}): JSX.Element {
	const wide = useWide();
	const model = useMemo(() => new WorkflowDetailModel(name, api), [name, api]);
	useDisposerEffect((disposer) => disposer.use(model.attach()), [model]);

	const state = useReactive(
		model,
		(current) => ({
			detail: current.detail,
			loading: current.loading,
			error: current.error,
			versions: current.versions,
			versionsCursor: current.versionsCursor,
			loadingMoreVersions: current.loadingMoreVersions,
			focusedVersion: current.focusedVersion,
			showDiff: current.showDiff,
			diff: current.diff,
			notes: current.notes,
			notesCursor: current.notesCursor,
			loadingMoreNotes: current.loadingMoreNotes,
			runs: current.runs,
			runsTotal: current.runsTotal,
			runsCursor: current.runsCursor,
			loadingMoreRuns: current.loadingMoreRuns,
			runCountsByVersion: current.runCountsByVersion,
		}),
		["changed"],
	);

	const [noteComposer, setNoteComposer] = useState<{
		open: boolean;
		body: string;
		saving: boolean;
		error: string | null;
	}>({ open: false, body: "", saving: false, error: null });
	const [startState, setStartState] = useState<{
		busy: boolean;
		error: string | null;
	}>({ busy: false, error: null });
	const [expandedSteps, setExpandedSteps] = useState<ReadonlySet<string>>(
		() => new Set(),
	);

	const toggleStepBody = (stepKey: string) => {
		setExpandedSteps((prev) => {
			const next = new Set(prev);
			if (next.has(stepKey)) {
				next.delete(stepKey);
			} else {
				next.add(stepKey);
			}
			return next;
		});
	};

	const activeVersion = useMemo(() => {
		if (state.focusedVersion === null) {
			return state.detail?.latestVersion ?? state.versions[0] ?? null;
		}
		return (
			state.versions.find((item) => item.version === state.focusedVersion) ??
			(state.detail?.latestVersion?.version === state.focusedVersion
				? state.detail.latestVersion
				: null)
		);
	}, [state.detail, state.versions, state.focusedVersion]);

	const diffByStepId = useMemo(() => {
		const map = new Map<string, WorkflowStepDiff>();
		if (state.diff !== null) {
			for (const entry of state.diff.steps) {
				map.set(entry.id, entry);
			}
		}
		return map;
	}, [state.diff]);

	const removedSteps = useMemo(
		() =>
			state.diff === null
				? []
				: state.diff.steps.filter((entry) => entry.status === "removed"),
		[state.diff],
	);

	const handleAddNote = async (event: FormEvent) => {
		event.preventDefault();
		const trimmed = noteComposer.body.trim();
		if (!trimmed) {
			setNoteComposer((prev) => ({
				...prev,
				error: "Write a note before saving.",
			}));
			return;
		}
		setNoteComposer((prev) => ({ ...prev, saving: true, error: null }));
		try {
			await model.addNote(trimmed);
			setNoteComposer({ open: false, body: "", saving: false, error: null });
		} catch (err) {
			setNoteComposer((prev) => ({
				...prev,
				saving: false,
				error: messageOf(err),
			}));
		}
	};

	const handleStart = async () => {
		if (startState.busy) {
			return;
		}
		setStartState({ busy: true, error: null });
		try {
			const { conversationId } = await launchWorkflowRun({
				feed,
				api,
				workflow: name,
			});
			if (conversationId !== null) {
				onOpen(conversationId);
			}
			void model.reload(false);
			setStartState({ busy: false, error: null });
		} catch (err) {
			setStartState({ busy: false, error: messageOf(err) });
		}
	};

	const breadcrumb = (
		<RouteTrail
			items={[{ label: "Workflows", onClick: onBack }, { label: name }]}
		/>
	);

	if (state.loading) {
		return (
			<>
				<TopBar
					title={breadcrumb}
					detail={
						wide ? (
							<span className="truncate font-mono text-xs">
								.agents/workflows/{name}
							</span>
						) : undefined
					}
					hero={false}
				/>
				<DetailFeedSkeleton label={`Loading ${name}`} />
			</>
		);
	}

	if (state.error !== null || state.detail === null) {
		return (
			<>
				<TopBar title={breadcrumb} hero={false} />
				<ReadFailed
					error={state.error ?? `Workflow '${name}' was not found.`}
					onRetry={() => {
						void model.reload(true);
					}}
				/>
			</>
		);
	}

	const latestVersionNum = state.detail.summary.latestVersion;
	const currentNum = activeVersion?.version ?? latestVersionNum;
	const isCurrentVersion = currentNum === latestVersionNum;
	const headerDescription = isCurrentVersion
		? state.detail.summary.description ||
			[
				pluralize(
					activeVersion?.steps.length ?? state.detail.summary.stepCount,
					"step",
				),
				state.detail.summary.group,
			]
				.filter(Boolean)
				.join(" · ")
		: `Viewing v${currentNum}${activeVersion ? ` (${formatRelativeTime(activeVersion.createdAt)})` : ""}`;

	return (
		<>
			<TopBar
				title={breadcrumb}
				detail={
					wide ? (
						<span className="truncate font-mono text-xs">
							.agents/workflows/{name}
						</span>
					) : undefined
				}
				hero={false}
			/>

			<PageHeader
				title={name}
				description={headerDescription}
				primaryAction={
					<PageHeaderCta onClick={handleStart} disabled={startState.busy}>
						{startState.busy
							? "Starting…"
							: latestVersionNum > 0
								? `Start v${latestVersionNum}`
								: "Start"}
					</PageHeaderCta>
				}
			>
				{startState.error !== null && (
					<p role="alert" className="text-destructive text-xs">
						{startState.error}
					</p>
				)}

				{state.versions.length > 0 && (
					<div
						data-slot="workflow-version-bar"
						className="flex min-w-0 flex-wrap items-center justify-between gap-2 pt-0.5"
					>
						<div
							role="tablist"
							aria-label="Workflow versions"
							className="flex min-w-0 flex-wrap items-center gap-1.5"
						>
							{state.versions.map((ver) => {
								const selected = ver.version === currentNum;
								const isLatest = ver.version === latestVersionNum;
								const knownRuns = state.runCountsByVersion[ver.version];
								return (
									<button
										key={ver.version}
										type="button"
										role="tab"
										aria-selected={selected}
										data-version={ver.version}
										onClick={() => model.focusVersion(ver.version)}
										className={cn(
											"inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 font-medium text-xs outline-none transition-none focus-visible:ring-2 focus-visible:ring-ring",
											selected
												? "bg-primary text-primary-foreground"
												: "border bg-card text-muted-foreground hover:bg-surface-hover hover:text-foreground",
										)}
									>
										<span>
											v{ver.version}
											{isLatest ? " · Current" : ""}
										</span>
										{knownRuns !== undefined && (
											<span
												className={cn(
													"font-normal tabular-nums",
													selected
														? "text-primary-foreground/75"
														: "text-muted-foreground",
												)}
											>
												{pluralize(knownRuns, "run")}
											</span>
										)}
									</button>
								);
							})}
							{state.versionsCursor !== null && (
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => void model.loadMoreVersions()}
									disabled={state.loadingMoreVersions}
									className="h-8 text-xs"
								>
									{state.loadingMoreVersions ? "Loading…" : "Older versions"}
								</Button>
							)}
						</div>

						{currentNum > 1 && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								aria-pressed={state.showDiff}
								onClick={() => model.toggleDiff()}
								className="h-8 shrink-0 text-xs"
							>
								Diff v{currentNum - 1} → v{currentNum}
							</Button>
						)}
					</div>
				)}
			</PageHeader>

			{activeVersion !== null && (
				<PageSection
					title={`Steps in v${currentNum}`}
					aside={
						state.diff !== null && state.diff.changedCount > 0
							? `${state.diff.changedCount} changed from v${state.diff.fromVersion}`
							: undefined
					}
				>
					<Card className="gap-0 py-0">
						<ol className="divide-y divide-border/60">
							{activeVersion.steps.map((step) => {
								const stepDiff = diffByStepId.get(step.id);
								const isChanged =
									stepDiff?.status === "changed" ||
									stepDiff?.status === "added";
								const bodyText = stepInstructionBody(step);
								const hasDetails = bodyText !== "" || step.file !== null;
								const stepKey = `${currentNum}:${step.id}`;
								const expanded = hasDetails && expandedSteps.has(stepKey);
								const rowContent = (
									<>
										<span className="w-5 shrink-0 pt-0.5 text-muted-foreground text-xs tabular-nums">
											{step.index}
										</span>
										<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
											<span className="min-w-0 font-medium text-foreground">
												{step.title}
											</span>
											{step.markers.map((marker) => (
												<span
													key={marker}
													className="rounded-md bg-muted px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground"
												>
													{marker}
												</span>
											))}
											{stepDiff?.status === "changed" && (
												<span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-medium text-[11px] text-emerald-700 dark:text-emerald-300">
													updated
												</span>
											)}
											{stepDiff?.status === "added" && (
												<span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-medium text-[11px] text-emerald-700 dark:text-emerald-300">
													added
												</span>
											)}
											{state.showDiff &&
												stepDiff !== undefined &&
												stepDiff.status === "changed" && (
													<span className="text-muted-foreground text-xs">
														{[
															stepDiff.bodyChanged && "instructions edited",
															stepDiff.markersChanged && "markers changed",
														]
															.filter(Boolean)
															.join(" · ")}
													</span>
												)}
										</div>
										{hasDetails && (
											<ChevronRightIcon
												aria-hidden
												className={cn(
													"mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform",
													expanded && "rotate-90",
												)}
											/>
										)}
									</>
								);
								return (
									<li
										key={step.id}
										data-step-status={stepDiff?.status ?? "unchanged"}
										className={cn(
											"min-w-0 text-sm",
											isChanged &&
												"bg-emerald-500/[0.08] dark:bg-emerald-500/[0.12]",
										)}
									>
										{hasDetails ? (
											<button
												type="button"
												aria-expanded={expanded}
												onClick={() => toggleStepBody(stepKey)}
												className="interactive-surface flex w-full min-w-0 items-start gap-3 px-4 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
											>
												{rowContent}
											</button>
										) : (
											<div className="flex min-w-0 items-start gap-3 px-4 py-2.5">
												{rowContent}
											</div>
										)}
										{expanded && (
											<div
												data-step-body={step.id}
												className="border-t border-border/40 bg-muted/20 px-4 py-3 pl-12 text-foreground/90 text-xs leading-relaxed"
											>
												{step.file !== null && (
													<p className="mb-2 font-mono text-[11px] text-muted-foreground">
														{step.file}
													</p>
												)}
												{bodyText !== "" && (
													<Markdown
														text={bodyText}
														className="text-xs leading-relaxed"
													/>
												)}
											</div>
										)}
									</li>
								);
							})}
							{state.showDiff &&
								removedSteps.map((entry) => (
									<li
										key={`removed-${entry.id}`}
										data-step-status="removed"
										className="flex min-w-0 items-start gap-3 bg-muted/40 px-4 py-2.5 text-muted-foreground text-sm"
									>
										<span className="w-5 shrink-0 pt-0.5 text-xs tabular-nums">
											-
										</span>
										<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
											<span className="line-through">{entry.title}</span>
											<span className="rounded-md bg-muted px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground">
												removed
											</span>
										</div>
									</li>
								))}
						</ol>
					</Card>
				</PageSection>
			)}

			<PageSection
				title={`Notes on v${currentNum}`}
				aside={
					<button
						type="button"
						onClick={() =>
							setNoteComposer((prev) => ({
								...prev,
								open: !prev.open,
								error: null,
							}))
						}
						className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-muted-foreground text-xs hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						<PlusIcon className="size-3" />
						Add note
					</button>
				}
			>
				{noteComposer.open && (
					<Card className="gap-3 p-4">
						<form onSubmit={handleAddNote} className="flex flex-col gap-3">
							<Textarea
								autoFocus
								rows={3}
								aria-label={`Note for v${currentNum}`}
								placeholder={`Record what changed or what worked on v${currentNum}…`}
								value={noteComposer.body}
								onChange={(event) =>
									setNoteComposer((prev) => ({
										...prev,
										body: event.target.value,
									}))
								}
							/>
							{noteComposer.error !== null && (
								<p role="alert" className="text-destructive text-xs">
									{noteComposer.error}
								</p>
							)}
							<div className="flex items-center justify-end gap-2">
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() =>
										setNoteComposer((prev) => ({
											...prev,
											open: false,
											error: null,
										}))
									}
									disabled={noteComposer.saving}
								>
									Cancel
								</Button>
								<Button type="submit" size="sm" disabled={noteComposer.saving}>
									{noteComposer.saving ? "Saving…" : "Save note"}
								</Button>
							</div>
						</form>
					</Card>
				)}

				{state.notes.length === 0 && !noteComposer.open ? (
					<p className="text-muted-foreground text-sm">
						No notes on v{currentNum} yet.
					</p>
				) : (
					<div className="flex flex-col gap-2.5">
						{state.notes.map((note) => (
							<Card key={note.id} className="gap-1.5 px-4 py-3">
								<p className="whitespace-pre-wrap text-foreground text-sm leading-relaxed">
									{note.body}
								</p>
								<p className="text-muted-foreground text-xs">
									{[
										`Added ${formatRelativeTime(note.createdAt)}`,
										note.author,
										note.runId ? `from ${note.runId}` : null,
									]
										.filter(Boolean)
										.join(" · ")}
								</p>
							</Card>
						))}
						{state.notesCursor !== null && (
							<div>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => void model.loadMoreNotes()}
									disabled={state.loadingMoreNotes}
								>
									{state.loadingMoreNotes ? "Loading…" : "Load older notes"}
								</Button>
							</div>
						)}
					</div>
				)}
			</PageSection>

			<PageSection
				title={`Chats & runs on v${currentNum}`}
				aside={state.runsTotal}
			>
				{state.runs.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						No runs on v{currentNum} yet.
					</p>
				) : (
					<div className="flex flex-col gap-2.5">
						{state.runs.map((run) => (
							<WorkflowRunCard key={run.id} run={run} onOpen={onOpen} />
						))}
						{state.runsCursor !== null && (
							<div>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => void model.loadMoreRuns()}
									disabled={state.loadingMoreRuns}
								>
									{state.loadingMoreRuns ? "Loading…" : "Load more runs"}
								</Button>
							</div>
						)}
					</div>
				)}
			</PageSection>
		</>
	);
}

/** Returns the markdown instruction body beyond the step title, or empty when none exists. */
function stepInstructionBody(step: WorkflowStepSpec): string {
	const trimmed = step.body.trim();
	if (trimmed === "") {
		return "";
	}
	if (step.file === null) {
		const title = step.title.trim();
		if (trimmed === title) {
			return "";
		}
		if (trimmed.startsWith(`${title}\n`)) {
			return trimmed.slice(title.length).trim();
		}
	}
	return trimmed;
}

/** Standalone card for one workflow run inside a focused version view. */
function WorkflowRunCard({
	run,
	onOpen,
}: {
	run: WorkflowRun;
	onOpen: (conversationId: string) => void;
}): JSX.Element {
	const conversationId = runConversationId(run);
	const waiting = isRunWaiting(run);
	const dotClass = waiting
		? "bg-amber-500"
		: run.status === "active"
			? "bg-emerald-500"
			: "bg-muted-foreground/40";
	const content = (
		<div className="flex min-w-0 items-center gap-3 px-4 py-3">
			<span
				aria-hidden
				className={cn("size-2 shrink-0 rounded-full", dotClass)}
			/>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
				<span className="truncate font-medium text-foreground text-sm">
					{run.title}
				</span>
				<span className="truncate text-muted-foreground text-xs">
					{formatRunSubtitle(run)}
				</span>
				{run.status === "paused" && run.pauseReason?.trim() && (
					<span className="truncate text-amber-700 text-xs dark:text-amber-300/90">
						{run.pauseReason.trim()}
					</span>
				)}
			</div>
			{conversationId !== null && (
				<ChevronRightIcon
					aria-hidden
					className="size-4 shrink-0 text-muted-foreground"
				/>
			)}
		</div>
	);
	if (conversationId !== null) {
		return (
			<Card data-run-card={run.id} className="interactive-surface gap-0 py-0">
				<button
					type="button"
					onClick={() => onOpen(conversationId)}
					className="w-full text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>
					{content}
				</button>
			</Card>
		);
	}
	return (
		<Card data-run-card={run.id} className="gap-0 py-0">
			{content}
		</Card>
	);
}
