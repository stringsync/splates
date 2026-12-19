import type { ThreadMessageLike } from "@assistant-ui/react";
import { parseInlineArtifactRef } from "@splates/server/artifacts/browser";
import type {
	ConversationState,
	Message,
	Part,
	SlotEvent,
} from "@splates/server/conversations";
import type { TaskReport } from "@splates/server/plans/browser";
import type { Event } from "@splates/server/records";
import { isEscalation } from "@splates/server/records/browser";
import { useReactive } from "core/react";
import { Duration } from "core/time";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAged } from "./aged";
import type { UploadProgress } from "./api";
import { isWaitCommand } from "./background-commands";
import { cardPart } from "./card-part";
import { conversationAttachment } from "./conversation-api";
import type { ConversationFeed } from "./conversation-feed";
import { carriesOn } from "./directives";
import { evalRunId } from "./eval-live";
import { heldPrompt } from "./held-prompt";
import { failed } from "./reply-endings";
import { heldAfter, messageOf, queuesNow } from "./sending";
import { probeId, signalId } from "./signal-of";
import { supersedeQueues } from "./superseded-queues";
import {
	conversionCacheFor,
	evictConversions,
} from "./thread-conversion-cache";
import { replied, withEscalation, withoutQueuedBars } from "./thread-reply";
import { turnsOf } from "./thread-turns";
import { unsentLikes } from "./unsent-likes";
import { replyDue, stretchesOf } from "./work";
import {
	milestonesFor,
	type WorkflowMilestone,
	workflowMilestonesOf,
} from "./workflow-milestones";

/** One part of a message as assistant-ui takes it. */
type LikePart = Exclude<ThreadMessageLike["content"], string>[number];

/**
 * What a conversation's thread shows: its messages as assistant-ui takes
 * them, with the reply's place held while the agent has yet to speak. A
 * running turn's queue stays out, for the panel above the composer.
 */
export function useThreadMessages(
	conversation: ConversationState,
	feed: ConversationFeed,
	queuedTarget: number | null = null,
): ThreadMessages {
	const { id, status } = conversation;
	const running = status === "running";
	// The last message is still being written while the agent works. An agent
	// starting is coming back to answer a prompt, never to go on with the turn
	// it last ended, which a lost connection may have cut short.
	const writing = status === "running";
	// What waits for the turn's end, which the person can take back.
	// When the agent is starting (not running in queue mode), a prompt looks
	// sent for a moment before softening to the inline queued state; when the
	// agent is running without steering, it shows as queued right away.
	const allQueued = useMemo(
		() => conversation.messages.filter((each) => each.queued),
		[conversation.messages],
	);
	const { young: youngQueued, aged: queued } = useAged(
		feed,
		allQueued,
		(each) => (each.at === null ? null : Date.parse(each.at)),
		heldAfter(queuesNow(conversation)),
	);
	const sendingNow = useReactive(feed, (feed) => feed.sending.get(id), [
		"changed",
	]);
	const unsentNow = useReactive(feed, (feed) => feed.unsent.get(id), [
		"changed",
	]);
	// The latest words wait a moment to show as the reply: shown again once due.
	const latest = conversation.messages.findLast((each) => !each.queued);
	const due = writing && latest?.role === "agent" ? replyDue(latest) : null;
	const [shown, show] = useState(0);
	useEffect(() => {
		const wait = due === null ? 0 : due - feed.wall.now();
		if (wait <= 0) {
			return;
		}
		const timer = feed.timer.setTimeout(
			() => show((times) => times + 1),
			Duration.ms(wait),
		);
		return () => timer.dispose();
	}, [due, feed]);
	const built = useMemo(() => {
		void shown;
		// Listing text omits work and thoughts, so it cannot anchor the initial history.
		if (conversation.summary) {
			return { all: [], last: undefined };
		}
		const now = feed.wall.now();
		const starting = conversation.status === "starting";
		// Held for a queued task, its agent waits for the task to start: what
		// it will be asked opens the thread, waiting as any prompt does for an
		// agent starting, with whatever the person said to it meanwhile after.
		const held = conversation.heldForTask;
		const kept = conversation.messages.filter(
			(each) => !each.queued || youngQueued.includes(each),
		);
		const said =
			held === null
				? kept
				: [heldPrompt(held, conversation.createdAt), ...kept];
		const happened = turnsOf(said, conversation.events);
		const milestones = workflowMilestonesOf(said);
		const cardsIn = cardsOf(said, [
			...conversation.signals.map((wait) => ({
				id: signalId(wait.id),
				startedAt: wait.startedAt,
			})),
			...(conversation.probes ?? []).map((probe) => ({
				id: probeId(probe.name, probe.startedAt),
				startedAt: probe.startedAt,
			})),
			...(conversation.evals ?? []).map((run) => ({
				id: evalRunId(run.name),
				startedAt: run.startedAt,
			})),
		]);
		// An agent starting again may carry on the turn its last message holds.
		const resumed = starting
			? said.findLastIndex((each) => each.role === "agent")
			: -1;
		const waitBackground = conversation.background.some(
			(each) => each.state === "running" && isWaitCommand(each.command),
		);
		const liked = supersedeQueues(
			said.map((message, index) =>
				like(
					message,
					index,
					conversation.id,
					!writing || index < said.length - 1,
					said[index - 1]?.sentAt ?? said[index - 1]?.at ?? message.at,
					now,
					conversation.lastTask,
					happened[index],
					writing &&
						index === said.length - 1 &&
						conversation.ask?.type === "permission"
						? conversation.ask.at
						: null,
					said[index + 1]?.steered === true || index === resumed,
					cardsIn[index],
					waitBackground,
					conversation.reconnecting === true && index === said.length - 1,
					null,
					false,
					null,
					milestonesFor(message, milestones),
				),
			),
		);
		// The reply's place while the agent has yet to say anything, under the
		// id the reply will take: assistant-ui's own placeholder has an id of its
		// own, so the reply would mount afresh in its place and fade in again.
		// It holds the work row already, so the
		// agent's first move fills that row rather than putting one in its place.
		const prompt = said.at(-1);
		const thread =
			prompt?.role !== "user"
				? liked
				: !(running || starting || held !== null)
					? liked
					: [
							...liked,
							like(
								{
									role: "agent",
									parts: [],
									plan: null,
									at: null,
									until: null,
								},
								said.length,
								conversation.id,
								false,
								prompt.sentAt ?? prompt.at,
								now,
								null,
								happened[said.length],
							),
						];
		// Queued messages stay inline at the bottom of the thread in muted
		// bubbles with quiet inline controls while the turn runs or the agent
		// is starting, held, stopped, or failed.
		const inlineQueued =
			starting ||
			held !== null ||
			running ||
			status === "stopped" ||
			status === "failed";
		const ended = failed(thread, conversation);
		const slotted = withSlots(ended, conversation.id, conversation.slots ?? []);
		const lined =
			queued.length === 0
				? slotted
				: [
						...slotted,
						...queued.map((message, at) =>
							like(
								message,
								slotted.length + at,
								conversation.id,
								true,
								message.at,
								now,
								null,
								[],
								null,
								false,
								[],
								false,
								false,
								inlineQueued
									? {
											index: allQueued.indexOf(message),
											first: at === 0,
											message,
										}
									: null,
							),
						),
					];
		// In-flight messages stay inline in the thread with SendingLine beneath;
		// when the agent queues new sends, style them as muted queued bubbles
		// immediately so confirming them never flickers or jumps.
		const pendingQueues = queuesNow(conversation);
		const sendingList = sendingNow ?? [];
		const all = [
			...lined,
			...sendingList.map((each, at) =>
				like(
					messageOf(each),
					lined.length + at,
					conversation.id,
					true,
					null,
					now,
					null,
					[],
					null,
					false,
					[],
					false,
					false,
					null,
					pendingQueues,
					each.upload
						? { upload: each.upload, cancel: each.cancel ?? null }
						: null,
				),
			),
			// What the server refused stays under its bubble, saying why.
			...unsentLikes(
				unsentNow ?? [],
				lined.length + sendingList.length,
				conversation.id,
			),
		];
		const lingering = queued.length > 0;
		const lastNonSlot = (list: readonly ThreadMessageLike[]) =>
			list.findLast((each) => each.metadata?.custom?.slot !== true);
		return {
			all,
			last: lingering ? lastNonSlot(ended) : lastNonSlot(lined),
		};
	}, [
		conversation.summary,
		conversation.messages,
		conversation.status,
		conversation.heldForTask,
		conversation.createdAt,
		conversation.ask,
		conversation.events,
		conversation.slots,
		conversation.signals,
		conversation.probes,
		conversation.id,
		conversation.lastTask,
		conversation.error,
		conversation.queue,
		writing,
		running,
		shown,
		feed,
		status,
		allQueued,
		youngQueued,
		queued,
		sendingNow,
		unsentNow,
		conversation,
	]);
	const { all: messages, last } = built;
	// Its last word asks questions, escalates, or asks for a review, or it
	// asks as it works: the card takes the focus, not the composer, unless it
	// holds a draft. What is queued after it asks nothing.
	const asking =
		conversation.ask !== null ||
		(last?.role === "assistant" &&
			typeof last.content !== "string" &&
			last.content.some(
				(part) =>
					part.type === "data-questions" ||
					part.type === "data-review" ||
					(part.type === "data-event" &&
						isEscalation((part.data as { event: Event }).event)) ||
					(part.type === "data-report" &&
						(part.data as { report: TaskReport }).report.ending ===
							"escalated"),
			));
	const [first, setFirst] = useState<string | null>(
		() => messages[windowStart(messages, null)]?.id ?? null,
	);
	const targetIndex =
		queuedTarget === null ? -1 : messageWithQueued(messages, queuedTarget);
	const targetId =
		targetIndex >= 0 ? (messages[targetIndex]?.id ?? null) : null;
	const currentStart = windowStart(messages, first);
	const start =
		targetId === null
			? currentStart
			: Math.min(currentStart, windowStart(messages, targetId));
	useEffect(() => {
		if (start < currentStart || (first === null && messages.length > 0)) {
			setFirst(messages[start]?.id ?? null);
		}
	}, [currentStart, first, messages, start]);
	const loadEarlier = useCallback(async () => {
		setFirst(messages[windowStart(messages, first, 20)]?.id ?? null);
	}, [messages, first]);
	const visible = useMemo(() => messages.slice(start), [messages, start]);
	return {
		running,
		writing,
		queued,
		messages: visible,
		asking,
		hasEarlier: start > 0,
		loadEarlier,
	};
}

/** What `useThreadMessages` gives a thread. */
export interface ThreadMessages {
	hasEarlier: boolean;
	loadEarlier: () => Promise<void>;
	/** Whether the agent is at work. */
	running: boolean;
	/** Whether the last message is still being written. */
	writing: boolean;
	/** What waits for the turn's end, above the composer while it runs. */
	queued: Message[];
	messages: ThreadMessageLike[];
	/** Whether a card asks the person something, to take the focus. */
	asking: boolean;
}

/** Index of the message containing a successful `queue add` event for `task`, or -1. */
function messageWithQueued(
	messages: readonly ThreadMessageLike[],
	task: number,
): number {
	return messages.findIndex(
		(message) =>
			typeof message.content !== "string" &&
			message.content.some((part) => {
				if (part.type !== "data-event") {
					return false;
				}
				const event = (part.data as { event?: Event }).event;
				return (
					event?.action === "queue add" &&
					event.reason === null &&
					event.tasks.some((each) => each.id === task)
				);
			}),
	);
}

/** Start at a whole turn; once revealed, history stays mounted as new turns arrive. */
export function windowStart(
	messages: readonly ThreadMessageLike[],
	first: string | null,
	earlier = 0,
): number {
	const turns = messages.flatMap((message, index) =>
		index === 0 || (message.role === "user" && !carriesOn(message))
			? [index]
			: [],
	);
	let start = turns[Math.max(0, turns.length - 20)] ?? 0;
	const index = messages.findIndex((message) => message.id === first);
	if (index >= 0) {
		const turn = turns.findLast((at) => at <= index) ?? 0;
		start = Math.min(start, turn);
	}
	return turns[Math.max(0, turns.indexOf(start) - earlier)] ?? 0;
}

export { evictConversions };

/**
 * Pre-populates settled message conversions for a preloaded conversation so
 * opening it skips card parsing and work-stretch grouping. Skips user messages
 * with attachments so attachment URLs always resolve against the active project.
 */
export function warmConversions(conversation: ConversationState): void {
	if (conversation.summary === true || conversation.status === "running") {
		return;
	}
	const kept = conversation.messages.filter((each) => !each.queued);
	const said =
		conversation.heldForTask === null
			? kept
			: [heldPrompt(conversation.heldForTask, conversation.createdAt), ...kept];
	const happened = turnsOf(said, conversation.events);
	const milestones = workflowMilestonesOf(said);
	const cardsIn = cardsOf(said, [
		...conversation.signals.map((wait) => ({
			id: signalId(wait.id),
			startedAt: wait.startedAt,
		})),
		...(conversation.probes ?? []).map((probe) => ({
			id: probeId(probe.name, probe.startedAt),
			startedAt: probe.startedAt,
		})),
		...(conversation.evals ?? []).map((run) => ({
			id: evalRunId(run.name),
			startedAt: run.startedAt,
		})),
	]);
	const waitBackground = conversation.background.some(
		(each) => each.state === "running" && isWaitCommand(each.command),
	);
	for (let index = 0; index < said.length; index++) {
		const message = said[index];
		if (message === undefined) {
			continue;
		}
		if (
			message.role === "user" &&
			message.parts.some(
				(part) => part.type === "image" || part.type === "file",
			)
		) {
			continue;
		}
		like(
			message,
			index,
			conversation.id,
			true,
			said[index - 1]?.sentAt ?? said[index - 1]?.at ?? message.at,
			Number.POSITIVE_INFINITY,
			conversation.lastTask,
			happened[index],
			null,
			said[index + 1]?.steered === true,
			cardsIn[index],
			waitBackground,
			conversation.reconnecting === true && index === said.length - 1,
			null,
			false,
			null,
			milestonesFor(message, milestones),
		);
	}
}

/** Reuse a source message's conversion until a displayed input changes. */
export function like(...args: Parameters<typeof convert>): ThreadMessageLike {
	const [
		message,
		index,
		conversation,
		settled = true,
		began = message.at,
		now = Number.POSITIVE_INFINITY,
		task = null,
		events = [],
		waiting = null,
		cut = false,
		cards = [],
		waitBackground = false,
		reconnecting = false,
		queuedInfo = null,
		queuedPending = false,
		sendingUpload = null,
		milestones,
	] = args;
	const cache = conversionCacheFor(conversation);
	const milestoneInputs =
		milestones === undefined || milestones.size === 0
			? []
			: Array.from(
					milestones,
					([toolId, item]) => `${toolId}:${item.key}:${item.label}`,
				);
	const inputs = [
		index,
		settled,
		began,
		settled ? null : now,
		task,
		waiting,
		cut,
		waitBackground,
		reconnecting,
		queuedInfo?.index ?? null,
		queuedInfo?.first ?? false,
		queuedPending,
		sendingUpload?.upload.uploaded ?? null,
		sendingUpload?.upload.total ?? null,
		milestones === undefined ? -1 : milestoneInputs.length,
		...milestoneInputs,
		cards.length,
		...cards,
		...events,
	];
	const previous = cache.get(message);
	if (
		previous !== undefined &&
		previous.args.length === inputs.length &&
		inputs.every((input, at) => input === previous.args[at])
	) {
		return previous.value;
	}
	const value = convert(...args);
	cache.set(message, { args: inputs, value });
	return value;
}

/**
 * A message as assistant-ui takes one, the one place ACP's shape meets
 * assistant-ui's. An agent's turn is what it said, a `data-work` part for
 * each run of work between, its reply the last thing it said, and a
 * `data-stopped` part when the person stopped it.
 */
function convert(
	message: Message,
	index: number,
	/** The conversation it is in, to read its images from. */
	conversation: string,
	settled = true,
	/** When the turn began: the person's prompt it answers. */
	began: string | null = message.at,
	/** The clock, as epoch ms, the latest words of a turn still going wait on. */
	now = Number.POSITIVE_INFINITY,
	/** The task it runs in, or last ran in. */
	task: string | null = null,
	/** What splates did at the agent's word in this turn, oldest first. */
	events: readonly Event[] = [],
	waiting: string | null = null,
	/** Its turn went on past it, steered into or carried on by an agent coming back. */
	cut = false,
	/** The progress cards that began in this message, as `<time> <id>`. */
	cards: readonly string[] = [],
	/** Whether a backgrounded splates wait command is still running in this conversation. */
	waitBackground = false,
	reconnecting = false,
	/** Server-confirmed queue metadata when this user message waits inline in the thread. */
	queuedInfo: { index: number; first: boolean; message: Message } | null = null,
	/** Optimistic in-flight send to a conversation whose running turn will queue it. */
	queuedPending = false,
	/** In-flight chunked upload progress and cancel callback for a pending user message. */
	sendingUpload: {
		upload: UploadProgress;
		cancel: (() => void) | null;
	} | null = null,
	/** Conversation-scoped workflow milestones for this message's tools. */
	milestones?: ReadonlyMap<string, WorkflowMilestone>,
): ThreadMessageLike {
	const id = String(index);
	if (message.role === "user") {
		return {
			id,
			role: "user",
			content: message.parts.flatMap((part) =>
				part.type === "text"
					? [{ type: "text" as const, text: part.text }]
					: [],
			),
			// Shown as tiles above the words, each opening full size.
			attachments: message.parts
				.flatMap((part) =>
					part.type === "image" || part.type === "file" ? [part] : [],
				)
				.map((part, at) => attached(conversation, part, at)),
			// Marked as taken into the turn the agent was running or as said
			// into the mic, and stamped with when it was sent.
			metadata: {
				custom: {
					steered: message.steered ?? false,
					at: message.at,
					told: message.told ?? null,
					dictated: message.dictated ?? false,
					sending: message.sending ?? null,
					pending: message.sending !== undefined,
					queued: queuedInfo,
					queuedPending,
					sendingUpload,
				},
			},
		};
	}
	// Its work and the words it said along the way. Every finished text stretch
	// is read for cards: earlier stretches once something follows them, and the
	// last stretch once the turn is over (stopped or cut short counts as over).
	const going =
		!settled &&
		message.stopped === undefined &&
		message.interrupted === undefined;
	const embedded = embeddedArtifacts(message);
	const visibleEvents =
		embedded.size === 0
			? events
			: events.filter(
					(event) =>
						!(
							event.action === "artifact add" &&
							event.reason === null &&
							embedded.has(`${event.name}\0${event.version}`)
						),
				);
	const all = stretchesOf(
		message,
		began,
		going,
		now,
		visibleEvents,
		waiting,
		cut || message.stopped !== undefined || message.interrupted !== undefined,
		cards.map((card) => {
			const space = card.indexOf(" ");
			return { at: card.slice(0, space), id: card.slice(space + 1) };
		}),
		milestones,
	);
	const said = (text: string, done: boolean): LikePart[] =>
		replied(text, done, { task });
	return {
		id,
		role: "assistant",
		// Stamped with when it last moved, once it has stopped moving.
		metadata: {
			custom: {
				at: !going ? (message.until ?? message.at) : null,
				going,
			},
		},
		content: [
			...withoutQueuedBars(
				withEscalation(
					all.flatMap((stretch, at): LikePart[] =>
						stretch.type === "work"
							? [{ type: "data-work", data: { work: stretch.work } }]
							: stretch.type === "event"
								? [
										{
											type: "data-event",
											data: {
												event: stretch.event,
												also: stretch.also,
												going,
												waitBackground,
											},
										},
									]
								: stretch.type === "compaction"
									? [
											{
												type: "data-compaction",
												data: { compaction: stretch.compaction, going },
											},
										]
									: stretch.type === "progress"
										? [cardPart(stretch.id)]
										: stretch.type === "background"
											? [
													{
														type: "data-background",
														data: { tool: stretch.tool },
													},
												]
											: stretch.type === "milestone"
												? [
														{
															type: "data-workflow-milestone",
															data: { milestone: stretch.milestone },
														},
													]
												: said(stretch.text, !going || at < all.length - 1),
					),
				),
			),
			...(message.stopped === undefined
				? []
				: [{ type: "data-stopped" as const, data: { at: message.stopped } }]),
			...(message.interrupted === undefined
				? []
				: [
						{
							type: "data-interrupted" as const,
							data: {
								at: message.interrupted,
								...(reconnecting ? { reconnecting: true as const } : {}),
							},
						},
					]),
		],
	};
}

/** Artifacts already embedded inline in `message`'s text via auto-capture. */
function embeddedArtifacts(message: Message): Set<string> {
	const found = new Set<string>();
	for (const part of message.parts) {
		if (part.type !== "text" || !part.text.includes("#splates-artifact=")) {
			continue;
		}
		for (const match of part.text.matchAll(
			/!\[[^\]]*\]\((?:<)?(#splates-artifact=[^)\s>]+)(?:>)?/g,
		)) {
			const parsed = parseInlineArtifactRef(match[1] ?? "");
			if (parsed !== null) {
				found.add(`${parsed.name}\0${parsed.version}`);
			}
		}
	}
	return found;
}

/**
 * Interleaves slot acquisition/release events chronologically among `messages`
 * by timestamp so each appears at the exact point in the thread it happened.
 */
function withSlots(
	messages: readonly ThreadMessageLike[],
	conversation: string,
	slots: readonly SlotEvent[],
): ThreadMessageLike[] {
	if (slots.length === 0) {
		return [...messages];
	}
	const out: ThreadMessageLike[] = [];
	let slotIndex = 0;
	const slotMessage = (event: SlotEvent, index: number): ThreadMessageLike => ({
		id: `${conversation}:slot:${index}`,
		role: "assistant",
		metadata: { custom: { at: event.at, slot: true } },
		content: [{ type: "data-slot", data: { event } }],
	});
	const messageAt = (message: ThreadMessageLike): string | null => {
		const at = message.metadata?.custom?.at;
		return typeof at === "string" ? at : null;
	};
	for (const message of messages) {
		const at = messageAt(message);
		while (slotIndex < slots.length) {
			const next = slots[slotIndex];
			if (next === undefined) {
				break;
			}
			// Initial acquire sits before the first message; later ones sit after
			// any message timestamped at or before the event.
			if (at !== null && next.at < at) {
				out.push(slotMessage(next, slotIndex));
				slotIndex += 1;
			} else {
				break;
			}
		}
		out.push(message);
	}
	while (slotIndex < slots.length) {
		const next = slots[slotIndex];
		if (next !== undefined) {
			out.push(slotMessage(next, slotIndex));
		}
		slotIndex += 1;
	}
	return out;
}

/**
 * The progress cards that began in each message, as `<time> <id>`: a card
 * sits in the agent message that was the latest to begin by its start, or the
 * first agent message when it began before any.
 */
function cardsOf(
	messages: readonly Message[],
	progress: readonly { id: string; startedAt: string }[],
): string[][] {
	const out = messages.map((): string[] => []);
	const agents = messages.flatMap((message, index) =>
		message.role === "agent" ? [index] : [],
	);
	for (const card of progress) {
		const at =
			agents.findLast((index) => {
				const began = messages[index]?.at;
				return began != null && began <= card.startedAt;
			}) ?? agents[0];
		out[at ?? -1]?.push(`${card.startedAt} ${card.id}`);
	}
	return out;
}

/**
 * A file the person sent, as assistant-ui shows an attachment, keyed by `at`,
 * its place among the message's files: a file is named for what is in it, so
 * one sent twice in a message has one name, and assistant-ui throws on a key
 * it sees twice.
 */
function attached(
	conversation: string,
	part: Extract<Part, { type: "image" | "file" }>,
	at: number,
): NonNullable<ThreadMessageLike["attachments"]>[number] {
	const url = conversationAttachment(conversation, part);
	return {
		id: `${at}:${part.name}`,
		type: part.type,
		name: part.type === "file" ? part.title : part.name,
		contentType: part.mimeType,
		status: { type: "complete" },
		content:
			part.type === "image"
				? [{ type: "image", image: url }]
				: [
						{
							type: "file",
							data: url,
							mimeType: part.mimeType,
							filename: part.title,
							sourceType: "url",
						},
					],
	};
}
