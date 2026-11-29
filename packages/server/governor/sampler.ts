import { type AsyncResource, Disposer } from "core/disposable";
import type { Logger } from "core/log";
import { Duration, SystemTimer, type Timer } from "core/time";
import type { TaskRecord } from "../board";
import type { ConversationState } from "../conversations";
import type { QueueDemand } from "../queue";
import type { Log } from "../storage";
import type { Details } from "../tasks";
import type { AdmissionWait } from "./admission";
import { type Attribution, attribute } from "./attribution";
import { Observer, queueHold, type TreePressure } from "./observe";
import type { RouteTimer } from "./route-timer";
import { Watchdogs } from "./watchdogs";
import {
	type BottleneckWindow,
	type GovernorTag,
	type HoldTick,
	type TaskTick,
	type Tick,
	WindowAccumulator,
} from "./windows";

/**
 * Looks at every live task on the host once a second, puts each second in
 * one bottleneck category, and folds what it saw into mode-tagged windows,
 * kept as each closes. It only reads: nothing here changes what starts,
 * runs or merges.
 */
export class BottleneckSampler implements AsyncResource {
	readonly #disposer = new Disposer();
	readonly #observer = new Observer();
	readonly #windows = new WindowAccumulator();
	readonly watchdogs = new Watchdogs();
	readonly #now: () => number;
	#last: number;
	#sampling = false;
	#seen: Now = { at: null, tag: UNGOVERNED, tasks: [], holds: [], lagMs: 0 };

	private constructor(private readonly deps: SamplerDeps) {
		this.#now = deps.now ?? Date.now;
		this.#last = this.#now();
	}

	/** Starts sampling every `SAMPLE_EVERY`. */
	static start(deps: SamplerDeps): BottleneckSampler {
		const sampler = new BottleneckSampler(deps);
		sampler.#disposer.use(
			(deps.timer ?? new SystemTimer()).setInterval(
				() => void sampler.sample(),
				SAMPLE_EVERY,
			),
		);
		return sampler;
	}

	/** The tag in force now. */
	tag(): GovernorTag {
		return this.deps.tag?.() ?? UNGOVERNED;
	}

	/** What the last sample saw. */
	now(): Now {
		return this.#seen;
	}

	/** The window under way, as it would close now; null before the first sample. */
	open(): BottleneckWindow | null {
		return this.#windows.peek(this.#now());
	}

	/** Takes one sample now; a sample still running makes this one a no-op. */
	async sample(): Promise<void> {
		if (this.#sampling) {
			return;
		}
		this.#sampling = true;
		try {
			await this.#sample();
		} catch (error) {
			this.deps.log.error(`could not sample bottlenecks: ${String(error)}`);
		} finally {
			this.#sampling = false;
		}
	}

	async #sample(): Promise<void> {
		const at = this.#now();
		const gap = at - this.#last;
		this.#last = at;
		const lagMs = Math.max(0, gap - SAMPLE_EVERY.ms);
		const seconds = Math.min(Math.max(gap, 0) / 1000, SAMPLE_SPAN_MAX_S);
		const [projects, machine] = await Promise.all([
			this.deps.projects(),
			this.deps.machine().catch(() => null),
		]);
		const tasks: TaskTick[] = [];
		const holds: HoldTick[] = [];
		const nowTasks: TaskNow[] = [];
		const nowHolds: HoldNow[] = [];
		const ids = new Set<string>();
		let demand: QueueDemand | null = null;
		for (const project of projects) {
			for (const conversation of project.conversations) {
				ids.add(conversation.id);
				const spot = conversation.queue;
				if (spot !== null && !conversation.archived) {
					const hold = queueHold(spot);
					const since = Date.parse(spot.since);
					holds.push({
						id: `${project.slug}/${conversation.id}`,
						hold,
						since: Number.isNaN(since) ? at : since,
					});
					nowHolds.push({
						project: project.slug,
						conversation: conversation.id,
						hold,
						since: spot.since,
					});
				}
			}
			for (const task of project.tasks.filter(isLive)) {
				const conversation = conversationOf(task, project.conversations);
				const { observed, busyCard, live } = this.#observer.see(
					task,
					conversation,
					{
						now: at,
						todos: project.todos,
						pressure: this.deps.pressure?.(project.slug, task.task) ?? null,
					},
				);
				if (!live) {
					continue;
				}
				const attribution = attribute(observed);
				const last = conversation?.messages.at(-1);
				tasks.push({
					project: project.slug,
					task: task.task,
					attribution,
					busyCard,
					...(busyCard && conversation !== null
						? {
								cardKey: `${conversation.id}/${last?.at ?? conversation.messages.length}`,
							}
						: {}),
				});
				nowTasks.push({
					project: project.slug,
					task: task.task,
					attribution,
					busyCard,
				});
			}
			demand = addDemand(demand, project.demand);
		}
		this.#observer.keep(ids);
		const tag = this.tag();
		const tick: Tick = {
			at,
			seconds,
			tasks,
			holds,
			demand,
			machine,
			lagMs,
			apiMs: this.deps.timings.drain(),
			admissionWaitsMs: (this.deps.admissionWaits?.() ?? []).map(
				(wait) => wait.waitedMs,
			),
		};
		const closed = this.#windows.add(tick, tag);
		this.watchdogs.observe(tick, tag);
		this.#seen = {
			at: new Date(at).toISOString(),
			tag,
			tasks: nowTasks,
			holds: nowHolds,
			lagMs,
		};
		if (closed !== null && closed.samples > 0) {
			await this.deps.windows.append(closed);
		}
	}

	/** Stops sampling, keeping the window under way. */
	async disposeAsync(): Promise<void> {
		this.#disposer.dispose();
		const closed = this.#windows.close(this.#now());
		if (closed !== null && closed.samples > 0) {
			await this.deps.windows
				.append(closed)
				.catch((error: unknown) =>
					this.deps.log.error(
						`could not keep the bottleneck window: ${String(error)}`,
					),
				);
		}
	}
}

/** How often the sampler looks. */
export const SAMPLE_EVERY = Duration.secs(1);

/** The most wall time one sample stands for: a longer gap is missed ticks, not seconds to share out. */
export const SAMPLE_SPAN_MAX_S = 5;

/** What one project shows the sampler. */
export interface ProjectSight {
	slug: string;
	/** Its worktree tasks. */
	tasks: Details[];
	/** Its board's tasks, to tell a queue card already acted on from one still asking. */
	todos: readonly TaskRecord[];
	conversations: ConversationState[];
	/** Its queue's demand at the last check; null when it runs no queue. */
	demand: QueueDemand | null;
}

/** What the governor's mode source reports before the engine (#4781) lands: legacy, sampling only. */
export const UNGOVERNED: GovernorTag = { mode: "off", flags: [] };

export interface SamplerDeps {
	/** Every project the server holds, as each shows now. */
	projects: () => Promise<ProjectSight[]>;
	/** Host CPU and memory shares, 0 to 1; null when unread. */
	machine: () => Promise<{ cpu: number; memory: number } | null>;
	/** The governor mode and flags in force; `UNGOVERNED` until the engine says. */
	tag?: () => GovernorTag;
	/** What the ledger knows of a live task's process tree; none until #4778 wires it. */
	pressure?: (project: string, task: string) => TreePressure | null;
	/** Page API times answered since the last sample, drained each tick. */
	timings: RouteTimer;
	/** The waits of starts the governor's gate let through since the last sample, drained each tick. */
	admissionWaits?: () => readonly AdmissionWait[];
	/** Where closed windows are kept. */
	windows: Log<BottleneckWindow>;
	log: Logger;
	timer?: Timer;
	now?: () => number;
}

/** One live task as last seen. */
export interface TaskNow {
	project: string;
	task: string;
	attribution: Attribution;
	busyCard: boolean;
}

/** One held queued start as last seen. */
export interface HoldNow {
	project: string;
	conversation: string;
	hold: HoldTick["hold"];
	since: string;
}

/** What the sampler last saw, for the page's Now view. */
export interface Now {
	at: string | null;
	tag: GovernorTag;
	tasks: TaskNow[];
	holds: HoldNow[];
	lagMs: number;
}

function isLive(task: Details): boolean {
	return task.status === "working" || task.status === "merging";
}

function conversationOf(
	task: Details,
	conversations: readonly ConversationState[],
): ConversationState | null {
	const active = conversations.filter((each) => !each.archived);
	return (
		active.find((each) => each.task === task.task) ??
		(task.handedTo !== null
			? active.find((each) => each.id === task.handedTo)
			: undefined) ??
		(task.takenBy !== null
			? active.find((each) => each.id === task.takenBy)
			: undefined) ??
		null
	);
}

function addDemand(
	sum: QueueDemand | null,
	more: QueueDemand | null,
): QueueDemand | null {
	if (more === null) {
		return sum;
	}
	if (sum === null) {
		return { ...more };
	}
	return {
		ready: sum.ready + more.ready,
		reserved: sum.reserved + more.reserved,
		starting: sum.starting + more.starting,
		busy: sum.busy || more.busy,
		paused: sum.paused || more.paused,
	};
}
