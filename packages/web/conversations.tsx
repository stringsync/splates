import type { ElsewhereOnBoard, TaskRecord } from "@splates/server/board";
import {
	type BoardRecord,
	type LaneRecord,
	lanesTaken,
	named,
} from "@splates/server/board/browser";
import type { ConversationState } from "@splates/server/conversations";
import type { Details } from "@splates/server/tasks";
import { WindowBackgroundObserver } from "core/browser";
import { useReactive } from "core/react";
import { ChevronLeftIcon } from "lucide-react";
import {
	type JSX,
	memo,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Dialog } from "#web/components/ui/dialog.tsx";
import { arriveAt } from "./arrivals";
import { Board, takenTask } from "./board";
import {
	ARCHIVED,
	agentFor,
	draftFor,
	modelFor,
	NEW,
	openedBy,
	queuedIn,
	startsAuto,
	startsOne,
	taskFor,
	terminalOf,
	withDraft,
} from "./conversation-address";
import { markUnread } from "./conversation-api";
import { Archived } from "./conversation-archived";
import { agentName, type ConversationFeed } from "./conversation-feed";
import { Home } from "./conversation-home";
import { useConversation, useConversationIndex } from "./conversation-index";
import { useNameOf } from "./conversation-names";
import { goOn, nextNeedingYou, rowsOf, waitsOnYou } from "./conversation-rows";
import type { Drafts } from "./drafts";
import { useExpect } from "./expecting";
import { FinishedByName } from "./finished-tasks";
import { NavigationContext } from "./navigation";
import { type NextOffer, NextOfferContext } from "./next-offer";
import { useOtherWaiting } from "./next-waiting";
import type { Move } from "./page-address";
import { PhoneHome } from "./phone-home";
import { QueuedTask } from "./queued-task";
import { useRefusals } from "./refusal";
import { Task } from "./task-dialog";
import {
	ConversationTerminal,
	MainTerminal,
	RunInTerminal,
	ShowTerminal,
} from "./terminal";
import { isMain, type Terminals } from "./terminals";
import { Thread } from "./thread";
import { TodoDialog } from "./todo-dialog";
import { BarButton, TopBar } from "./top-bar";

/**
 * The open conversation, or the archived ones when `open` is `ARCHIVED`. On a
 * phone, where the inbox lists them in place of a sidebar, each has a way back
 * to it.
 */
export const Conversations = memo(function Conversations({
	feed,
	terminals,
	drafts,
	tasks,
	todos,
	lanes,
	boards,
	elsewhere,
	trunk,
	here,
	open,
	onOpen,
	onTodos,
	onLane,
	phone,
}: {
	feed: ConversationFeed;
	/** The page's shells, the main tree's among them. */
	terminals: Terminals;
	/**
	 * What was typed and not sent, by conversation: the page's, so a prompt
	 * composed elsewhere on it reaches the composer it was meant for.
	 */
	drafts: Drafts;
	tasks: Details[];
	/** What a todo an agent proposes is read from, live. */
	todos: TaskRecord[];
	lanes: LaneRecord[];
	boards?: BoardRecord[];
	/** Where its todos' blockers in other projects stand; absent unread. */
	elsewhere?: ElsewhereOnBoard;
	/** The main tree's branch. */
	trunk: string;
	/** The project the page shows, to file its archived conversations under. */
	here: { root: string; repo: string };
	open: string | null;
	/** Opens `id`, or the list for null, in place of what is open for `replace`. */
	onOpen: (id: string | null, how?: Move) => void;
	/** Opens the todo board showing only the todos in `ids`. */
	onTodos: (ids: readonly number[]) => void;
	onLane: (id: number) => void;
	/** Whether there is no sidebar to hold the list. */
	phone: boolean;
}): JSX.Element {
	const conversations = useConversationIndex(feed);
	const { agents } = useReactive(feed, (feed) => ({ agents: feed.agents }), [
		"changed",
	]);
	const queuedId = queuedIn(open);
	const queuedTalk =
		queuedId === null
			? null
			: (conversations.find(
					(each) => !each.archived && each.queuedTask === queuedId,
				) ?? null);
	const shown = useConversation(feed, queuedTalk?.id ?? open);
	const shownTask =
		shown === null
			? null
			: (tasks.find((each) => each.task === shown.task) ?? null);
	const nameOf = useNameOf();
	const navigation = useContext(NavigationContext);
	const otherWaiting = useOtherWaiting({
		feed,
		tasks,
		todos,
		here: { ...here, trunk },
	});
	const nextOffer = useMemo((): NextOffer | null => {
		if (shown === null) {
			return null;
		}
		const rows = rowsOf(tasks, conversations, todos);
		const hereRow = rows.find((row) => openedBy(row) === shown.id);
		if (hereRow !== undefined && waitsOnYou(hereRow)) {
			return null;
		}
		const next = nextNeedingYou(rows, shown.id, lanesTaken(todos));
		if (next !== undefined) {
			const id = openedBy(next);
			return {
				key: id,
				title:
					next.conversation === null
						? (next.task?.task ?? "")
						: nameOf(next.conversation),
				project: null,
				go: () => {
					arriveAt(id);
					onOpen(id);
				},
			};
		}
		const elsewhere = otherWaiting[0];
		if (elsewhere !== undefined) {
			return {
				key: elsewhere.url,
				title: elsewhere.title,
				project: elsewhere.project,
				go: () => navigation.show(elsewhere.url),
			};
		}
		return null;
	}, [
		shown,
		tasks,
		conversations,
		todos,
		nameOf,
		onOpen,
		otherWaiting,
		navigation,
	]);
	// A conversation whose terminal has a page of its own, at `<id>/terminal`.
	const shelled = terminalOf(open);
	const shelledIn =
		conversations.find((each) => each.id === shelled && !each.archived) ?? null;
	const showTerminal = useContext(ShowTerminal);
	// A todo a conversation mentions opens over it, and the task that took
	// one over that, so the conversation keeps its place. Both go once
	// another conversation opens, as one started from them does.
	const [openedTodo, setOpenedTodo] = useState<number | null>(null);
	const [openedTask, setOpenedTask] = useState<string | null>(null);
	const [openedOver, setOpenedOver] = useState(open);
	if (openedOver !== open) {
		setOpenedOver(open);
		setOpenedTodo(null);
		setOpenedTask(null);
	}
	// Said on the card, as the dialog that refused it closed at the click.
	const { refusals: refusedTodos, refuse: refuseTodo } = useRefusals<number>();
	const board = useMemo(
		() => ({
			linked: true,
			todos,
			lanes: named(todos, lanes),
			boards,
			elsewhere,
			open: (id: number) => {
				const task = takenTask(todos, tasks, id);
				if (task === null) {
					setOpenedTodo(id);
				} else {
					setOpenedTask(task);
				}
			},
			openTask: setOpenedTask,
			openQueuedConversation: (
				id: number,
				task: string | null,
				saved: string | null,
			) => {
				const conversation = feed.conversations.find((each) =>
					saved !== null
						? each.id === saved
						: !each.archived &&
							(each.queuedTask === id ||
								each.heldForTask === id ||
								(task !== null && each.task === task)),
				);
				if (conversation === undefined) {
					return false;
				}
				onOpen(conversation.id);
				return true;
			},
			openTodos: onTodos,
			openLane: onLane,
			tasks: tasks.map((each) => each.task),
			moveLane: () => {},
			refusedTodos,
			refuseTodo,
			refusedLanes: new Map(),
			refuseLane: () => {},
			drafts,
		}),
		[
			todos,
			lanes,
			boards,
			elsewhere,
			drafts,
			feed,
			tasks,
			onOpen,
			onTodos,
			onLane,
			refusedTodos,
			refuseTodo,
		],
	);
	const todo = todos.find((each) => each.id === openedTodo);
	const task = tasks.find((each) => each.task === openedTask);
	// What a main-tree conversation can take up: a live task no listed
	// conversation runs in, nor one about to. `splates claim` refuses one an
	// external agent still holds, so its agent says so.
	const free = tasks.filter(
		(each) =>
			each.status === "working" &&
			!each.dispatched &&
			!conversations.some(
				(conversation) =>
					!conversation.archived && conversation.task === each.task,
			),
	);
	// By conversation, so a message Home sends to one it just started can be
	// refused in that one's thread.
	const { refusals, refuse } = useRefusals<string>();
	// What is open now, for a start refused after its thread opened.
	const opened = useRef(open);
	opened.current = open;
	// Follow an automatic quota handoff when the currently open conversation
	// hands off live; never bounce away if the user intentionally opens an
	// already-archived handed-off conversation from Archived.
	const watchedHandoff = useRef<{
		id: string;
		handedOffTo: string | undefined;
	} | null>(null);
	useEffect(() => {
		const id = shown?.id ?? null;
		const to = shown?.handedOffTo;
		const prev = watchedHandoff.current;
		watchedHandoff.current = id === null ? null : { id, handedOffTo: to };
		if (
			id !== null &&
			to !== undefined &&
			prev !== null &&
			prev.id === id &&
			prev.handedOffTo === undefined
		) {
			onOpen(to, "replace");
		}
	}, [shown?.id, shown?.handedOffTo, onOpen]);
	useRead(shown);
	// What a new conversation starts with. Its picks are for one agent's
	// settings, and its draft for one tree, so it starts over for another.
	// Once open, keep its picked agent steady so background conversations
	// (such as automations or enqueued tasks) never switch or reset the view.
	const onNew = startsOne(open) || open === null;
	const auto = startsAuto(open);
	const resolvedAgent = agentFor(open, agents, conversations);
	const routeKey = onNew ? `${auto}/${open ?? ""}` : null;
	const [latched, setLatched] = useState<{
		route: string | null;
		agent: string;
	}>(() => ({ route: routeKey, agent: resolvedAgent }));
	const startAgent =
		latched.route === routeKey &&
		latched.agent !== "" &&
		agents.some((each) => each.id === latched.agent)
			? latched.agent
			: resolvedAgent;
	if (latched.route !== routeKey || latched.agent !== startAgent) {
		setLatched({ route: routeKey, agent: startAgent });
	}
	const starting = {
		drafts,
		tasks,
		feed,
		agents,
		agent: startAgent,
		auto,
		task: taskFor(open),
		model: modelFor(open),
		identity: draftFor(open),
		conversations,
		refuseIn: refuse,
		onOpen: (id: string, how?: Move) =>
			onOpen(startsOne(id) ? withDraft(id, draftFor(open)) : id, how),
		refusals,
		onRefused: (id: string, address: string) => {
			if (opened.current === id) {
				onOpen(address, "replace");
			}
		},
	};
	const startKey = `${starting.auto}/${starting.auto ? "" : starting.agent}/${starting.task}/${starting.model}/${starting.identity}/${startsOne(open)}`;

	return (
		<Board value={board}>
			{/* What a view transition fades, as `slide` starts a conversation. */}
			<div className="flex min-h-0 flex-1 flex-col gap-4 [view-transition-name:conversation]">
				{startsOne(open) || open === null ? (
					phone ? (
						<PhoneHome
							key={startKey}
							{...starting}
							terminals={terminals}
							onBack={() => onOpen(null)}
						/>
					) : (
						<Home key={startKey} {...starting} terminals={terminals} />
					)
				) : open !== null && isMain(open) ? (
					<MainTerminal
						key={open}
						terminals={terminals}
						terminal={open}
						trunk={trunk}
						onBack={phone ? () => onOpen(null) : null}
						onExit={() => onOpen(NEW, "replace")}
						onClose={() => {
							onOpen(NEW);
							terminals.close(open);
						}}
					/>
				) : queuedId !== null && queuedTalk === null ? (
					<QueuedTask
						key={open}
						id={queuedId}
						onBack={phone ? () => onOpen(null) : null}
						onLeft={() => onOpen(null, "replace")}
						onStarted={(id) => onOpen(id, "replace")}
						onOpen={onOpen}
					/>
				) : shelled !== null ? (
					shelledIn === null ? (
						<Missing
							what="conversation"
							onBack={phone ? () => onOpen(null) : null}
						/>
					) : (
						<ConversationTerminal
							key={shelledIn.id}
							terminals={terminals}
							conversation={shelledIn}
							trunk={trunk}
							onBack={phone ? () => onOpen(null) : null}
							onConversation={() =>
								showTerminal === null
									? onOpen(shelledIn.id)
									: showTerminal(shelledIn.id)
							}
							// Hidden first, so the conversation's pane starts no other.
							onExit={() => {
								terminals.hide();
								onOpen(shelledIn.id, "replace");
							}}
							onClose={() => {
								terminals.hide();
								terminals.close(shelledIn.id);
								onOpen(shelledIn.id);
							}}
						/>
					)
				) : open === ARCHIVED ? (
					<Archived
						tasks={tasks}
						conversations={conversations.filter((each) => each.archived)}
						here={here}
						agents={agents}
						onOpen={onOpen}
						onBack={phone ? () => onOpen(null) : null}
					/>
				) : shown === null ? (
					<Missing
						what="conversation"
						onBack={phone ? () => onOpen(null) : null}
					/>
				) : (
					<RunInTerminal
						value={
							shown.archived || showTerminal === null
								? null
								: (code) => {
										void terminals.run(shown.id, shown.task, code);
										showTerminal(shown.id);
									}
						}
					>
						<NextOfferContext value={nextOffer}>
							<Thread
								key={shown.id}
								drafts={drafts}
								conversation={shown}
								feed={feed}
								agent={agentName(agents, shown.agent)}
								task={shownTask}
								tasks={tasks}
								free={free}
								trunk={trunk}
								refusal={refusals.get(shown.id) ?? null}
								refuseIn={refuse}
								// On a phone, back to the list, so it is plain what became of it:
								// opening the next one in its place reads as a jump.
								onLeft={() =>
									phone
										? onOpen(null, "replace")
										: goOn(
												rowsOf(tasks, conversations, todos),
												open,
												lanesTaken(todos),
												(id) => onOpen(id, "replace"),
											)
								}
								onOpen={onOpen}
								onBack={phone ? () => onOpen(null) : null}
							/>
						</NextOfferContext>
					</RunInTerminal>
				)}
			</div>
			<TodoDialog todo={todo} onClose={() => setOpenedTodo(null)} />
			<Dialog
				open={openedTask !== null}
				onOpenChange={(open) => open || setOpenedTask(null)}
			>
				{task ? (
					<Task task={task} />
				) : (
					openedTask !== null && <FinishedByName name={openedTask} />
				)}
			</Dialog>
		</Board>
	);
});

/** Whether the page is in front, rather than behind another window or tab. */
function useInFront(): boolean {
	const [inFront, setInFront] = useState(true);
	useEffect(() => {
		const observer = new WindowBackgroundObserver();
		const check = () => setInFront(!observer.isBackgrounded());
		check();
		observer.events.on("change", check);
		return () => observer.dispose();
	}, []);
	return inFront;
}

/**
 * Marks `conversation` read while it shows on a page in front: once it is
 * opened, and again as each turn ends while you watch.
 */
function useRead(conversation: ConversationState | null): void {
	const inFront = useInFront();
	const expect = useExpect();
	const [marker] = useState(() => new ReadMarker());
	const id = conversation?.id ?? null;
	const unread = conversation?.unread ?? false;
	useEffect(() => {
		marker.mark(id, unread, inFront, expect);
	}, [marker, id, unread, inFront, expect]);
}

/** Marks a conversation read, and remembers the one the server refused. */
class ReadMarker {
	// The one whose marking was refused, which shows it unread again: that is
	// no new turn to mark read, and marking it again would go round for good.
	private refused: string | null = null;

	mark(
		id: string | null,
		unread: boolean,
		inFront: boolean,
		expect: ReturnType<typeof useExpect>,
	): void {
		if (this.refused === id) {
			this.refused = null;
			return;
		}
		if (id !== null && unread && inFront) {
			// Nothing to tell anyone: the dot stays until the next try.
			expect(id, { unread: false }, markUnread(id, false)).catch(() => {
				this.refused = id;
			});
		}
	}
}

/** In place of a conversation the address names and the page has none of. */
function Missing({
	what,
	onBack,
}: {
	what: string;
	/** Back to the list, on a phone; null beside a sidebar. */
	onBack: (() => void) | null;
}): JSX.Element {
	return (
		<>
			<TopBar
				leading={
					onBack !== null && (
						<BarButton label="Back to conversations" onClick={onBack}>
							<ChevronLeftIcon />
						</BarButton>
					)
				}
				title={`No such ${what}`}
			/>
			<p className="text-muted-foreground text-sm max-md:px-3">
				It may have ended, or the link may be wrong.
			</p>
		</>
	);
}
