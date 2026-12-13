import { Dialog } from "@base-ui/react/dialog";
import type { TaskRecord } from "@splates/server/board";
import type { Stuck } from "@splates/server/server";
import type { Details } from "@splates/server/tasks";
import { useDisposerEffect, useReactive } from "core/react";
import { type Duration, SystemClock, SystemTimer, type Timer } from "core/time";
import {
	Fragment,
	type JSX,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { TooltipProvider } from "#web/components/ui/tooltip.tsx";
import { Opening } from "./add-project";
import { stats } from "./api";
import { AppHeader } from "./app-header";
import { useWide } from "./app-nav";
import { useAppPages } from "./app-pages";
import { AutoRestart } from "./auto-restart";
import { WatchBackground } from "./background";
import { takenTask } from "./board";
import { ReviewChanges } from "./changes";
import { terminalAddress } from "./conversation-address";
import { ConversationCheckpoint } from "./conversation-checkpoint";
import type { ConversationFeed } from "./conversation-feed";
import { Lanes } from "./conversation-names";
import { DesktopApp } from "./desktop-app";
import { DispatchingProvider, Trunk } from "./dispatching";
import { Drafts } from "./drafts";
import { SnapshotExpecting, Talking } from "./expecting";
import type { Feed } from "./feed";
import { FinishedReferencesProvider } from "./finished-references";
import { FreshnessContext, useFeedsFreshness } from "./freshness";
import { ShortcutSettings } from "./hooks/use-shortcut";
import { type DraftFiles, IndexedDraftFiles } from "./indexed-draft-files";
import { WatchMerge } from "./merge-card";
import { MigrationFailed } from "./migration-failed";
import { NavigationContext, useShownProject } from "./navigation";
import { useWaiting, useWaitingAnywhere } from "./next-waiting";
import { Notifications } from "./notifications";
import { OpenerContext, openerOf } from "./openers";
import { usePageMenu } from "./page-menu";
import { PageReadings, PageReadingsContext } from "./page-readings";
import {
	type Page,
	PageShortcuts,
	PHONE_PAGES,
	usePageRoute,
} from "./page-route";
import { usePageVisits } from "./page-visits";
import { PhoneApp } from "./phone-app";
import { listProjects, restartIdle } from "./project-api";
import { shownProject, useProjectName } from "./project-places";
import type { Found } from "./search";
import { SearchDialog } from "./search-dialog";
import { searchedIn } from "./searched-in";
import { ServerHost } from "./server-host";
import { CATEGORIES, type Category, type Settings } from "./settings";
import { OpenSettingsContext } from "./settings-open";
import { SettingsPage } from "./settings-page";
import { SetupProvider } from "./setup-state";
import { SharedTerminals } from "./shared-terminals";
import { WatchShipStep } from "./ship-step-pane";
import { matches } from "./shortcuts";
import { NestedPanesContext, useSidePanes } from "./side-panes";
import { StatsReport } from "./stats-report";
import { StepsPopOutHost } from "./steps-pop-host";
import { sendStuckToAgent } from "./stuck-update";
import { useTabIcon } from "./tab-icon";
import {
	OpenTerminalPage,
	ShellRunning,
	ShowTerminal,
	ToggleTerminal,
} from "./terminal";
import { Terminals } from "./terminals";
import { TodoView } from "./todo-view";
import { WelcomeLanding } from "./welcome-page";

/** Before the first snapshot: one array, so nothing recomputes for a new one. */
const NO_TASKS: Details[] = [];
const NO_TODOS: TaskRecord[] = [];

/**
 * The pages a seeded snapshot draws, its tasks being the project's own; the
 * rest wait for the project's snapshot, the seed having none of their todos,
 * lanes or creds.
 */
const SEEDED_PAGES: ReadonlySet<Page> = new Set(["conversations", "tasks"]);

export function App({
	settings,
	checkpointEvery,
	checkpointRestartShown,
	reload = () => location.reload(),
	autoRestart: given,
	timer,
	draftFiles,
	feed,
	talk,
}: {
	settings: Settings;
	/** How often a checkpoint under way is asked after; a second by default. */
	checkpointEvery?: Duration;
	/** How long a checkpoint's Restart slide shows at least; three seconds by default. */
	checkpointRestartShown?: Duration;
	/** Reloads the page, once a restart asked to is back. */
	reload?: () => void;
	/** Restarts `splates server` once out of date; one on the system clock by default. */
	autoRestart?: AutoRestart;
	/** What the conversations' threads wait and read the date by; the system's by default. */
	timer?: Timer;
	/** Where drafts' files outlive a reload; IndexedDB by default, where there is one. */
	draftFiles?: DraftFiles | null;
	/** The project's snapshot, kept by `ProjectApp` past a switch of project. */
	feed: Feed;
	/** The project's conversations, kept as `feed` is. */
	talk: ConversationFeed;
}): JSX.Element {
	useDisposerEffect(
		(disposer) => {
			feed.start();
			disposer.use(feed);
		},
		[feed],
	);
	const { snapshot, seeded, offline, outdated, missing, failed } = useReactive(
		feed,
		(feed) => ({
			snapshot: feed.snapshot,
			seeded: feed.seeded,
			offline: feed.offline,
			outdated: feed.outdated,
			missing: feed.missing,
			failed: feed.failed,
		}),
		["changed"],
	);
	useDisposerEffect(
		(disposer) => {
			talk.start();
			disposer.use(talk);
		},
		[talk],
	);
	const { available } = useReactive(
		talk,
		(talk) => ({
			available: talk.available,
		}),
		["changed"],
	);
	const freshness = useFeedsFreshness(feed, talk, reload);
	// What was typed and not sent, by conversation and todo: one for the page,
	// so a prompt composed on the board reaches the composer it opens.
	const [drafts] = useState(
		() => new Drafts(localStorage, IndexedDraftFiles.unlessGiven(draftFiles)),
	);
	// Made again on a switch of project, as the page stays.
	const { terminals, todoView, report, readings } = useMemo(
		() => projectScope(feed, settings, timer),
		[feed, settings, timer],
	);
	const [autoRestart] = useState(
		() =>
			given ??
			new AutoRestart({ list: listProjects, restart: restartIdle }, settings, {
				timer: new SystemTimer(),
				clock: new SystemClock(),
				input: window,
			}),
	);
	useDisposerEffect(
		(disposer) => {
			terminals.start();
			disposer.use(terminals);
		},
		[terminals],
	);
	const { opener } = useReactive(
		settings,
		(settings) => ({ opener: settings.get("editor.opener") }),
		["changed"],
	);
	const {
		page,
		open,
		task,
		lane,
		todo,
		go,
		openTask,
		openLane,
		cred,
		cell,
		shipRun,
		setup,
		openSetup,
	} = usePageRoute();
	const tasks = snapshot?.tasks ?? NO_TASKS;
	const searched = searchedIn(snapshot);
	const [searchDialog] = useState(() => Dialog.createHandle());
	// A todo opens on the board, or as the task that took it.
	const openTodo = useCallback(
		(id: number) => {
			const task = takenTask(snapshot?.todos ?? NO_TODOS, tasks, id);
			if (task === null) {
				go("todos");
				todoView.open(id);
			} else {
				openTask(task);
			}
		},
		[snapshot?.todos, tasks, go, todoView, openTask],
	);
	// A link on another project's page opens a todo here as `#todos/<N>`, once
	// the snapshot is this project's own, not the last one's kept past the
	// switch, and has its todos.
	const arrived =
		snapshot !== null &&
		!seeded &&
		snapshot.project === (shownProject() ?? snapshot.project);
	useEffect(() => {
		if (todo !== null && arrived) {
			go("todos", null, "replace");
			openTodo(todo);
		}
	}, [todo, arrived, go, openTodo]);
	// What a run of an automation or a pick opens: its todo or its task.
	const opens = useMemo(
		() => ({ todo: openTodo, task: openTask }),
		[openTodo, openTask],
	);
	const openConversation = useCallback(
		(id: string | null, how?: import("./page-address").Move) =>
			go("conversations", id, how),
		[go],
	);
	const pick = (found: Found) => {
		setSetting(false);
		if (found.kind === "task") {
			openTask(found.task);
		} else if (found.kind === "conversation") {
			go("conversations", found.conversation);
		} else if (found.kind === "todo") {
			openTodo(found.todo);
		}
	};
	const name = useProjectName(snapshot?.repo, snapshot?.project);

	const visits = usePageVisits({
		open,
		tasks,
		feed: talk,
		go: openConversation,
	});

	const navigation = useContext(NavigationContext);
	const investigateStuck = useCallback(
		(stuck: Stuck) =>
			sendStuckToAgent(stuck, {
				snapshot,
				feed: talk,
				navigation,
				onOpen: openConversation,
			}),
		[snapshot, talk, navigation, openConversation],
	);
	const [setting, setSetting] = useState(false);
	const [settingsCategory, setSettingsCategory] = useState<Category>(
		CATEGORIES[0],
	);
	const openSettings = useCallback((category?: Category) => {
		if (category !== undefined) {
			setSettingsCategory(category);
		}
		setSetting(true);
	}, []);
	const pageMenu = usePageMenu({
		snapshot,
		outdated,
		offline,
		onSettings: () => openSettings(),
		onInvestigateStuck: available ? investigateStuck : undefined,
	});

	const waiting = useWaiting(talk, tasks, snapshot?.todos);
	const counted = available && waiting > 0;
	// The tab counts every project's agents, as the sidebar's waiting line does.
	const anywhere = useWaitingAnywhere({
		feed: talk,
		tasks,
		todos: snapshot?.todos ?? NO_TODOS,
		here: {
			root: snapshot?.root ?? "",
			repo: snapshot?.repo ?? "",
			trunk: snapshot?.trunk ?? null,
		},
	});
	const tabbed = available && snapshot !== null && anywhere > 0;
	useEffect(() => {
		document.title = tabbed ? `(${anywhere}) ${name}` : name;
	}, [name, tabbed, anywhere]);
	useTabIcon({ offline, waiting: tabbed });

	const wide = useWide();
	const {
		review,
		watch,
		watchMerge,
		watchShip,
		shellRunning,
		toggleTerminal,
		showTerminal,
		nested,
		shown,
		paned,
		pane,
	} = useSidePanes({
		snapshot,
		feed: talk,
		available,
		page,
		open,
		terminals,
		wide,
	});
	const revealTerminal = useCallback(
		(id: string) => {
			openConversation(id);
			showTerminal(id);
		},
		[openConversation, showTerminal],
	);
	const openTerminal = useCallback(
		(id: string) => go("conversations", terminalAddress(id)),
		[go],
	);
	const editorOpener = useMemo(() => openerOf(opener), [opener]);
	const pages = useAppPages({
		snapshot,
		drafts,
		todoView,
		lane,
		openLane,
		task,
		openTask,
		go,
		report,
		cred,
		talk,
		opens,
		cell,
		shipRun,
		setup,
		openSetup,
		available,
		terminals,
		open,
		wide,
		openConversation,
	});
	// A seeded snapshot draws only the pages it holds; the rest say they open,
	// until the project's own is in.
	// Each keyed by project, so a switch starts the pages afresh while the
	// sidebar and the bars around them stay.
	const project = useShownProject() ?? "";
	const bodies = useMemo(
		() =>
			pages === null
				? null
				: (Object.fromEntries(
						Object.entries(pages).map(([each, body]) => [
							each,
							<Fragment key={project}>
								{!seeded || SEEDED_PAGES.has(each as Page) ? (
									body
								) : (
									<Opening
										missing={missing}
										waiting={!offline && outdated === null}
										name={name}
									/>
								)}
							</Fragment>,
						]),
					) as Record<Page, ReactNode>),
		[pages, seeded, project, missing, offline, outdated, name],
	);
	const reachable = !offline && outdated === null;
	const opening =
		failed === null ? (
			<Opening missing={missing} waiting={reachable} name={name} />
		) : (
			<MigrationFailed
				key={project}
				message={failed}
				feed={feed}
				terminals={terminals}
			/>
		);
	const header = <AppHeader name={name} offline={offline} />;

	return (
		<ServerHost
			value={{
				local: snapshot?.local ?? false,
				platform: snapshot?.platform ?? "darwin",
			}}
		>
			<FinishedReferencesProvider
				moved={`${snapshot?.root ?? ""}:${tasks.map((task) => task.task).join("\n")}`}
			>
				<SetupProvider creds={snapshot?.creds ?? null}>
					<FreshnessContext value={freshness}>
						<OpenerContext value={editorOpener}>
							<PageReadingsContext value={readings}>
								<SnapshotExpecting value={feed}>
									<Talking feed={talk}>
										<StepsPopOutHost talk={talk} drafts={drafts}>
											<Lanes value={searched.lanes}>
												{available && snapshot !== null && (
													<Notifications
														feed={talk}
														tasks={snapshot.tasks}
														todos={snapshot.todos}
														settings={settings}
														onOpen={openConversation}
													/>
												)}
												<DispatchingProvider
													feed={talk}
													drafts={drafts}
													tasks={tasks}
													open={openConversation}
												>
													<Trunk value={snapshot?.trunk ?? null}>
														<ReviewChanges value={review}>
															<WatchBackground value={watch}>
																<WatchMerge value={watchMerge}>
																	<WatchShipStep value={watchShip}>
																		<NestedPanesContext value={nested}>
																			<ToggleTerminal
																				value={
																					shown === null ? null : toggleTerminal
																				}
																			>
																				<ShellRunning value={shellRunning}>
																					<ShowTerminal
																						value={
																							available ? revealTerminal : null
																						}
																					>
																						<OpenTerminalPage
																							value={
																								available ? openTerminal : null
																							}
																						>
																							<ShortcutSettings
																								value={settings}
																							>
																								<PageShortcuts
																									onPage={go}
																									onBack={
																										available
																											? visits.back
																											: null
																									}
																									onForward={
																										available
																											? visits.forward
																											: null
																									}
																									onSettings={() =>
																										setSetting((was) => !was)
																									}
																									onTerminal={
																										shown === null
																											? null
																											: () =>
																													toggleTerminal(
																														shown.id,
																													)
																									}
																								/>
																								<OpenSettingsContext
																									value={openSettings}
																								>
																									<TooltipProvider>
																										<ConversationCheckpoint
																											feed={talk}
																											every={checkpointEvery}
																											restartShown={
																												checkpointRestartShown
																											}
																											reload={reload}
																											autoRestart={autoRestart}
																											timer={timer}
																										>
																											{setting ? (
																												<SettingsPage
																													settings={settings}
																													wide={wide}
																													picked={
																														settingsCategory
																													}
																													onPick={
																														setSettingsCategory
																													}
																													onClose={() =>
																														setSetting(false)
																													}
																													onWelcome={() => {
																														setSetting(false);
																														go("welcome");
																													}}
																													project={name}
																												/>
																											) : (
																												<>
																													{wide ? (
																														<DesktopApp
																															page={page}
																															open={open}
																															go={go}
																															name={name}
																															bodies={bodies}
																															opening={opening}
																															paned={paned}
																															available={
																																available
																															}
																															snapshot={
																																snapshot
																															}
																															outdated={
																																outdated
																															}
																															offline={offline}
																															talk={talk}
																															drafts={drafts}
																															terminals={
																																terminals
																															}
																															menu={pageMenu}
																															onSettings={() =>
																																setSetting(true)
																															}
																														/>
																													) : (
																														<PhoneApp
																															page={page}
																															open={open}
																															go={go}
																															name={name}
																															header={header}
																															outdated={
																																outdated
																															}
																															offline={offline}
																															body={
																																bodies ===
																																null ? (
																																	opening
																																) : (
																																	<div
																																		className={
																																			PHONE_PAGES[
																																				page
																																			]
																																		}
																																	>
																																		{
																																			bodies[
																																				page
																																			]
																																		}
																																	</div>
																																)
																															}
																															available={
																																available
																															}
																															waiting={
																																counted
																																	? waiting
																																	: 0
																															}
																															snapshot={
																																snapshot
																															}
																															talk={talk}
																															drafts={drafts}
																															terminals={
																																terminals
																															}
																															pageMenu={
																																pageMenu
																															}
																															onSettings={() =>
																																setSetting(true)
																															}
																														/>
																													)}
																													{pane}
																												</>
																											)}
																											<SearchDialog
																												handle={searchDialog}
																												searched={searched}
																												feed={talk}
																												pick={pick}
																											/>
																											<WelcomeLanding go={go} />
																										</ConversationCheckpoint>
																									</TooltipProvider>
																								</OpenSettingsContext>
																							</ShortcutSettings>
																						</OpenTerminalPage>
																					</ShowTerminal>
																				</ShellRunning>
																			</ToggleTerminal>
																		</NestedPanesContext>
																	</WatchShipStep>
																</WatchMerge>
															</WatchBackground>
														</ReviewChanges>
													</Trunk>
												</DispatchingProvider>
											</Lanes>
										</StepsPopOutHost>
									</Talking>
								</SnapshotExpecting>
							</PageReadingsContext>
						</OpenerContext>
					</FreshnessContext>
				</SetupProvider>
			</FinishedReferencesProvider>
		</ServerHost>
	);
}

/**
 * What the page holds of one project: its shells, its board's choices, and
 * what its pages last read. `feed` is the project's, which it is made for.
 */
function projectScope(
	feed: Feed,
	settings: Settings,
	timer: Timer | undefined,
) {
	return {
		feed,
		// A shell per conversation, kept until the tab closes or the project switches.
		terminals: new Terminals(
			localStorage,
			(event) =>
				matches(event, settings.get("shortcuts.terminal")) ||
				matches(event, settings.get("shortcuts.newTerminal")),
			{ timer, shared: new SharedTerminals() },
		),
		// So ⌘K can open a todo on the board.
		todoView: new TodoView(localStorage),
		report: new StatsReport({ stats }),
		// What the other pages read, so each shows its last answer on a visit.
		readings: new PageReadings(),
	};
}
