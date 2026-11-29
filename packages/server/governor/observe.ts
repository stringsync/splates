import type { TaskRecord } from "../board";
import {
	type ConversationState,
	eventWaitOf,
	isQuotaError,
	isQuotaRefusalReply,
	type Message,
	type QueueSpot,
} from "../conversations";
import { type Need, need, stretches } from "../plans";
import type { Details } from "../tasks";
import { GOVERNOR_HOLD, governorHold } from "./admission";
import {
	attribute,
	nothingObserved,
	type Observed,
	UNATTRIBUTED,
} from "./attribution";

/**
 * What the governor's ledger (#4778) can add about one live task's process
 * tree: whether it wants CPU it is not getting, or pages in under memory
 * pressure. Until it lands, nothing is known and both stay false.
 */
export interface TreePressure {
	cpuStarved: boolean;
	memoryPaging: boolean;
}

/** One live task as sampled, with what it says beyond its category. */
export interface TaskSighting {
	observed: Observed;
	/** The card it waits on asks to run a command only because the machine is busy. */
	busyCard: boolean;
	/** Whether the task should count as live in this sample; false for stopped or orphaned worktrees with nothing pending. */
	live: boolean;
}

/** Why a queued start is held, as the queue's held conversation says. */
export type QueueHold = "cpu" | "memory" | "paused" | "starting";

/**
 * Sees live tasks and their conversations, remembering what each
 * conversation needs until it changes, since reading the cards in a reply
 * takes parsing it and most conversations stand still from one second to
 * the next.
 */
export class Observer {
	readonly #needs = new Map<string, { key: string; need: Need }>();

	/** Forgets every conversation not in `ids`, so the cache keeps only live ones. */
	keep(ids: ReadonlySet<string>): void {
		for (const id of this.#needs.keys()) {
			if (!ids.has(id)) {
				this.#needs.delete(id);
			}
		}
	}

	/** What `task`, run in `conversation` (null for an agent the page does not run), shows at `now`. */
	see(
		task: Details,
		conversation: ConversationState | null,
		{
			now,
			todos,
			pressure,
		}: {
			now: number;
			todos?: readonly TaskRecord[];
			pressure?: TreePressure | null;
		},
	): TaskSighting {
		const observed = nothingObserved();
		const needed = this.#need(task, conversation, now, todos);
		const last = conversation?.messages.at(-1);
		const turnRunning =
			conversation?.status === "running" || conversation?.status === "starting";
		const hold =
			!turnRunning && conversation?.queue != null
				? queueHold(conversation.queue)
				: null;
		const wait = turnRunning ? null : eventWaitOf(last);
		const signals = (conversation?.signals ?? []).filter(
			(each) => each.state === "waiting",
		);
		const todo =
			todos?.find(
				(each) =>
					(task.number !== null && each.id === task.number) ||
					each.takenBy === task.task,
			) ?? null;
		const rateLimited =
			signals.some((each) => isQuotaRestored(each.name)) ||
			(!turnRunning &&
				conversation !== null &&
				(spentLimit(conversation, now) ||
					(conversation.error !== null && isQuotaError(conversation.error)) ||
					isQuotaRefusalReply(last)));
		const cardWaiting =
			needed.kind === "waiting" &&
			(needed.why === "ask" ||
				needed.why === "review" ||
				needed.why === "questions");
		const failedWaiting =
			needed.kind === "waiting" && needed.why === "failed" && !rateLimited;
		const busyCard =
			cardWaiting && conversation !== null && asksBecauseBusy(last);
		observed.blocked =
			(!turnRunning && hasOpenBlockers(todo)) ||
			wait?.type === "task" ||
			signals.some((each) => !isQuotaRestored(each.name));
		observed.rateLimited = rateLimited;
		observed.memoryHeld = pressure?.memoryPaging === true || hold === "memory";
		observed.cpuHeld =
			pressure?.cpuStarved === true || wait?.type === "idle" || hold === "cpu";
		observed.mergeQueued = task.gate === "queued";
		observed.checking =
			task.gate === "running" ||
			task.status === "merging" ||
			(turnRunning && toolRunning(last)) ||
			backgroundRunning(conversation);
		observed.turnRunning =
			turnRunning ||
			hold === "starting" ||
			(conversation === null && (task.lease === "held" || task.dispatched));
		const idleAwaitingReply =
			conversation?.status === "idle" && attribute(observed) === UNATTRIBUTED;
		observed.awaitingPerson =
			cardWaiting || failedWaiting || hold === "paused" || idleAwaitingReply;
		const inactive =
			conversation === null
				? task.lease !== "held" && !task.dispatched
				: conversation.status === "stopped";
		const live = !inactive || attribute(observed) !== UNATTRIBUTED;
		return { observed, busyCard, live };
	}

	#need(
		task: Details,
		conversation: ConversationState | null,
		now: number,
		todos: readonly TaskRecord[] | undefined,
	): Need {
		if (conversation === null) {
			return need(task, null, now, todos);
		}
		const key = needKey(task, conversation);
		const known = this.#needs.get(conversation.id);
		if (known?.key === key) {
			return known.need;
		}
		const found = need(task, conversation, now, todos);
		this.#needs.set(conversation.id, { key, need: found });
		return found;
	}
}

/** Why a held queued start waits, from its conversation's queue spot. */
export function queueHold(spot: QueueSpot): QueueHold {
	if (governorHold(spot.reason)) {
		return spot.reason.startsWith(`${GOVERNOR_HOLD}: memory`)
			? "memory"
			: "cpu";
	}
	if (spot.reason === "machine busy") {
		const memory = spot.capacity?.memory ?? 0;
		return memory >= 0.9 ? "memory" : "cpu";
	}
	if (spot.reason === "paused") {
		return "paused";
	}
	return "starting";
}

/** Everything `need` reads of a conversation, so an unchanged one is not parsed again. */
function needKey(task: Details, conversation: ConversationState): string {
	const last = conversation.messages.at(-1);
	const parts = last?.parts ?? [];
	const chars = parts.reduce(
		(sum, part) => sum + (part.type === "text" ? part.text.length : 1),
		0,
	);
	return [
		conversation.status,
		conversation.ask?.at ?? "",
		conversation.messages.length,
		last?.role ?? "",
		parts.length,
		chars,
		task.plan?.length ?? 0,
		task.gate ?? "",
		task.mergeSince ?? "",
		task.status,
	].join("|");
}

function hasOpenBlockers(todo: TaskRecord | null): boolean {
	if (todo === null) {
		return false;
	}
	return (
		todo.blockedBy.length > 0 ||
		(todo.blockedElsewhere?.some(
			(each) => each.landed === undefined && each.lost !== true,
		) ??
			false)
	);
}

function backgroundRunning(conversation: ConversationState | null): boolean {
	return (
		conversation?.background.some((each) => each.state === "running") === true
	);
}

function isQuotaRestored(name: string): boolean {
	return name === "quota.restored" || name.endsWith(".quota.restored");
}

/** Whether a plan window the agent last reported is used up and not yet reset. */
function spentLimit(conversation: ConversationState, now: number): boolean {
	return conversation.usage.limits.some(
		(limit) =>
			limit.used >= 1 &&
			(limit.resets === null || Date.parse(limit.resets) > now),
	);
}

function toolRunning(message: Message | undefined): boolean {
	return (
		message?.parts.some(
			(part) =>
				part.type === "tool" &&
				(part.status === "in_progress" || part.status === "pending"),
		) === true
	);
}

/** Whether `message` ends on a run-command card whose only reason is a busy machine. */
function asksBecauseBusy(message: Message | undefined): boolean {
	if (message?.role !== "agent") {
		return false;
	}
	const text = message.parts
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
	if (!text.includes("Reason:")) {
		return false;
	}
	return stretches(text).some(
		(stretch) =>
			stretch.type === "permission" &&
			stretch.permission.action === "run-command" &&
			stretch.permission.reason === "busy",
	);
}
