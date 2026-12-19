import type {
	WorkflowRun,
	WorkflowSummary,
} from "@splates/server/workflows/browser";
import { useDisposerEffect, useReactive } from "core/react";
import { ChevronRightIcon } from "lucide-react";
import { type JSX, useEffect, useMemo, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import { cn } from "#web/lib/utils.ts";
import { useWide } from "./app-nav";
import type { ConversationFeed } from "./conversation-feed";
import { ReadFailed } from "./countdown";
import { CardGridSkeleton } from "./loading-skeleton";
import { PageHeaderCta } from "./page-header";
import { PageSection } from "./page-section";
import { FilterPill, FilterPills } from "./page-tabs";
import { TopBar } from "./top-bar";
import { WorkflowDetailView } from "./workflow-detail";
import { NewWorkflowRunDialog, PromoteRunDialog } from "./workflows-dialogs";
import {
	DEFAULT_WORKFLOWS_API,
	formatRelativeTime,
	formatRunProgress,
	groupWorkflows,
	isRunWaiting,
	pluralize,
	runChatCount,
	runConversationId,
	runStatusLabel,
	type WorkflowsApi,
	workflowAddress,
	workflowNameIn,
} from "./workflows-format";
import { WorkflowsIndexModel } from "./workflows-index-model";

/**
 * Top-level Workflows playbook page (`#workflows` and `#workflows/<name>`).
 * Shows grouped standalone workflow cards, a paginated `One-offs (v0 experiments)`
 * section with `Promote`, and drills into the versioned detail view.
 */
export function WorkflowsPage({
	feed,
	onOpen,
	api = DEFAULT_WORKFLOWS_API,
}: {
	feed: ConversationFeed | null;
	onOpen: (conversationId: string) => void;
	api?: WorkflowsApi;
}): JSX.Element {
	const selectedName = useWorkflowAddress();
	if (selectedName !== null) {
		return (
			<WorkflowDetailView
				name={selectedName}
				feed={feed}
				api={api}
				onBack={() => {
					location.hash = "#workflows";
				}}
				onOpen={onOpen}
			/>
		);
	}
	return <WorkflowsIndexView feed={feed} onOpen={onOpen} api={api} />;
}

function WorkflowsIndexView({
	feed,
	onOpen,
	api,
}: {
	feed: ConversationFeed | null;
	onOpen: (conversationId: string) => void;
	api: WorkflowsApi;
}): JSX.Element {
	const wide = useWide();
	const model = useMemo(() => new WorkflowsIndexModel(api), [api]);
	useDisposerEffect((disposer) => disposer.use(model.attach()), [model]);

	const state = useReactive(
		model,
		(current) => ({
			tab: current.tab,
			loading: current.loading,
			error: current.error,
			templates: current.templates,
			templatesTotal: current.templatesTotal,
			templatesCursor: current.templatesCursor,
			loadingMoreTemplates: current.loadingMoreTemplates,
			liveRuns: current.liveRuns,
			liveTotal: current.liveTotal,
			liveCursor: current.liveCursor,
			loadingMoreLive: current.loadingMoreLive,
			oneOffs: current.oneOffs,
			oneOffsTotal: current.oneOffsTotal,
			oneOffsCursor: current.oneOffsCursor,
			loadingMoreOneOffs: current.loadingMoreOneOffs,
		}),
		["changed"],
	);

	const [newOpen, setNewOpen] = useState(false);
	const [promoting, setPromoting] = useState<WorkflowRun | null>(null);

	const groupedTemplates = useMemo(
		() => groupWorkflows(state.templates),
		[state.templates],
	);

	const summaryDetail =
		wide &&
		!state.loading &&
		state.error === null &&
		(state.templatesTotal > 0 || state.oneOffsTotal > 0) ? (
			<span className="truncate text-xs tabular-nums">
				{pluralize(state.templatesTotal, "template")} ·{" "}
				{pluralize(state.oneOffsTotal, "one-off")}
			</span>
		) : undefined;

	const filters = (
		<FilterPills label="Workflow filters">
			<FilterPill
				active={state.tab === "all"}
				onClick={() => model.setTab("all")}
			>
				All
			</FilterPill>
			<FilterPill
				active={state.tab === "live"}
				count={state.liveTotal > 0 ? state.liveTotal : undefined}
				onClick={() => model.setTab("live")}
			>
				Live now
			</FilterPill>
			<FilterPill
				active={state.tab === "one-offs"}
				count={state.oneOffsTotal > 0 ? state.oneOffsTotal : undefined}
				onClick={() => model.setTab("one-offs")}
			>
				One-offs
			</FilterPill>
		</FilterPills>
	);

	return (
		<>
			<TopBar
				title="Workflows"
				detail={summaryDetail}
				primaryAction={
					<PageHeaderCta onClick={() => setNewOpen(true)}>New</PageHeaderCta>
				}
				filters={filters}
			/>

			{state.loading ? (
				<CardGridSkeleton label="Loading workflows" />
			) : state.error !== null ? (
				<ReadFailed
					error={state.error}
					onRetry={() => {
						void model.reload(true);
					}}
				/>
			) : (
				<>
					{state.tab === "live" &&
						(state.liveRuns.length === 0 ? (
							<p className="text-muted-foreground text-sm">
								No live workflow runs right now.
							</p>
						) : (
							<div className="flex flex-col gap-3">
								{state.liveRuns.map((run) => (
									<LiveRunCard
										key={run.id}
										run={run}
										onOpen={onOpen}
										onOpenWorkflow={(workflowName) => {
											location.hash = workflowAddress(workflowName);
										}}
									/>
								))}
								{state.liveCursor !== null && (
									<div>
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={() => void model.loadMoreLiveRuns()}
											disabled={state.loadingMoreLive}
										>
											{state.loadingMoreLive
												? "Loading…"
												: "Load more live runs"}
										</Button>
									</div>
								)}
							</div>
						))}

					{state.tab === "all" && (
						<>
							{groupedTemplates.length === 0 ? (
								<p className="text-muted-foreground text-sm">
									No saved workflows yet. Start a one-off with New or add a
									WORKFLOW.md under .agents/workflows/.
								</p>
							) : (
								groupedTemplates.map(({ group, items }) => (
									<PageSection key={group} title={group} aside={items.length}>
										<div className="flex flex-col gap-3">
											{items.map((workflow) => (
												<WorkflowSummaryCard
													key={workflow.name}
													workflow={workflow}
													onSelect={() => {
														location.hash = workflowAddress(workflow.name);
													}}
												/>
											))}
										</div>
									</PageSection>
								))
							)}

							{state.templatesCursor !== null && (
								<div>
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={() => void model.loadMoreTemplates()}
										disabled={state.loadingMoreTemplates}
									>
										{state.loadingMoreTemplates
											? "Loading…"
											: "Load more workflows"}
									</Button>
								</div>
							)}
						</>
					)}

					{(state.tab === "one-offs" ||
						(state.tab === "all" && state.oneOffs.length > 0)) && (
						<PageSection
							title="One-offs (v0 experiments)"
							aside={state.oneOffsTotal}
						>
							{state.oneOffs.length === 0 ? (
								<p className="text-muted-foreground text-sm">
									No one-off experiments yet. Use New to try an ad-hoc v0
									process.
								</p>
							) : (
								<div className="flex flex-col gap-3">
									{state.oneOffs.map((run) => (
										<OneOffRunCard
											key={run.id}
											run={run}
											onOpen={onOpen}
											onPromote={() => setPromoting(run)}
											onOpenWorkflow={(workflowName) => {
												location.hash = workflowAddress(workflowName);
											}}
										/>
									))}
									{state.oneOffsCursor !== null && (
										<div>
											<Button
												type="button"
												variant="outline"
												size="sm"
												onClick={() => void model.loadMoreOneOffs()}
												disabled={state.loadingMoreOneOffs}
											>
												{state.loadingMoreOneOffs
													? "Loading…"
													: "Load more one-offs"}
											</Button>
										</div>
									)}
								</div>
							)}
						</PageSection>
					)}
				</>
			)}

			<NewWorkflowRunDialog
				open={newOpen}
				onOpenChange={setNewOpen}
				workflows={state.templates}
				feed={feed}
				api={api}
				onOpenConversation={onOpen}
				onCreated={() => {
					void model.reload(false);
				}}
			/>

			<PromoteRunDialog
				run={promoting}
				api={api}
				onClose={() => setPromoting(null)}
				onPromoted={(workflowName) => {
					void model.reload(false);
					location.hash = workflowAddress(workflowName);
				}}
			/>
		</>
	);
}

/** Standalone card for a saved workflow template in the Workflows index. */
function WorkflowSummaryCard({
	workflow,
	onSelect,
}: {
	workflow: WorkflowSummary;
	onSelect: () => void;
}): JSX.Element {
	return (
		<Card
			data-workflow-card={workflow.name}
			className="interactive-surface gap-0 py-0"
		>
			<button
				type="button"
				onClick={onSelect}
				className="flex w-full min-w-0 flex-col gap-1.5 px-4 py-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				<div className="flex min-w-0 items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2">
						<span className="truncate font-semibold text-foreground text-sm">
							{workflow.name}
						</span>
						<span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-medium font-mono text-[11px] text-muted-foreground">
							{workflow.latestVersion > 0
								? `v${workflow.latestVersion}`
								: "draft"}
						</span>
					</div>
					{workflow.liveRunCount > 0 && (
						<span className="shrink-0 rounded-md border border-amber-500/20 bg-amber-500/12 px-2 py-0.5 font-medium text-amber-700 text-xs tabular-nums dark:text-amber-300">
							{workflow.liveRunCount} live
						</span>
					)}
				</div>

				{workflow.description !== "" && (
					<p className="truncate text-muted-foreground text-xs leading-relaxed">
						{workflow.description}
					</p>
				)}

				<div className="flex min-w-0 items-center justify-between gap-3 pt-1 text-muted-foreground text-xs tabular-nums">
					<span className="truncate">
						{pluralize(workflow.stepCount, "step")} ·{" "}
						{pluralize(workflow.noteCount, "note")}
					</span>
					<span className="shrink-0">
						Updated {formatRelativeTime(workflow.updatedAt)}
					</span>
				</div>
			</button>
		</Card>
	);
}

/** Standalone clickable card for a live workflow run (template or `v0` one-off) in `Live now`. */
function LiveRunCard({
	run,
	onOpen,
	onOpenWorkflow,
}: {
	run: WorkflowRun;
	onOpen: (conversationId: string) => void;
	onOpenWorkflow: (workflowName: string) => void;
}): JSX.Element {
	const conversationId = runConversationId(run);
	const statusLabel = runStatusLabel(run);
	const waiting = isRunWaiting(run);
	const dotClass = waiting ? "bg-amber-500" : "bg-emerald-500";
	const pauseReason =
		run.status === "paused" && run.pauseReason?.trim()
			? run.pauseReason.trim()
			: null;

	return (
		<Card
			data-live-run-card={run.id}
			className={cn(
				"relative gap-0 py-0",
				conversationId !== null && "interactive-surface",
			)}
		>
			<div className="flex min-w-0 items-center gap-3 px-4 py-3">
				<span
					aria-hidden
					className={cn("size-2 shrink-0 rounded-full", dotClass)}
				/>
				<div className="flex min-w-0 flex-1 flex-col gap-1 text-left">
					<div className="flex min-w-0 items-center justify-between gap-2">
						{conversationId !== null ? (
							<button
								type="button"
								onClick={() => onOpen(conversationId)}
								className="min-w-0 truncate text-left font-semibold text-foreground text-sm outline-none after:absolute after:inset-0 focus-visible:underline"
							>
								{run.title}
							</button>
						) : (
							<span className="min-w-0 truncate font-semibold text-foreground text-sm">
								{run.title}
							</span>
						)}
						<span
							className={cn(
								"shrink-0 text-xs",
								waiting
									? "font-medium text-amber-700 dark:text-amber-300"
									: "text-muted-foreground",
							)}
						>
							{statusLabel}
						</span>
					</div>

					<div className="flex min-w-0 flex-col gap-x-2 gap-y-0.5 text-muted-foreground text-xs tabular-nums sm:flex-row sm:items-center">
						{run.workflow !== null ? (
							<button
								type="button"
								onClick={() => onOpenWorkflow(run.workflow as string)}
								className="relative z-10 inline-flex w-fit max-w-full items-center gap-1 truncate rounded-sm font-mono text-[11px] text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								<span className="truncate">{run.workflow}</span>
								<span className="shrink-0">v{run.version}</span>
							</button>
						) : (
							<span className="w-fit shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-medium font-mono text-[11px] text-muted-foreground">
								v0
							</span>
						)}
						<span aria-hidden className="hidden sm:inline">
							·
						</span>
						<span className="min-w-0 truncate">{formatRunProgress(run)}</span>
					</div>

					{pauseReason !== null && (
						<p className="truncate text-amber-700 text-xs dark:text-amber-300/90">
							{pauseReason}
						</p>
					)}
				</div>

				{conversationId !== null && (
					<ChevronRightIcon
						aria-hidden
						className="size-4 shrink-0 text-muted-foreground"
					/>
				)}
			</div>
		</Card>
	);
}

/** Standalone card for a `v0` one-off workflow run with an inline `Promote` action. */
function OneOffRunCard({
	run,
	onOpen,
	onPromote,
	onOpenWorkflow,
}: {
	run: WorkflowRun;
	onOpen: (conversationId: string) => void;
	onPromote: () => void;
	onOpenWorkflow: (workflowName: string) => void;
}): JSX.Element {
	const conversationId = runConversationId(run);
	const chats = runChatCount(run);
	const metadata = [
		pluralize(run.steps.length, "step"),
		chats > 0 ? pluralize(chats, "chat") : run.status,
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<Card data-oneoff-card={run.id} className="gap-0 px-4 py-3.5">
			<div className="flex min-w-0 items-start justify-between gap-3">
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<div className="flex min-w-0 items-center gap-2">
						{conversationId !== null ? (
							<button
								type="button"
								onClick={() => onOpen(conversationId)}
								className="truncate text-left font-semibold text-foreground text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								{run.title}
							</button>
						) : (
							<span className="truncate font-semibold text-foreground text-sm">
								{run.title}
							</span>
						)}
						<span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-medium font-mono text-[11px] text-muted-foreground">
							v0
						</span>
					</div>
					<span className="truncate text-muted-foreground text-xs tabular-nums">
						{metadata}
					</span>
				</div>

				<div className="flex shrink-0 flex-col items-end gap-1.5">
					{run.promotedToWorkflow !== null ? (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => {
								if (run.promotedToWorkflow !== null) {
									onOpenWorkflow(run.promotedToWorkflow);
								}
							}}
							className="h-7 text-xs"
						>
							{run.promotedToWorkflow}
						</Button>
					) : (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={onPromote}
							className="h-7 text-xs"
						>
							Promote
						</Button>
					)}
					<span className="text-muted-foreground text-xs tabular-nums">
						{formatRelativeTime(run.updatedAt)}
					</span>
				</div>
			</div>
		</Card>
	);
}

/** Tracks `#workflows/<name>` from `location.hash` across hashchange and popstate. */
function useWorkflowAddress(): string | null {
	const [name, setName] = useState<string | null>(() =>
		workflowNameIn(location.hash),
	);
	useEffect(() => {
		const update = () => setName(workflowNameIn(location.hash));
		window.addEventListener("hashchange", update);
		window.addEventListener("popstate", update);
		return () => {
			window.removeEventListener("hashchange", update);
			window.removeEventListener("popstate", update);
		};
	}, []);
	return name;
}
