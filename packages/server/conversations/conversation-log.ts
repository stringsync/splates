import type * as acp from "@agentclientprotocol/sdk";
import { Dispatcher, type Eventful } from "core/events";
import { Duration, Throttler, type Timer } from "core/time";
import type { ProcessHandle } from "../agents";
import {
	agentTurn,
	endBackground,
	fold,
	foldBackground,
	result,
	tally,
	toolIn,
} from "../agents";
import { applyArtifact } from "../artifacts";
import { finishObservation } from "../models";
import type { Log } from "../storage";
import { compacted } from "./compact";
import { applyCapturedMedia } from "./conversation-media";
import type { Entry } from "./entry";
import { delivered, said, sent, takeBack } from "./messages";
import {
	type Ask,
	applySlot,
	blank,
	type ConversationState,
	callerAfter,
	lifted,
	runOn,
	switched,
} from "./state";

/** How often a live conversation's log is saved while the agent streams. */
const SAVE_EVERY = Duration.ms(500);

/** How many entries joining its updates must save before a log read back is rewritten. */
const COMPACT_AT = 1000;

// Raise it with any change to the entries, their `seq`s or the frame
// numbering that a log of the last format would be misread by: a
// conversation left running under another is stopped on restart, not
// resumed.
/** The log format this version reads and writes. */
export const LOG_FORMAT = 1;

/** What a `ConversationLog` says of its saves. */
interface ConversationLogEvents extends Record<string, unknown> {
	/** A save reached the log: `savedThrough` may have moved. */
	saved: undefined;
}

/**
 * A conversation's log, an entry each: `write` each entry as it happens,
 * and `replay` the log to read the conversation back.
 */
export class ConversationLog implements Eventful<ConversationLogEvents> {
	// Appended a little behind what happens, so an agent streaming chunks does
	// not write a line each. Each entry carries the seq of the agent's frame
	// being handled as it was written, so a server started again knows
	// where its process's replay carries on from, and acks the worker only for
	// what the log holds.
	private readonly dispatcher = new Dispatcher<ConversationLogEvents>();
	readonly events = this.dispatcher.events;
	/** The entries not yet appended to the log, each with its seq. */
	private readonly unsaved: { entry: Entry; seq: number }[] = [];
	private saving: Promise<void> = Promise.resolve();
	private readonly saves: Throttler;
	/** The seq of the agent's frame being handled; 0 before the first. */
	private seq = 0;
	/** The seq of the last entry the log holds. */
	private lastSaved = 0;
	/** Raised at each new process, so a save of the last one's entries moves no seq of this one's. */
	private process = 0;

	constructor(
		readonly log: Log<Entry>,
		timer: Timer,
	) {
		this.saves = new Throttler(timer, SAVE_EVERY);
	}

	/**
	 * The highest seq every entry at or under which the log holds: the seq
	 * before the first unsaved entry, or the last saved one with none unsaved.
	 */
	get savedThrough(): number {
		const first = this.unsaved[0];
		return first === undefined ? this.lastSaved : Math.max(0, first.seq - 1);
	}

	/** Stamps what is written from now on with frame `seq`. */
	heard(seq: number): void {
		this.seq = seq;
	}

	/**
	 * Call as a new process starts in the conversation, before its first
	 * frame: `savedThrough` then counts only that process's frames.
	 */
	relaunched(): void {
		// A new process numbers its frames from 1. Left at the last one's,
		// `savedThrough` would ack the worker frames the log never wrote,
		// and a restart would take the process back at a seq short of
		// where the worker's replay starts, hanging up at every reconnect.
		this.seq = 0;
		this.lastSaved = 0;
		this.process += 1;
		for (const each of this.unsaved) {
			each.seq = 0;
		}
	}

	/**
	 * What the log adds up to, read back: the conversation as its entries
	 * left it, stopped, whatever it was doing, unless its process is still
	 * out there (`live`), in which case it is left as it stands for whoever
	 * takes the process back, or `stopped` once nobody can. Null for a log
	 * that does not start one.
	 */
	async replay(): Promise<Replayed | null> {
		const read = await this.log.replay();
		const entries = compacted(read);
		// Written before saves joined updates, or by an agent streaming one
		// tool call's input faster than a save, the log is rewritten short.
		if (read.length - entries.length >= COMPACT_AT) {
			await this.log.compact(compacted);
		}
		const start = entries[0];
		if (start?.kind !== "start") {
			return null;
		}
		const state = blank(
			start.id,
			start.agent,
			start.task,
			start.createdAt,
			start.base,
			start.caller,
			start.assigned,
			start.startedBy ?? null,
			start.scratch === true,
		);
		state.skill = start.skill ?? null;
		state.automatic = start.automatic ?? start.capped ?? false;
		state.heldForTask = start.heldForTask ?? start.queued ?? null;
		state.queuedTask = start.queuedTask ?? null;
		if (start.automation !== undefined) {
			state.automation = start.automation;
		}
		if (start.ship !== undefined) {
			state.ship = start.ship;
		}
		if (start.handedOffFrom !== undefined) {
			state.handedOffFrom = { ...start.handedOffFrom };
		}
		if (start.handoffChain !== undefined && start.handoffChain.length > 0) {
			state.handoffChain = [...start.handoffChain];
		}
		const replayed: Replayed = {
			state,
			session: null,
			model: null,
			sessionCwd: start.cwd ?? null,
			cwd: start.cwd ?? null,
			previousTasks: [],
			picks: {},
			live: null,
			running: false,
			last: null,
		};
		let launched: Extract<Entry, { kind: "launched" }> | null = null;
		let requests: { id: number; method: string }[] = [];
		/** The prompt request a turn runs on, until the turn ends. */
		let prompt: number | null = null;
		let ask: { rpc: acp.JsonRpcId | null; ask: Ask } | null = null;
		let tells = false;
		let seq = 0;
		// Asked for at a start, until a session opens with them.
		let requested: Record<string, string> = {};
		// Said while it started, with no turn yet to take it.
		let unsaid = false;
		for (const entry of entries) {
			if ("at" in entry && typeof entry.at === "string") {
				replayed.last = entry.at;
			}
			if (entry.kind === "update" && entry.until !== undefined) {
				replayed.last = entry.until;
			}
			seq = Math.max(seq, entry.seq ?? 0);
			if (entry.kind === "prompt") {
				state.messages.push({
					...said(entry.text, entry.at ?? null, [
						...(entry.images ?? []).map(
							(image) => ({ type: "image", ...image }) as const,
						),
						...(entry.files ?? []).map(
							(file) => ({ type: "file", ...file }) as const,
						),
					]),
					...(entry.queued ? { queued: true } : {}),
					...(entry.steered ? { steered: true } : {}),
					...(entry.told === undefined ? {} : { told: entry.told }),
					...(entry.dictated ? { dictated: true } : {}),
					...(entry.id === undefined ? {} : { id: entry.id }),
				});
				unsaid ||= entry.queued === true && !replayed.running;
			} else if (entry.kind === "sent") {
				delivered(state.messages, entry.count, entry.at);
				unsaid = false;
			} else if (entry.kind === "stopped") {
				agentTurn(state, entry.at).stopped = entry.at;
			} else if (entry.kind === "interrupted") {
				agentTurn(state, entry.at).interrupted = entry.at;
			} else if (entry.kind === "unqueue") {
				takeBack(state.messages, entry.index);
			} else if (entry.kind === "update") {
				fold(state, entry.update, entry.at ?? null);
				if (entry.until !== undefined) {
					agentTurn(state, entry.until);
				}
				tells ||= result(entry.update);
			} else if (entry.kind === "observed-turn") {
				state.usage.opencode?.turns.push(entry.turn);
			} else if (entry.kind === "usage") {
				tally(state, entry.usage);
			} else if (entry.kind === "limits") {
				if (entry.limits.length > 0) {
					state.usage.limits = [...entry.limits];
				}
			} else if (entry.kind === "model-request") {
				replayed.model = entry.model;
			} else if (entry.kind === "auto-pick") {
				state.autoPick =
					entry.lifted === true
						? lifted(state.autoPick, entry.pick)
						: { ...entry.pick, overridden: false };
			} else if (entry.kind === "auto-pick-switch") {
				state.autoPick = switched(state, entry.on, entry.keepModel === true);
			} else if (entry.kind === "override") {
				// Recorded for the stats; Autopick stays as it was.
			} else if (entry.kind === "picks-request") {
				requested = entry.picks;
			} else if (entry.kind === "agent") {
				runOn(state, entry.agent);
			} else if (entry.kind === "held-for-task") {
				state.heldForTask = entry.heldForTask;
			} else if (entry.kind === "queued") {
				state.heldForTask = entry.queued;
			} else if (entry.kind === "queued-task") {
				state.queuedTask = entry.queuedTask;
			} else if (entry.kind === "session") {
				replayed.session = entry.session;
				replayed.sessionCwd = entry.cwd ?? replayed.sessionCwd;
			} else if (entry.kind === "task") {
				if (entry.task === null) {
					replayed.previousTasks = [];
				} else if (entry.returned === true) {
					replayed.previousTasks = replayed.previousTasks.filter(
						(each) => each !== entry.task,
					);
				} else if (state.task !== null && state.task !== entry.task) {
					replayed.previousTasks = [
						...replayed.previousTasks.filter(
							(each) => each !== state.task && each !== entry.task,
						),
						state.task,
					];
				} else {
					replayed.previousTasks = replayed.previousTasks.filter(
						(each) => each !== entry.task,
					);
				}
				state.lastCaller = callerAfter(state, entry.task, entry.caller ?? null);
				state.task = entry.task;
				state.lastTask = entry.task ?? state.lastTask;
				state.lastBase =
					entry.task === null ? state.lastBase : (entry.base ?? null);
				replayed.cwd = entry.cwd;
			} else if (entry.kind === "auto-queued") {
				if (entry.autoQueued) {
					state.lastAutoQueued = true;
				} else {
					delete state.lastAutoQueued;
				}
			} else if (entry.kind === "settings") {
				state.settings = entry.settings;
				requested = {};
			} else if (entry.kind === "archive") {
				state.archived = entry.archived;
				state.archivedWith = entry.archived ? (entry.with ?? null) : null;
				state.archivedAt = entry.archived ? (entry.at ?? null) : null;
				if (entry.archived) {
					delete state.archiveAfterMerge;
				}
			} else if (entry.kind === "archive-after-merge") {
				if (entry.armed) {
					state.archiveAfterMerge = true;
				} else {
					delete state.archiveAfterMerge;
				}
			} else if (entry.kind === "handed-off") {
				state.handedOffTo = entry.to;
				if (entry.reason !== undefined) {
					state.handedOffReason = entry.reason;
				}
			} else if (entry.kind === "rename") {
				state.name = entry.name;
			} else if (entry.kind === "slot") {
				applySlot(state, entry.event);
			} else if (entry.kind === "rig") {
				state.rig = entry.rig;
			} else if (entry.kind === "pin") {
				state.pinned = entry.pinned;
			} else if (entry.kind === "parent") {
				state.parent = entry.parent;
				// Moved, it is cut loose from whoever started it or added its task.
				state.startedBy = null;
				state.lastCaller = null;
			} else if (entry.kind === "unread") {
				state.unread = entry.unread;
				if (!entry.unread) {
					state.seen = sent(state.messages);
				}
			} else if (entry.kind === "read") {
				state.read = entry.read;
			} else if (entry.kind === "visit") {
				state.visited = entry.at;
			} else if (entry.kind === "reminder") {
				state.reminders = [...state.reminders, entry.reminder];
			} else if (entry.kind === "checkpoint") {
				state.checkpoint = entry.checkpoint;
				state.budgetStop = entry.budget ?? null;
			} else if (entry.kind === "flags") {
				const tool = toolIn(state, entry.tool);
				if (tool !== null) {
					tool.flags = entry.flags;
				}
			} else if (entry.kind === "decision") {
				const tool = toolIn(state, entry.tool);
				if (tool !== null) {
					tool.decision = entry.decision;
				}
			} else if (entry.kind === "signal") {
				const at = state.signals.findIndex((one) => one.id === entry.wait.id);
				if (at >= 0) {
					state.signals[at] = entry.wait;
				} else {
					state.signals.push(entry.wait);
				}
			} else if (entry.kind === "probe") {
				const { probe } = entry;
				const at = state.probes.findIndex(
					(one) => one.name === probe.name && one.startedAt === probe.startedAt,
				);
				if (at >= 0) {
					state.probes[at] = probe;
				} else {
					state.probes.push(probe);
				}
			} else if (entry.kind === "artifact") {
				applyArtifact(state.artifacts, entry.change);
			} else if (entry.kind === "media") {
				const last = state.messages.findLast((each) => each.role === "agent");
				if (last !== undefined) {
					applyCapturedMedia(last, entry.files);
				}
			} else if (entry.kind === "turn") {
				replayed.running = entry.running;
				// A new turn puts the last one's failure behind it.
				if (entry.running) {
					state.error = null;
				}
				if (!entry.running) {
					finishObservation(state, entry.at ?? null);
					prompt = null;
				}
			} else if (entry.kind === "launched") {
				// A process started again puts the last one's failure behind it.
				state.error = null;
				launched = entry;
			} else if (entry.kind === "request") {
				// A new process numbers its frames from the start: the seqs
				// before its first request were another's.
				if (entry.method === "initialize") {
					seq = 0;
				}
				requests.push({ id: entry.id, method: entry.method });
				if (entry.method === "session/prompt") {
					prompt = entry.id;
				}
			} else if (entry.kind === "ask") {
				ask = entry.ask === null ? null : { rpc: entry.rpc, ask: entry.ask };
				state.ask = entry.ask;
			} else if (entry.kind === "background") {
				foldBackground(state, entry.update, entry.at ?? null);
			} else if (entry.kind === "end") {
				state.error = entry.error;
				// Stopped by the person, or failed, it waits for them.
				unsaid = entry.unsaid === true;
				launched = null;
				requests = [];
				prompt = null;
				ask = null;
			}
		}
		// As last set, for the resumed session to match, picks made while
		// stopped among them, and over them those a start asked for.
		replayed.picks = {
			...Object.fromEntries(
				state.settings.map((each) => [each.id, each.current]),
			),
			...requested,
		};
		if (launched === null) {
			// A held one is held again rather than started.
			replayed.unsaid =
				unsaid &&
				!replayed.running &&
				state.heldForTask === null &&
				!state.archived;
			await this.stopped(replayed);
			return replayed;
		}
		// Frame seqs and the entries replayed above are read by this version's
		// rules only; another's would resume wrongly, so let the process go.
		const format = launched.format ?? 1;
		if (format !== LOG_FORMAT) {
			await this.stopped(
				replayed,
				`the log is format ${format} and this version reads format ${LOG_FORMAT}: the agent was not resumed`,
			);
			return replayed;
		}
		replayed.live = {
			handle: launched.handle,
			held: seq,
			lastId: Math.max(0, ...requests.map((each) => each.id)),
			prompt: replayed.running ? prompt : null,
			ask,
			steers: launched.steers,
			sees: launched.sees,
			tells,
			follows: launched.follows ?? false,
		};
		state.status = replayed.running ? "running" : "idle";
		this.seq = seq;
		this.lastSaved = seq;
		return replayed;
	}

	/**
	 * Leaves `replayed` as a conversation whose process is gone: its turn cut
	 * short, its commands ended, its question unanswered, and, for one read
	 * back live, an `end` so the next read finds it stopped too.
	 */
	async stopped(
		replayed: Replayed,
		error: string | null = null,
	): Promise<void> {
		const { state } = replayed;
		const live = replayed.live !== null;
		// Its process died mid-turn, as when `splates server` was killed: kept, so
		// the mark outlives the turns that follow.
		if (replayed.running) {
			const turn = agentTurn(state, null);
			if (turn.stopped === undefined) {
				const at = replayed.last ?? turn.at ?? state.createdAt;
				turn.interrupted = at;
				this.write({ kind: "interrupted", at });
				replayed.cut = true;
			}
			this.write({ kind: "turn", running: false });
			finishObservation(state, null);
		}
		if (live) {
			this.write({ kind: "end", error });
			if (state.ask !== null) {
				this.write({ kind: "ask", ask: null });
			}
		}
		if (replayed.running || live) {
			await this.flush();
		}
		replayed.live = null;
		replayed.running = false;
		if (error !== null) {
			state.error = error;
		}
		state.status = state.error === null ? "stopped" : "failed";
		state.ask = null;
		// Its commands ended with its process, though a crash said nothing.
		endBackground(state, replayed.last ?? null);
		// Its process ended before the agent answered.
		if (state.checkpoint === "asked") {
			state.checkpoint = "unanswered";
		}
	}

	/** Appends `entry`, with whatever else is written before the next save. */
	write(entry: Entry): void {
		const { seq } = this;
		const stamped = seq === 0 ? entry : { ...entry, seq };
		this.unsaved.push({ entry: stamped, seq });
		this.saves.call(() => {
			const taken = this.unsaved.splice(0);
			const last = taken.at(-1)?.seq ?? this.lastSaved;
			const { process } = this;
			this.saving = this.saving
				.then(() =>
					this.log.append(...compacted(taken.map((each) => each.entry))),
				)
				.then(() => {
					if (process === this.process) {
						this.lastSaved = Math.max(this.lastSaved, last);
					}
					this.dispatcher.dispatch("saved");
				})
				.catch(() => {});
		});
	}

	/** Settles once everything written so far is in the log. */
	async flush(): Promise<void> {
		this.saves.flush();
		await this.saving;
	}

	/** Deletes the log, once the last save has reached it. */
	async remove(): Promise<void> {
		await this.saving;
		await this.log.remove();
	}
}

/** What a log read back says of its conversation, beyond its state. */
interface Replayed {
	state: ConversationState;
	/** The agent's session, once it opened one. */
	session: string | null;
	/** Explicit requested model, including failed selections. */
	model: string | null;
	/** Original session directory, independent of task moves. */
	sessionCwd: string | null;
	/** Where it runs; null for a log too old to say. */
	cwd: string | null;
	/** Earlier tasks this conversation moved off while they stayed open, oldest first. */
	previousTasks: string[];
	/** Its settings as last set, by id, for the resumed session to match. */
	picks: Record<string, string>;
	/** Its process, still running on a worker; null once it is gone. */
	live: Live | null;
	/** Whether the log says a turn is running. */
	running: boolean;
	/** Whether reading it back cut that turn short, its process being gone. */
	cut?: boolean;
	/**
	 * Whether what was said while it started waits unheard, the server
	 * having gone down before its session opened, for the next run to say.
	 */
	unsaid?: boolean;
	/** When the log last said anything happened; null for one that never did. */
	last: string | null;
}

/** What a log read back live says of the process to take back. */
export interface Live {
	handle: ProcessHandle;
	/** The last frame the log holds, for the worker to replay on from. */
	held: number;
	/** The highest request id this side sent, past which the next stream numbers its own. */
	lastId: number;
	/** The prompt request still open, by its id; null when no turn waits on one. */
	prompt: number | null;
	/** What the agent is asking, and the request id to answer it on, when known; null for nothing. */
	ask: { rpc: acp.JsonRpcId | null; ask: Ask } | null;
	/** Whether the agent takes a prompt into its running turn. */
	steers: boolean;
	/** Whether the agent takes images in a prompt. */
	sees: boolean;
	/** Whether the agent has said a turn ended, so one it starts can end. */
	tells: boolean;
	/** Whether the agent says on its session list when a turn ends. */
	follows: boolean;
}

export type { Entry } from "./entry";
