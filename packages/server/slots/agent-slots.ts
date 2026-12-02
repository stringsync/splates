import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import type { WallClock } from "core/time";
import { Duration } from "core/time";
import type { Document } from "../storage";

/** The base limit a machine starts with, until the person sets another. */
const DEFAULT_SLOTS = 8;
/** How far one boost lifts the limit, and the only step it moves in. */
const BOOST_STEP = 4;
/** How many queued tasks waiting on slots count as a large queue for the nudge. */
export const NUDGE_WAITING = 4;
/** How long the machine must stay calm before the nudge shows. */
const NUDGE_CALM = Duration.secs(60);
/** Below these the machine is calm enough for the nudge to show. */
const CALM_CPU = 0.6;
const CALM_MEMORY = 0.75;
/** At or past these a shown nudge hides again: wider than calm, so it does not flicker. */
const BUSY_CPU = 0.7;
const BUSY_MEMORY = 0.85;

/** `agent-slots.json` in machine storage. */
export interface SlotsFile {
	baseLimit?: number;
}

/** What the slots API answers. */
export interface SlotsSnapshot {
	/** Agents holding a slot now, on every project. */
	active: number;
	/** The limit the person set. */
	baseLimit: number;
	/** The limit queued and automatic starts wait at: the base plus any boost. */
	effectiveLimit: number;
	/** What a temporary boost adds, in steps of `BOOST_STEP`; 0 for none. */
	boost: number;
	/** Queued tasks waiting to start, on every project. */
	waiting: number;
	/** A suggestion to boost while slots are full, the queue long and the machine calm; null for none. */
	nudge: { suggestedLimit: number; cpu: number; memory: number } | null;
}

/** What the nudge reads of the machine: shares of CPU and memory in use, 0 to 1. */
interface Load {
	cpu: number;
	memory: number;
}

type AgentSlotsEvents = { changed: undefined };

/**
 * The machine-wide soft limit on agents running at once, over every project
 * the server serves. Queued tasks and what splates starts on its own wait
 * while `active` is at the limit; the person's own starts go past it. A
 * boost lifts the limit by `BOOST_STEP` until no queued task waits, and the
 * nudge suggests one while the machine stays calm with a long queue.
 */
export class AgentSlots implements Eventful<AgentSlotsEvents>, Resource {
	private readonly dispatcher = new Dispatcher<AgentSlotsEvents>();
	readonly events = this.dispatcher.events;
	private base = DEFAULT_SLOTS;
	private boosted = 0;
	/** Queued tasks waiting to start, by project. */
	private readonly queued = new Map<string, number>();
	/** When the machine was last seen turning calm; null while it is not. */
	private calmSince: number | null = null;
	/** The last load read, for the nudge to show. */
	private reading: Load | null = null;
	/** Whether the nudge shows, kept so it hides only once the machine is busy (hysteresis). */
	private nudging = false;
	/** Dismissed until the waiting queue drains, ending this burst. */
	private dismissed = false;

	constructor(
		/** `agent-slots.json`, or a test's own. */
		private readonly doc: Document<SlotsFile>,
		private readonly clock: WallClock,
		/** How many agents hold a slot now. */
		private readonly active: () => number,
	) {}

	/** Reads the base limit the person last set. */
	async load(): Promise<void> {
		const file = await this.doc.read().catch(() => null);
		const base = file?.baseLimit;
		if (typeof base === "number" && Number.isInteger(base) && base >= 1) {
			this.base = base;
		}
	}

	/** The limit queued and automatic starts wait at. */
	limit(): number {
		return this.base + this.boosted;
	}

	/** Whether a queued or automatic start waits now. */
	full(): boolean {
		return this.active() >= this.limit();
	}

	/** Why a queued or automatic start waits now, as `slots full (8/8)`; null when it may start. */
	reason(): string | null {
		return this.full() ? `slots full (${this.active()}/${this.limit()})` : null;
	}

	/** Sets the base limit, at least 1, keeping it for the next run. */
	async setBase(limit: number): Promise<void> {
		if (!Number.isInteger(limit) || limit < 1) {
			throw new RangeError(`the slot limit must be a whole number from 1`);
		}
		await this.doc.update((current) => ({ ...current, baseLimit: limit }));
		this.base = limit;
		this.settle();
		this.changed();
	}

	/** Lifts the limit by one more `BOOST_STEP`, until no queued task waits. */
	raise(): void {
		this.boosted += BOOST_STEP;
		this.nudging = false;
		this.calmSince = null;
		this.changed();
	}

	/**
	 * Back to the base limit. Running agents carry on: only new queued and
	 * automatic starts wait until fewer than the base run.
	 */
	revert(): void {
		if (this.boosted === 0) {
			return;
		}
		this.boosted = 0;
		this.changed();
	}

	/** Hides the nudge until the waiting queue drains. */
	dismiss(): void {
		this.dismissed = true;
		this.settle();
		this.changed();
	}

	/**
	 * Keeps how many queued tasks wait to start in `project`; once none waits
	 * on any project the boost reverts and a dismissed nudge may show again.
	 */
	report(project: string, waiting: number): void {
		if ((this.queued.get(project) ?? 0) === waiting) {
			return;
		}
		if (waiting === 0) {
			this.queued.delete(project);
		} else {
			this.queued.set(project, waiting);
		}
		if (this.waiting() === 0) {
			this.dismissed = false;
			this.revert();
		}
		this.settle();
		this.changed();
	}

	/** Forgets `project`'s queue, as when it is no longer served. */
	forget(project: string): void {
		this.report(project, 0);
	}

	/** Queued tasks waiting to start, on every project. */
	waiting(): number {
		let sum = 0;
		for (const count of this.queued.values()) {
			sum += count;
		}
		return sum;
	}

	/** Takes a reading of the machine for the nudge. */
	sample(load: Load): void {
		this.reading = load;
		const calm = load.cpu < CALM_CPU && load.memory < CALM_MEMORY;
		if (calm) {
			this.calmSince ??= this.clock.now();
		} else {
			this.calmSince = null;
		}
		const was = this.nudging;
		this.settle();
		if (was !== this.nudging) {
			this.changed();
		}
	}

	/** Called whenever how many run changes, so the nudge follows. */
	poke(): void {
		const was = this.nudging;
		this.settle();
		if (was !== this.nudging) {
			this.changed();
		}
	}

	snapshot(): SlotsSnapshot {
		this.settle();
		const load = this.reading;
		return {
			active: this.active(),
			baseLimit: this.base,
			effectiveLimit: this.limit(),
			boost: this.boosted,
			waiting: this.waiting(),
			nudge:
				this.nudging && load !== null
					? {
							suggestedLimit: this.limit() + BOOST_STEP,
							cpu: load.cpu,
							memory: load.memory,
						}
					: null,
		};
	}

	dispose(): void {
		this.dispatcher.dispose();
	}

	/** Works out whether the nudge shows now. */
	private settle(): void {
		const wanted =
			!this.dismissed && this.full() && this.waiting() >= NUDGE_WAITING;
		if (!wanted || this.reading === null) {
			this.nudging = false;
			return;
		}
		if (this.nudging) {
			// Shown, it stays until the machine is plainly busy.
			this.nudging =
				this.reading.cpu < BUSY_CPU && this.reading.memory < BUSY_MEMORY;
			return;
		}
		this.nudging =
			this.calmSince !== null &&
			this.clock.now() - this.calmSince >= NUDGE_CALM.ms;
	}

	private changed(): void {
		this.dispatcher.dispatch("changed");
	}
}
