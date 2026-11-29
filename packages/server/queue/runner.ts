import { Disposer, type Resource } from "core/disposable";
import { color, type Logger } from "core/log";
import { Duration, SystemTimer, type Timer } from "core/time";
import type { ReserveHold } from "../autopick/reserve";
import { type TaskRecord, ungroomed } from "../board";
import type { QueueSpot } from "../conversations";
import type { AgentPick } from "../models";
import { taskName } from "./name";
import { blockersEnded, canStart, queueOrder } from "./order";

/** How often the queue checks itself again when it has seen no change. */
export const QUEUE_SWEEP = Duration.mins(1);

/** The most sweeps the queue waits before trying a refused start again. */
export const RETRY_SWEEPS_MAX = 30;

/** The most queued tasks the queue starts at once. */
export const QUEUE_STARTS_MAX = 2;

/** The least time between two of the queue's starts, so agents connect one after another. */
export const QUEUE_START_GAP = Duration.secs(5);

/** One queued task the queue starts, as `QueueRunner` hands it to its `start`. */
export interface QueueStart {
	queued: TaskRecord;
	/** The name for its task, one no task out has. */
	task: string;
	/** The agent and model to work it: the one it names, else what Autopick decided. */
	pick: AgentPick;
	/** What its agent is told beyond claiming the task. */
	prompt: string;
	/** The conversation held for it, which takes the task; absent for none. */
	held?: string;
}

/**
 * Adds the task for `start`, handed to its agent, which `splates server`
 * starts as for any `splates add --agent`. Throws when the add is refused.
 */
export type QueueStarter = (start: QueueStart) => Promise<void>;

/**
 * The queued work that wanted to start at a check, against what was let
 * start.
 */
export interface QueueDemand {
	/** Queued tasks nothing blocks that could start now, besides those starting. */
	ready: number;
	/** Agent-queued tasks held back for the quota reserve. */
	reserved: number;
	/** Starts under way, the one this check began included. */
	starting: number;
	/** The machine was too busy to start any. */
	busy: boolean;
	/** The queue was paused. */
	paused: boolean;
}

/** Starts a project's queued tasks: `watch` to begin, `sweep` to check now, `retry` a refused start, `dispose` to stop. */
export class QueueRunner implements Resource {
	// Each queued task starts once nothing it is blocked by is open, on the
	// agent and model it names or Autopick's; one blocked by a task not
	// queued, or by one removed without merging, stays queued as blocked
	// until the person queues that or drops the link, as the page offers.
	// Checked as tasks change and every `QUEUE_SWEEP`. Queue starts go one at a time, in queue order, at most `QUEUE_STARTS_MAX`
	// under way and `QUEUE_START_GAP` apart; each that ends, and each gap
	// that passes, checks again. A task gets a held conversation only once it
	// can start, so none
	// waits at an agent on another task. A refused start is tried again at
	// once when its task changes or on `retry`, otherwise after a wait that
	// doubles with each refusal up to `RETRY_SWEEPS_MAX` sweeps, so a passing
	// snag never strands it and a broken one never loops; what Autopick
	// keeps on a task's record is not such a change.
	readonly #disposer = new Disposer();
	/** One check at a time, so no queued task is started twice. */
	#checking = Promise.resolve();
	/** The queued tasks being started now, until their task takes them. */
	readonly #starting = new Set<number>();
	/** Each deferred task sent back to its conversation, by id, as deferred then (`at`), so it is told once. */
	readonly #resumed = new Map<number, string>();
	/**
	 * Each queued task whose start was refused, by id: as it stood then, why,
	 * how many times in a row, and the sweeps it has waited since; `due` once
	 * it has waited enough to be tried again.
	 */
	readonly #refused = new Map<number, Refused>();
	/**
	 * When each queued task was first placed as starting, by id, so its held
	 * conversation says how long the start has taken, not the queue.
	 */
	readonly #startingSince = new Map<number, string>();
	/** The pick each held conversation was made on, by its id, while this runs. */
	readonly #heldOn = new Map<string, string>();
	/** The gap after the last start, until it passes; null once it has. */
	#gap: Resource | null = null;
	/** The queued tasks asked at the governor's gate on the last governed check. */
	#asked = new Set<number>();
	/** The agent-queued tasks held for the quota reserve now, by id. */
	#reserved = new Map<number, ReserveHold>();
	/** Why the queue failed to check on its last sweep; null while healthy. */
	#error: string | null = null;
	/** The queued work that wanted to start as of the last check, and what was let start. */
	#demand: QueueDemand = {
		ready: 0,
		reserved: 0,
		starting: 0,
		busy: false,
		paused: false,
	};

	private constructor(
		private readonly deps: QueueRunnerDeps,
		private readonly timer: Timer,
	) {
		this.#disposer.use(
			timer.setInterval(() => void this.sweep(), Duration.secs(5)),
		);
		this.#disposer.use(
			timer.setInterval(() => {
				this.#waitOut();
				void this.sweep();
			}, QUEUE_SWEEP),
		);
	}

	/** Works the queue, checking it at once. */
	static watch({
		timer = new SystemTimer(),
		...deps
	}: QueueRunnerDeps & { timer?: Timer }): QueueRunner {
		const runner = new QueueRunner(deps, timer);
		runner.sweep();
		return runner;
	}

	/** Starts the next queued task nothing blocks, when the pace leaves room. */
	sweep(): Promise<void> {
		const next = this.#checking.then(async () => {
			await this.#check();
			this.#setError(null);
		});
		this.#checking = next.catch((error: unknown) => {
			this.#setError(refusal(error));
			this.deps.log.error(`could not work the queue: ${String(error)}`);
		});
		return this.#checking;
	}

	/** Why the queue failed to check on its last sweep; null while healthy. */
	error(): string | null {
		return this.#error;
	}

	#setError(next: string | null): void {
		if (this.#error === next) {
			return;
		}
		this.#error = next;
		this.deps.onError?.(next);
	}

	/** The tasks held for the quota reserve as of the last check, by id. */
	holds(): ReadonlyMap<number, ReserveHold> {
		return this.#reserved;
	}

	/**
	 * The queued work that wanted to start as of the last check, against
	 * what was let start: read only, for the governor's demand-versus-admitted
	 * counts.
	 */
	demand(): QueueDemand {
		return this.#demand;
	}

	/** Tries queued task `id` again, its start refused, as though it changed. */
	retry(id: number): Promise<void> {
		this.#refused.delete(id);
		return this.sweep();
	}

	/** Counts a sweep against each refused start, making those waited out due. */
	#waitOut(): void {
		for (const refused of this.#refused.values()) {
			refused.waited += 1;
			if (refused.waited >= retryAfter(refused.tries)) {
				refused.due = true;
			}
		}
	}

	async #check(): Promise<void> {
		await this.deps.settle?.();
		const all = await this.deps.queued();
		for (const [id, { was }] of this.#refused) {
			const now = all.find((queued) => queued.id === id);
			if (now === undefined || asWas(now) !== was) {
				this.#refused.delete(id);
			}
		}
		const resumed = await this.#resume(all);
		// Only a task an agent queued is held; the person's own never are.
		const reserved = new Map<number, ReserveHold>();
		if (this.deps.reserve !== undefined) {
			for (const queued of all) {
				if (queued.stage === "queued" && queued.queuedBy?.by === "agent") {
					const hold = await this.deps.reserve(queued);
					if (hold !== null) {
						reserved.set(queued.id, hold);
					}
				}
			}
		}
		this.#reserved = reserved;
		const startable = queueOrder(all).filter(
			(queued) =>
				!resumed.has(queued.id) &&
				!reserved.has(queued.id) &&
				!this.#starting.has(queued.id) &&
				this.#refused.get(queued.id)?.due !== false &&
				canStart(queued, all),
		);
		// Paused, nothing starts, though each held conversation still says why
		// it waits; the scheduler's change on resume sweeps again.
		const paused = this.deps.paused?.() === true;
		// Governed, each start waits for the governor's admission instead of
		// the per-project load hold, which then is not consulted at all.
		const gate = this.deps.admission;
		const governed = !paused && gate?.governing() === true;
		// Overloaded, the same: the machine is given room to catch up.
		// A benchmark holding the machine holds every start, saying so, and
		// asks neither the gate nor the load.
		const benchmark = paused ? null : (this.deps.benchmark?.() ?? null);
		const busy =
			!paused &&
			!governed &&
			benchmark === null &&
			(await this.deps.overloaded?.()) === true;
		// One start per check, while there is room and the gap has passed.
		const room =
			this.#gap === null && this.#starting.size < QUEUE_STARTS_MAX ? 1 : 0;
		const governedHolds = new Map<number, GovernedHold>();
		let next: TaskRecord[];
		if (benchmark !== null) {
			next = [];
		} else if (governed && gate !== undefined) {
			next = [];
			for (const queued of startable) {
				const take = next.length < room;
				const admission = gate.ask(queued, take);
				if (admission.admitted) {
					if (take) {
						next.push(queued);
					}
					continue;
				}
				governedHolds.set(queued.id, admission);
			}
		} else {
			next = paused || busy ? [] : startable.slice(0, room);
		}
		// Whatever left the line, taken another way or blocked again, stops
		// waiting at the gate; ungoverned, the gate holds nothing to withdraw.
		const asked = new Set(startable.map((queued) => queued.id));
		for (const id of this.#asked) {
			if (!asked.has(id)) {
				gate?.withdraw(id);
			}
		}
		this.#asked = governed && benchmark === null ? asked : new Set();
		this.#demand = {
			ready: startable.length - next.length,
			reserved: reserved.size,
			starting: this.#starting.size + next.length,
			busy,
			paused,
		};
		const picks = await this.#picks(all, next);
		const held =
			this.deps.held === undefined
				? new Map<number, HeldConversation>()
				: await this.#hold(
						this.deps.held,
						all,
						picks.of,
						paused,
						busy,
						new Set(next.map((queued) => queued.id)),
						governedHolds,
						benchmark,
					);
		if (next.length === 0) {
			return;
		}
		this.#gap = this.timer.setTimeout(() => {
			this.#gap = null;
			void this.sweep();
		}, QUEUE_START_GAP);
		const names = new Set(await this.deps.tasks());
		const starts: (QueueStart & { decided?: QueuePicked })[] = [];
		for (const queued of next) {
			const task = taskName(queued, names);
			names.add(task);
			this.#starting.add(queued.id);
			const existing = held.get(queued.id);
			const live = existing?.live === true;
			starts.push({
				queued,
				task,
				pick: live ? { agent: existing.agent } : picks.of(queued),
				prompt: queuePrompt(queued),
				...(existing === undefined ? {} : { held: existing.id }),
				...(!live && picks.decided.has(queued.id)
					? { decided: picks.decided.get(queued.id) }
					: {}),
			});
		}
		// Each add readies a worktree, an install included, so neither another
		// start nor the next check waits on it: `#starting` holds its queued task.
		for (const { decided, ...start } of starts) {
			void (async () => {
				try {
					// Said in its held conversation before its agent opens there.
					if (decided !== undefined && start.held !== undefined) {
						await decided.tell(start.held);
					}
					await this.deps.start(start);
					this.#refused.delete(start.queued.id);
					this.deps.log.info(
						`${color.green("started")} task ${start.queued.id} as ${start.task}`,
					);
				} catch (error) {
					const tries = (this.#refused.get(start.queued.id)?.tries ?? 0) + 1;
					this.#refused.set(start.queued.id, {
						was: asWas(start.queued),
						why: refusal(error),
						tries,
						waited: 0,
						due: false,
					});
					this.deps.log.error(
						`the queue could not start task ${start.queued.id} as ${start.task}, and tries it again in ${retryAfter(tries)} sweeps or once it changes: ${String(error)}`,
					);
				} finally {
					this.#starting.delete(start.queued.id);
				}
				// Its room goes to the next, and a refusal says so on its held
				// conversation now, not at the next sweep.
				void this.sweep();
			})();
		}
	}

	/**
	 * Notifies the conversation of each started task whose `blocker add`
	 * blockers all ended, once. Deferred tasks (`takenBy === null`) are never
	 * woken in their old conversation; the queue starts them in a fresh one.
	 */
	async #resume(all: readonly TaskRecord[]): Promise<Set<number>> {
		const held = new Set<number>();
		const resume = this.deps.resume;
		if (resume === undefined) {
			return held;
		}
		for (const task of all) {
			const at = task.deferred?.at;
			if (at === undefined || !blockersEnded(task, all)) {
				this.#resumed.delete(task.id);
				continue;
			}
			if (this.#resumed.get(task.id) === at) {
				held.add(task.id);
				continue;
			}
			if (this.deps.paused?.() === true) {
				held.add(task.id);
				continue;
			}
			try {
				if (await resume(task)) {
					this.#resumed.set(task.id, at);
					held.add(task.id);
					this.deps.log.info(
						`the queue notified task ${task.id}'s conversation that its blockers cleared`,
					);
				}
			} catch (error) {
				this.deps.log.error(
					`could not resume deferred task ${task.id}: ${String(error)}`,
				);
			}
		}
		return held;
	}

	/**
	 * Whom each queued task goes to: the agent it names, else Autopick's
	 * pick. Every ungroomed available task or queued task that names none has its
	 * words judged in the background as it is added and once for each new
	 * wording, so the queued ones take what that judged, guessed without
	 * asking again; those about to start, `next`, are decided now on fresh
	 * plan limits. A groomed available task is left until it is queued.
	 */
	async #picks(
		all: readonly TaskRecord[],
		next: readonly TaskRecord[],
	): Promise<{
		of: (queued: TaskRecord) => AgentPick;
		decided: Map<number, QueuePicked>;
	}> {
		const waiting = all.filter(
			(task) =>
				(task.stage === "queued" ||
					(task.stage === "available" && ungroomed(task))) &&
				task.takenBy === null &&
				task.assignee === undefined,
		);
		if (waiting.length > 0) {
			await this.deps.picker.ahead(waiting);
		}
		const unnamed = queueOrder(all).filter(
			(queued) => queued.assignee === undefined,
		);
		const decided = new Map<number, QueuePicked>();
		if (unnamed.length === 0) {
			return { of: (queued) => queued.assignee ?? NO_PICK, decided };
		}
		const guessed = await this.deps.picker.guess(unnamed);
		await Promise.all(
			next
				.filter((queued) => queued.assignee === undefined)
				.map(async (queued) => {
					decided.set(queued.id, await this.deps.picker.decide(queued));
				}),
		);
		return {
			of: (queued) =>
				queued.assignee ??
				decided.get(queued.id)?.pick ??
				guessed.get(queued.id) ??
				NO_PICK,
			decided,
		};
	}

	/**
	 * Gives each queued task that can start a held conversation, places each
	 * in the queue, and drops those whose task left it, was taken another
	 * way, waits on a blocker again, or now names another agent or model;
	 * answers the held one of each, by queued task.
	 */
	async #hold(
		conversations: HeldConversations,
		all: readonly TaskRecord[],
		/** Who works each, as `#picks` says. */
		pickOf: (queued: TaskRecord) => AgentPick,
		/** Whether the queue is paused, so what would start waits instead. */
		paused: boolean,
		/** Whether the load holds the queue back, as `QueueRunnerDeps.overloaded` says. */
		busy: boolean,
		/** The ones that start now, which the queue has room and leave to start. */
		starting: ReadonlySet<number>,
		/** Why the governor holds each it holds, by queued task. */
		governed: ReadonlyMap<number, GovernedHold>,
		/** Why a benchmark holds every start, as `QueueRunnerDeps.benchmark` says; null for none. */
		benchmark: string | null = null,
	): Promise<Map<number, HeldConversation>> {
		// One that names no agent is assigned one only at the last moment, once
		// it can run, so none waits at an agent Autopick only guessed; one whose
		// start was refused stays, so its conversation says why.
		const assigned = (queued: TaskRecord): boolean =>
			queued.assignee !== undefined ||
			starting.has(queued.id) ||
			this.#refused.has(queued.id);
		const queue = queueOrder(all);
		const listed = await conversations.list();
		const kept = new Map<number, HeldConversation>();
		// Live talks the person started on a queued task are never auto-dropped
		// or latched; keeping them first lets any stale held placeholder drop.
		for (const each of listed) {
			if (each.live !== true) {
				continue;
			}
			const task = all.find((queued) => queued.id === each.queued);
			if (
				task !== undefined &&
				task.stage === "queued" &&
				!kept.has(each.queued)
			) {
				kept.set(each.queued, each);
			}
		}
		for (const each of listed) {
			if (each.live === true) {
				continue;
			}
			const task = all.find((queued) => queued.id === each.queued);
			const busy = this.#starting.has(each.queued) || each.handed;
			const pick = task === undefined ? null : pickOf(task);
			const was = this.#heldOn.get(each.id);
			const gone =
				task === undefined ||
				task.stage !== "queued" ||
				(!busy && !canStart(task, all)) ||
				(!busy && !assigned(task)) ||
				(!busy &&
					pick !== null &&
					(pick.agent !== each.agent ||
						(was !== undefined && was !== JSON.stringify(pick)))) ||
				kept.has(each.queued);
			if (gone && !busy) {
				this.#heldOn.delete(each.id);
				await conversations.drop(each.id);
			} else {
				kept.set(each.queued, each);
			}
		}
		for (const queued of queue.filter(
			(each) => canStart(each, all) && assigned(each),
		)) {
			// One being judged is held once that lands on its record, which
			// checks the queue again, so it never waits on the wrong agent.
			if (
				!kept.has(queued.id) &&
				(queued.assignee !== undefined || !this.deps.picker.judging(queued.id))
			) {
				await conversations.hold(queued, pickOf(queued));
			}
		}
		const held = new Map<number, HeldConversation>();
		const now = await conversations.list();
		for (const id of this.#heldOn.keys()) {
			if (!now.some((each) => each.id === id)) {
				this.#heldOn.delete(id);
			}
		}
		for (const each of now) {
			const at = queue.findIndex((queued) => queued.id === each.queued);
			const queued = queue[at];
			if (queued === undefined) {
				continue;
			}
			if (each.live === true) {
				if (!held.has(each.queued)) {
					held.set(each.queued, each);
				}
				continue;
			}
			if (!this.#heldOn.has(each.id)) {
				this.#heldOn.set(each.id, JSON.stringify(pickOf(queued)));
			}
			held.set(each.queued, each);
			const refused = this.#refused.get(queued.id);
			const hold = governed.get(queued.id);
			const reason =
				refused?.due === false
					? `could not start: ${refused.why}`
					: paused
						? "paused"
						: benchmark !== null
							? benchmark
							: hold !== undefined
								? hold.reason
								: busy
									? "machine busy"
									: "starting";
			if (reason !== "starting") {
				this.#startingSince.delete(queued.id);
			} else if (!this.#startingSince.has(queued.id)) {
				this.#startingSince.set(queued.id, new Date().toISOString());
			}
			conversations.place(each.id, {
				position: at + 1,
				of: queue.length,
				since:
					hold !== undefined
						? new Date(hold.since).toISOString()
						: (this.#startingSince.get(queued.id) ?? each.createdAt),
				reason,
				...(busy && this.deps.capacity?.()
					? { capacity: this.deps.capacity() }
					: {}),
			});
		}
		return held;
	}

	dispose(): void {
		this.#gap?.dispose();
		this.#gap = null;
		this.#disposer.dispose();
	}
}

/** A queued task's start the queue was refused, as `QueueRunner` keeps it. */
interface Refused {
	was: string;
	why: string;
	tries: number;
	waited: number;
	due: boolean;
}

/** How many sweeps a start refused `tries` times in a row waits before the next try. */
function retryAfter(tries: number): number {
	return Math.min(RETRY_SWEEPS_MAX, 2 ** (tries - 1));
}

/**
 * Who works a queued task when the picker knew nothing of it, which only a
 * task queued between its reads can be: the next check picks it properly.
 */
const NO_PICK: AgentPick = { agent: "claude" };

/**
 * `queued` as a refused start remembers it, to tell a change from: all but
 * what Autopick keeps on it, which a start writes itself.
 */
function asWas({ autoPick: _, ...queued }: TaskRecord): string {
	return JSON.stringify(queued);
}

/** Why a start was refused, in its error's first line. */
function refusal(error: unknown): string {
	const said = error instanceof Error ? error.message : String(error);
	return said.trim().split("\n")[0] || "it was refused";
}

/** What a `QueueRunner` works with. */
export interface QueueRunnerDeps {
	/** Every task on the list, queued or not. */
	queued: () => Promise<TaskRecord[]>;
	/**
	 * Settles what the list cannot see itself, such as blockers in other
	 * projects that merged there, before each check reads it; absent, nothing.
	 */
	settle?: () => Promise<unknown>;
	/** The name of every task out, so a new one takes another. */
	tasks: () => Promise<string[]>;
	/** Who works a queued task that names no agent: Autopick. */
	picker: QueuePicker;
	start: QueueStarter;
	/**
	 * Tells the conversation that deferred `task` to take it up again, as
	 * Resume on its card does; whether it was told, false when that
	 * conversation is gone. Absent, deferred tasks never resume by themselves.
	 */
	resume?: (task: TaskRecord) => Promise<boolean>;
	/** The conversations held for queued tasks; absent, none is held. */
	held?: HeldConversations;
	/**
	 * Whether everything splates starts on its own waits, so no queued task
	 * starts; absent, never paused.
	 */
	paused?: () => boolean;
	/**
	 * Whether the machine's load is too high to start more agents, so no
	 * queued task starts until the next check finds it down; the person's own
	 * starts are never held. Absent, never overloaded.
	 */
	overloaded?: () => boolean | Promise<boolean>;
	/**
	 * Why an exclusive benchmark holds every queued start now, as "waiting
	 * for benchmark: <label>", or null when none does; absent, none ever does.
	 */
	benchmark?: () => string | null;
	capacity?: () => import("./load").QueueCapacityReading | undefined;
	/**
	 * The governor's admission gate: while it governs, each queued task
	 * waits for its admission and `overloaded` is not asked. Absent, or not
	 * governing, the queue holds as `overloaded` says.
	 */
	admission?: QueueAdmission;
	/**
	 * Why an agent-queued task waits for the quota reserve, or null when it
	 * may start; absent, none is held.
	 */
	reserve?: (queued: TaskRecord) => Promise<ReserveHold | null>;
	/** Called when the queue's sweep error appears, changes, or clears. */
	onError?: (error: string | null) => void;
	log: Logger;
}

/** The governor's admission gate as the queue asks it, by queued task. */
export interface QueueAdmission {
	/** Whether starts wait for the governor now. */
	governing(): boolean;
	/**
	 * Whether `queued` may start, taking its admission when `take` (as when
	 * the queue has room for it), else why it waits and since when.
	 */
	ask(queued: TaskRecord, take: boolean): { admitted: true } | GovernedHold;
	/** Takes `id` out of the gate's line. */
	withdraw(id: number): void;
}

/** A queued task the governor holds. */
export interface GovernedHold {
	admitted: false;
	/** Why, starting with `waits on the governor`. */
	reason: string;
	/** When it began waiting, epoch milliseconds. */
	since: number;
}

/** Picks the agent for a queued task that names none. */
export interface QueuePicker {
	/** Starts judging each of `queued` in the background, so later guesses are better; resolves once each has begun. */
	ahead(queued: readonly TaskRecord[]): Promise<void>;
	/**
	 * Whether queued task `id` is being judged ahead now, so its held
	 * conversation waits for the pick, to be made once its record says it.
	 */
	judging(id: number): boolean;
	/**
	 * Whom each of `queued` would go to now, by id, asking no judge: what was
	 * judged of its words before, else the rule for any task.
	 */
	guess(queued: readonly TaskRecord[]): Promise<Map<number, AgentPick>>;
	/**
	 * Decides whom `queued` starts on, on fresh plan limits, and keeps the
	 * decision on its record. Never rejects: with no judge, or one that
	 * fails, it takes the rule for any task.
	 */
	decide(queued: TaskRecord): Promise<QueuePicked>;
}

/** What `QueuePicker.decide` decided for a queued task. */
export interface QueuePicked {
	pick: AgentPick;
	/** Logs the decision in conversation `id`, the one that works the task. */
	tell(id: string): Promise<void>;
}

/** A conversation held for a queued task, as `HeldConversations` lists it. */
export interface HeldConversation {
	id: string;
	/** The queued task it is held for. */
	queued: number;
	agent: string;
	createdAt: string;
	/** Whether a task the queue started names it, to take it. */
	handed: boolean;
	/** True for a live talk the person opened on the queued task (never auto-dropped or latched). */
	live?: true;
}

/**
 * The conversations held for queued tasks, one for each from the moment it
 * is queued, so the person sees it waiting: out of the line to start,
 * which only the queue's starts join, until the queue starts its task.
 */
export interface HeldConversations {
	/** Every one held, or made held and not yet given its task. */
	list: () => Promise<HeldConversation[]>;
	/** Makes one held for `queued`, on `pick`. */
	hold: (queued: TaskRecord, pick: AgentPick) => Promise<void>;
	/** Says where `id` stands in the queue, holding it again once stopped. */
	place: (id: string, spot: QueueSpot) => void;
	/** Archives `id`, its task gone from the queue, or taken another way. */
	drop: (id: string) => Promise<void>;
}

/**
 * What a queued task's agent is told beyond claiming its task: that the
 * queue started it, the commit each task it was blocked by landed as,
 * which it builds on, and to groom it first when it is still ungroomed in Backlog.
 */
export function queuePrompt(queued: TaskRecord): string {
	// The page reads a lane's words back as an event line (`queueStartOf` in
	// the web package's `queue-start.ts`).
	const lane =
		queued.queuedBy?.by === "lane"
			? `, which lane ${queued.queuedBy.lane} queued`
			: queued.queuedBy?.by === "ship"
				? `, which the ship of ${queued.queuedBy.project} queued`
				: "";
	return [
		`splates server started this task for queued task #${queued.id} from the queue${lane}: nothing it is blocked by is left open.`,
		...(queued.blockersLanded ?? []).map((landed) =>
			landed.fired !== undefined
				? `It was blocked by #${landed.id} ${landed.subject}, which closed when ${landed.fired.signal} was fired at ${landed.fired.at}${landed.fired.payload === null ? "" : ` with ${JSON.stringify(landed.fired.payload)}`}.`
				: `It was blocked by #${landed.id} ${landed.subject}, which landed as ${landed.commit}: \`git show ${landed.commit}\` for what it builds on.`,
		),
		...(queued.blockersLost ?? []).map(
			(gone) =>
				`It was blocked by #${gone.id}${gone.subject === "" ? "" : ` ${gone.subject}`}, which was removed without merging, so its work is not on the base: check that this task still makes sense, and queue or ask if it does not.`,
		),
		...(!ungroomed(queued)
			? []
			: [
					"Groom it first, since it is still ungroomed in Backlog, as the splates skill's `references/queue.md` says under Grooming.",
				]),
		"Work it as the splates skill says, ending in `splates merge` or `splates remove`, or in questions for the user.",
	].join("\n");
}
