import { AssistantRuntimeProvider } from "@assistant-ui/react";
import type { ConversationState } from "@splates/server/conversations";
import { IDLE_STOP } from "@splates/server/conversations/browser";
import type { Details } from "@splates/server/tasks";
import { useReactive } from "core/react";
import { Duration, SystemTimer } from "core/time";
import {
	type JSX,
	memo,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Thread as ThreadView } from "#web/components/assistant-ui/elements/thread.aui.tsx";
import { Dialog } from "#web/components/ui/dialog.tsx";
import { Composing } from "#web/composing.tsx";
import { cn } from "#web/lib/utils.ts";
import { useWidgets, WIDGETS_ROOM, Widgets } from "./actions";
import { FailedUI } from "./agent-failed";
import { AgentQueuedUI } from "./agent-queued-card";
import { ArchiveAfterMergeBanner } from "./archive-after-merge-banner";
import {
	ArchiveBar,
	ArchiveConversation,
	ArchiveOfferProvider,
	endedReport,
	useArchiveOffer,
} from "./archive-offer";
import { ArchivedBanner } from "./archived-banner";
import {
	consumeQueuedTarget,
	toWaiting,
	useArrived,
	useQueuedTarget,
} from "./arrivals";
import { ArtifactViewer } from "./artifact-open";
import { ArtifactsCard } from "./artifacts-card";
import { AskPanel } from "./ask-panel";
import {
	AutoHandoffBranchIn,
	AutoHandoffBranchOut,
	handedOffToAgentName,
} from "./auto-handoff-rail";
import { BackgroundCard, BackgroundUI } from "./background";
import { BlockerWaitBar } from "./blocker-wait-bar";
import { ReplyContext } from "./card-reply";
import { ChainBanner, ChainProvider } from "./chain-card";
import { useReply, useTyped } from "./composer-drafts";
import {
	useCommands,
	useFileMentions,
	useNamed,
	useProjects,
	useRecSessions,
} from "./composer-triggers";
import { NEW } from "./conversation-address";
import { markRead } from "./conversation-api";
import type { ConversationFeed } from "./conversation-feed";
import { useNameOf } from "./conversation-names";
import { BackgroundWaitBar, MergeWaitBar } from "./conversation-wait-bars";
import { DecidedUI } from "./decided-card";
import { HiddenTalkTask } from "./directives";
import type { Drafts } from "./drafts";
import { EvalRuns, EvalRunUI } from "./eval-live-card";
import { EventUI, SlotEventUI } from "./event-lines";
import { useHeldConversations } from "./handed-out";
import { useTouch } from "./hooks/use-touch";
import {
	ImagePreviewsContext,
	useConversationImagePreviews,
} from "./image-previews";
import { pendingMediaNotes } from "./media-annotation";
import { MediaNotesContext } from "./media-note-chips";
import { NamedContext } from "./mentioned";
import { MergeCardContext } from "./merge-card";
import { newestMerges, supersededMerges } from "./merge-events";
import { QuestionsUI } from "./message-questions";
import { NextWaitingBar } from "./next-offer";
import { livePage } from "./page-kill";
import { PermissionUI } from "./permission-card";
import { NeedsYouBar, PhoneSheets } from "./phone-sheets";
import { EdgeSwipe } from "./phone-swipe";
import { ProbeCards, ProbeUI } from "./probe-card";
import { QueueSummaryFor } from "./queue-summary-card";
import { heldEdits, queueKeyDown, useQueueEdits } from "./queued";
import { useQueuedTaskInThread } from "./queued-task";
import { QuotaCard } from "./quota-card";
import { QuotaHandoffBar } from "./quota-handoff-bar";
import { useReferences } from "./references";
import { ReferencesCard } from "./references-card";
import { Refusal } from "./refusal";
import { ReportUI } from "./report-cards";
import { ReviewUI } from "./review-panel";
import { RigWidget } from "./rig-widget";
import { SignalUI, SignalWaits } from "./signal-card";
import { QueueBar } from "./start-queue";
import { StepsConversation, StepsUI } from "./steps-card";
import { Task } from "./task-dialog";
import { useThreadActions } from "./thread-actions";
import { ThreadControls } from "./thread-controls";
import { ThreadHeader, useWhereAction } from "./thread-header";
import { useThreadHistory } from "./thread-history";
import { useThreadMessages } from "./thread-messages";
import { useThreadRuntime } from "./thread-runtime";
import {
	BudgetPauseBar,
	PossiblyStuckBar,
	SlowPauseBar,
} from "./thread-status-bars";
import { QueuedActionsContext, UnsentActionsContext } from "./unsent";
import { WaitBar, WaitSight } from "./wait-bar";
import {
	CompactionUI,
	InterruptedUI,
	StoppedUI,
	TreesContext,
	WorkflowMilestoneUI,
	WorkUI,
} from "./work-row";
import {
	useConversationWorkflowRun,
	WorkflowStepperBar,
	WorkflowStepperCard,
} from "./workflow-stepper";

const systemTimer = new SystemTimer();

/** A conversation's page: its messages and the composer to reply in. ⌥⌘⌫ archives it. */
export const Thread = memo(function Thread(
	props: Parameters<typeof Conversation>[0],
): JSX.Element {
	const history = useThreadHistory(props.conversation, props.feed);
	const { conversation } = history;
	return (
		<Conversation
			{...props}
			conversation={conversation}
			historyFailure={history.failure}
		/>
	);
});

function Conversation({
	drafts,
	conversation,
	feed,
	agent,
	task,
	tasks,
	free,
	trunk,
	refusal,
	refuseIn,
	onLeft,
	onOpen,
	onBack,
	historyFailure,
}: {
	/** What was typed and not sent, by conversation. */
	drafts: Drafts;
	conversation: ConversationState;
	/**
	 * What it is fed by, holding a message on its way while the agent starts
	 * or resumes, to be answered as soon as it is up.
	 */
	feed: ConversationFeed;
	/** The agent's name. */
	agent: string;
	/** The task it runs in; null in the main tree, or once the task is gone. */
	task: Details | null;
	/** Every live task, for `#` to offer. */
	tasks: Details[];
	/** The tasks it can take up from the main tree. */
	free: Details[];
	/** The main tree's branch. */
	trunk: string;
	/** A write to it the server refused, said above the composer for a moment. */
	refusal: string | null;
	refuseIn: (id: string, title: string, error: unknown) => void;
	/**
	 * Once it is archived, to go on to what ⌥⌘M would open, or a new
	 * conversation with none.
	 */
	onLeft: () => void;
	onOpen: (id: string) => void;
	/** Back to the list, on a phone; null beside a sidebar. */
	onBack: (() => void) | null;
	historyFailure?: React.ReactNode;
}): JSX.Element {
	const { id, archived, summary } = conversation;
	const heldConversations = useHeldConversations();
	const handedOffToAgent = handedOffToAgentName(
		conversation,
		heldConversations,
		feed.agents,
	);
	const refused = useCallback(
		(title: string, error: unknown) => refuseIn(id, title, error),
		[refuseIn, id],
	);
	const queuedTarget = useQueuedTarget(id);
	const thread = useThreadMessages(conversation, feed, queuedTarget);
	const held = conversation.messages.length;
	// What a reload after a kill reports: which conversation was open, how big.
	useEffect(() => {
		livePage.open(id, held);
		return () => livePage.open(null, null);
	}, [id, held]);
	const { queued, asking } = thread;
	// Nothing to tell anyone: the next scroll tries again.
	const onRead = useCallback(
		(read: number) => void markRead(id, read).catch(() => {}),
		[id],
	);
	const {
		runtime,
		stopping,
		send,
		sendPendingNotes,
		retry,
		edit: editUnsent,
	} = useThreadRuntime(conversation, feed, drafts, thread, refused);
	const workflow = useConversationWorkflowRun(
		id,
		summary !== true,
		conversation.task,
	);
	const composing = useMemo(
		() => ({
			addAttachment: (file: File) =>
				runtime.thread.composer.addAttachment(file),
			addMediaNotes: (
				notes: readonly import("./media-annotation").PendingMediaNote[],
			) => pendingMediaNotes.add(id, notes),
		}),
		[runtime, id],
	);
	const mediaNotesBinding = useMemo(
		() => ({
			key: id,
			store: pendingMediaNotes,
			sendOnlyNotes: sendPendingNotes,
		}),
		[id, sendPendingNotes],
	);
	const unsent = useReactive(feed, (feed) => feed.unsent.get(id), ["changed"]);
	const sending = useReactive(feed, (feed) => feed.sending.get(id), [
		"changed",
	]);
	const unsentActions = useMemo(
		() => ({
			retry: (message: string) => {
				const found = unsent?.find((each) => each.message.id === message);
				if (found !== undefined) {
					retry(found.message);
				}
			},
			edit: (message: string) => {
				const found = unsent?.find((each) => each.message.id === message);
				if (found !== undefined) {
					editUnsent(found.message);
				}
			},
		}),
		[unsent, retry, editUnsent],
	);
	const superseded = useMemo(
		() => supersededMerges(conversation.events),
		[conversation.events],
	);
	const newest = useMemo(
		() => newestMerges(conversation.events),
		[conversation.events],
	);
	const mergeCard = useMemo(
		() => ({
			conversation: id,
			task,
			tasks,
			superseded,
			newest,
			archiveAfterMerge: conversation.archiveAfterMerge === true,
		}),
		[id, task, tasks, superseded, newest, conversation.archiveAfterMerge],
	);
	const section = useRef<HTMLElement>(null);
	const reply = useReply(id, drafts, send);
	const typed = useTyped(runtime);
	const { adapter: mentions, paths } = useFileMentions(conversation.task);
	const commands = useCommands(conversation.commands);
	const {
		sendNow,
		edit,
		discard,
		busy: queueBusy,
	} = useQueueEdits(id, runtime, section, refused);
	const queuedActions = useMemo(
		() =>
			heldEdits(conversation, {
				sendNow,
				edit,
				discard,
				busy: queueBusy,
			}),
		[conversation, sendNow, edit, discard, queueBusy],
	);
	const touch = useTouch();
	const { actions, archive, pause } = useThreadActions(
		conversation,
		task,
		refused,
		onLeft,
	);
	const [details, setDetails] = useState(false);
	const where = useWhereAction({
		conversation,
		task,
		free,
		trunk,
		onTake: (text) => void send(text, []).catch(() => {}),
		onDetails: () => setDetails(true),
	});
	// The newest card it waits on you through, which also focuses it. A phone
	// opens its questions and review in a sheet instead, and shows a live ask
	// at the foot of the thread it opens at, keeping the keyboard down.
	useArrived(
		onBack === null ? id : "",
		() => toWaiting(section.current),
		summary !== true,
	);
	const [arrivedTask, setArrivedTask] = useState<number | null>(null);
	useEffect(() => {
		if (queuedTarget === null || summary === true) {
			return;
		}
		setArrivedTask(queuedTarget);
		consumeQueuedTarget(id, queuedTarget);
	}, [id, queuedTarget, summary]);
	useEffect(() => {
		if (arrivedTask === null) {
			return;
		}
		const target = arrivedTask;
		const scrollToBar = () => {
			const root = section.current;
			if (root === null) {
				return;
			}
			const bar =
				[...root.querySelectorAll<HTMLElement>("[data-queued-tasks]")].find(
					(el) => el.dataset.queuedTasks?.split(",").includes(String(target)),
				) ?? root.querySelector<HTMLElement>('[aria-label="task chain"]');
			bar?.scrollIntoView?.({ block: "center", behavior: "instant" });
		};
		scrollToBar();
		const frame = requestAnimationFrame(scrollToBar);
		const timer = systemTimer.setTimeout(() => {
			setArrivedTask((current) => (current === target ? null : current));
		}, Duration.secs(2));
		return () => {
			cancelAnimationFrame(frame);
			timer.dispose();
		};
	}, [arrivedTask]);
	const projects = useProjects();
	const references = useReferences(
		tasks,
		actions,
		projects ?? undefined,
		useRecSessions(),
	);
	const root = useContext(TreesContext)?.root ?? null;
	const named = useNamed(
		paths,
		projects,
		task?.worktree ?? (conversation.task === null ? root : null),
	);
	// What the conversation's last word reports, to offer archiving it when
	// the task is over.
	const archivable = !archived;
	const fileAway = () => archive.file(onLeft);
	const swipeAway = (_then?: () => void, failed?: () => void) =>
		archive.file(onLeft, failed);
	const last = archivable ? endedReport(conversation) : null;
	// A blocked task is no ending to offer archiving at: the menu does that.
	const { offer, barred } = useArchiveOffer(
		last?.ending === "deferred" ? null : last,
		fileAway,
	);
	const widgets = useWidgets(section);
	const imagePreviews = useConversationImagePreviews(id);
	const nameOf = useNameOf();
	const queuedTask = useQueuedTaskInThread(conversation, refused, onOpen);
	return (
		<>
			{onBack !== null && archivable && (
				<EdgeSwipe
					archive={{ asks: archive.asks, file: swipeAway }}
					target={section}
				/>
			)}
			<section
				ref={section}
				aria-label={nameOf(conversation)}
				// Up takes back the last queued message. Enter with nothing typed
				// sends the queue now; with something typed, it queues that instead.
				onKeyDownCapture={(event) =>
					queueKeyDown(event, runtime, {
						queued,
						running: conversation.status === "running",
						pending: sending !== undefined,
						touch,
						sendNow,
						edit,
					})
				}
				// Fills the inset panel on desktop or the screen on a phone.
				className={cn(
					"@container flex min-h-0 min-w-0 flex-1 flex-col bg-background",
					onBack === null ? "gap-3" : "gap-1",
				)}
			>
				<ThreadHeader
					conversation={conversation}
					refused={refused}
					widgets={widgets}
					workflowActive={
						workflow.run !== null &&
						(workflow.run.status === "active" ||
							workflow.run.status === "paused")
					}
					extraActions={queuedTask.actions}
					// With the same agent, in the main tree: a task's tree is its own.
					onNew={() => onOpen(`${NEW}/${conversation.agent}`)}
					onBack={onBack}
				/>
				{archived && (
					<ArchivedBanner
						key={id}
						phone={onBack !== null}
						handedOffTo={conversation.handedOffTo}
						handedOffToAgent={handedOffToAgent}
						onOpen={onOpen}
					/>
				)}
				{!archived && conversation.archiveAfterMerge === true && (
					<ArchiveAfterMergeBanner
						key={id}
						id={id}
						feed={feed}
						refused={refused}
						phone={onBack !== null}
					/>
				)}
				{onBack === null &&
					!(widgets.roomy && widgets.open) &&
					workflow.run !== null && (
						<div
							data-desktop-workflow-bar
							className="mx-auto w-full max-w-[48rem] shrink-0 px-4"
						>
							<WorkflowStepperBar
								state={workflow}
								mode="inline"
								running={conversation.status === "running"}
							/>
						</div>
					)}
				{archive.confirm}
				{task !== null && (
					<Dialog open={details} onOpenChange={setDetails}>
						{details && <Task task={task} />}
					</Dialog>
				)}
				<ImagePreviewsContext value={imagePreviews.expanded}>
					<MediaNotesContext value={mediaNotesBinding}>
						<Composing.Provider value={composing}>
							<ArtifactViewer
								conversation={conversation.id}
								artifacts={conversation.artifacts}
							>
								<PhoneSheets
									conversation={id}
									on={onBack !== null}
									whole={summary !== true}
								>
									<div
										className="relative min-h-0 flex-1"
										style={{
											["--thread-inset-end" as string]:
												widgets.roomy && widgets.open ? WIDGETS_ROOM : "0px",
										}}
									>
										<MergeCardContext value={mergeCard}>
											<SignalWaits
												value={{
													conversation: id,
													waits: conversation.signals,
												}}
											>
												<ProbeCards value={conversation.probes ?? []}>
													<EvalRuns
														value={{
															conversation: id,
															runs: conversation.evals ?? [],
														}}
													>
														<WaitSight>
															<AssistantRuntimeProvider runtime={runtime}>
																<QueueSummaryFor value={conversation}>
																	<QuestionsUI />
																	<ReviewUI />
																	<ReportUI />
																	<PermissionUI />
																	<AgentQueuedUI />
																	<StepsUI />
																	<DecidedUI />
																	<WorkUI />
																	<EventUI />
																	<SlotEventUI />
																	<StoppedUI />
																	<CompactionUI />
																	<WorkflowMilestoneUI />
																	<BackgroundUI />
																	<SignalUI />
																	<ProbeUI />
																	<EvalRunUI />
																	<InterruptedUI />
																	<FailedUI />
																	<StepsConversation value={id}>
																		<ArchiveConversation
																			value={archivable ? fileAway : null}
																		>
																			<ArchiveOfferProvider value={offer}>
																				<UnsentActionsContext
																					value={unsentActions}
																				>
																					<QueuedActionsContext
																						value={queuedActions}
																					>
																						<ReplyContext value={reply}>
																							<NamedContext value={named}>
																								<HiddenTalkTask
																									value={queuedTask.todoId}
																								>
																									<ChainProvider
																										conversation={id}
																										active={summary !== true}
																										arrivedTask={arrivedTask}
																										onOpen={onOpen}
																									>
																										<ThreadView
																											agent={{
																												id: conversation.agent,
																												name: agent,
																											}}
																											docked
																											occupied={
																												(sending?.length ?? 0) >
																													0 || queued.length > 0
																											}
																											historyFailure={
																												historyFailure
																											}
																											onRead={onRead}
																											autoFocus={
																												summary !== true &&
																												(!asking || typed)
																											}
																											stopping={stopping}
																											mentions={
																												mentions ?? undefined
																											}
																											references={references}
																											commands={
																												commands ?? undefined
																											}
																											placeholder={
																												archived
																													? "Send a message to unarchive and continue"
																													: conversation.queue ===
																																null &&
																															conversation.status ===
																																"stopped" &&
																															conversation.stoppedIdle !==
																																null
																														? `Stopped after ${IDLE_STOP.mins}m idle. Send a message to continue.`
																														: undefined
																											}
																											welcome={
																												queuedTask.todoId ===
																												null
																													? undefined
																													: null
																											}
																											before={
																												<>
																													{summary !== true && (
																														<>
																															<ChainBanner
																																conversation={
																																	id
																																}
																																onOpen={onOpen}
																															/>
																															<AutoHandoffBranchIn
																																conversation={
																																	conversation
																																}
																																agents={
																																	feed.agents
																																}
																																onOpen={onOpen}
																															/>
																														</>
																													)}
																													{queuedTask.before}
																												</>
																											}
																											after={
																												summary !== true &&
																												conversation.handedOffTo !==
																													undefined ? (
																													<AutoHandoffBranchOut
																														conversation={
																															conversation
																														}
																														agents={feed.agents}
																														onOpen={onOpen}
																													/>
																												) : undefined
																											}
																											controls={
																												<ThreadControls
																													conversation={
																														conversation
																													}
																													refused={refused}
																												/>
																											}
																											above={
																												<>
																													<div className="flex flex-col gap-2 empty:hidden">
																														{queuedTask.signal}
																														<NeedsYouBar />
																														<WaitBar />
																														{queuedTask.todoId ===
																															null && (
																															<BlockerWaitBar
																																conversation={
																																	conversation
																																}
																															/>
																														)}
																														<BackgroundWaitBar
																															conversation={
																																conversation
																															}
																														/>
																														<MergeWaitBar
																															task={task}
																														/>
																														{conversation.queue !==
																															null && (
																															<QueueBar
																																id={
																																	conversation.id
																																}
																																spot={
																																	conversation.queue
																																}
																																held={
																																	conversation.heldForTask
																																}
																															/>
																														)}
																														<SlowPauseBar
																															conversation={
																																conversation
																															}
																														/>
																														<PossiblyStuckBar
																															conversation={
																																conversation
																															}
																															refused={refused}
																														/>
																														<BudgetPauseBar
																															conversation={
																																conversation
																															}
																															resuming={
																																pause.resuming
																															}
																															onResume={
																																pause.resume
																															}
																														/>
																														{offer !== null &&
																															barred && (
																																<ArchiveBar
																																	offer={offer}
																																/>
																															)}
																														<QuotaHandoffBar
																															conversation={
																																conversation
																															}
																															agent={agent}
																															feed={feed}
																															refused={refused}
																														/>
																														<NextWaitingBar />
																														{onBack !==
																															null && (
																															<WorkflowStepperBar
																																state={workflow}
																																mode="sheet"
																																running={
																																	conversation.status ===
																																	"running"
																																}
																															/>
																														)}
																													</div>
																													<Refusal
																														refusal={refusal}
																														className="px-2"
																													/>
																													{conversation.ask !==
																														null && (
																														<AskPanel
																															key={
																																conversation.ask
																																	.id
																															}
																															drafts={drafts}
																															conversation={
																																conversation
																															}
																															agent={agent}
																															ask={
																																conversation.ask
																															}
																														/>
																													)}
																												</>
																											}
																										/>
																									</ChainProvider>
																								</HiddenTalkTask>
																							</NamedContext>
																						</ReplyContext>
																					</QueuedActionsContext>
																				</UnsentActionsContext>
																			</ArchiveOfferProvider>
																		</ArchiveConversation>
																	</StepsConversation>
																</QueueSummaryFor>
															</AssistantRuntimeProvider>
														</WaitSight>
													</EvalRuns>
												</ProbeCards>
											</SignalWaits>
										</MergeCardContext>
										<Widgets
											phone={onBack !== null}
											roomy={widgets.roomy}
											open={widgets.open}
											onClose={widgets.close}
											actions={where === null ? actions : [where, ...actions]}
										>
											{onBack === null && (
												<WorkflowStepperCard
													state={workflow}
													running={conversation.status === "running"}
												/>
											)}
											<QuotaCard
												conversation={conversation}
												agent={agent}
												feed={feed}
												open={widgets.open}
											/>
											{conversation.rig && <RigWidget rig={conversation.rig} />}
											<BackgroundCard
												conversation={id}
												background={conversation.background}
											/>
											<ArtifactsCard
												conversation={id}
												artifacts={conversation.artifacts}
											/>
											<ReferencesCard conversation={conversation} />
										</Widgets>
									</div>
								</PhoneSheets>
							</ArtifactViewer>
						</Composing.Provider>
					</MediaNotesContext>
				</ImagePreviewsContext>
			</section>
		</>
	);
}
