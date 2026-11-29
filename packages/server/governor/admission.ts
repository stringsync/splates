import { Dispatcher, type Eventful } from "core/events";
import type { Workload } from "./workload";

/** The words every governor hold starts with, so a page tells it from a failure. */
export const GOVERNOR_HOLD = "waits on the governor";

/** A governor hold as a queue spot says it. */
export type GovernorReason = `${typeof GOVERNOR_HOLD}${string}`;

export interface AdmissionDeps {
	governing: () => boolean;
	now: () => number;
}

export type AdmissionEvents = { changed: undefined };

/** One start asking: a queued task, or an automatic agent. */
export interface StartAsk {
	/** Stable across asks: `task:<project>#<n>` or `conversation:<id>`. */
	id: string;
	label: string;
	/** Background yields to Normal. */
	class: "normal" | "background";
	task: string | null;
}

export type Admission =
	| { admitted: true }
	| {
			admitted: false;
			/** Why it waits, starting with `GOVERNOR_HOLD`. */
			reason: GovernorReason;
			/** Whether memory holds it rather than CPU. */
			memory: boolean;
			/** When it began waiting, epoch milliseconds. */
			since: number;
	  };

export interface PendingStart extends Pending {
	id: string;
}

/** How long one start taken through the gate waited. */
export interface AdmissionWait {
	id: string;
	class: "normal" | "background";
	waitedMs: number;
}

/**
 * Where agent starts wait for the governor while it is `active` with
 * `admission` on: the queue runner asks for each queued task it would start,
 * the scheduler for each automatic agent it would place. A start waits here
 * until the governor's tick admits it; while the gate does not govern, every
 * ask is admitted at once, so the callers' legacy paths run unchanged.
 *
 * The gate never decides by itself: the governor reads `pending()` each tick
 * and calls `admit` or `hold`. Interactive sessions and merge checks never
 * ask, so nothing the user is watching, and no merge holding the premerge
 * lock, can wait behind a held start.
 */
export class AdmissionGate implements Eventful<AdmissionEvents> {
	readonly #dispatcher = new Dispatcher<AdmissionEvents>();
	readonly events = this.#dispatcher.events;
	readonly #deps: AdmissionDeps;
	readonly #pending = new Map<string, Pending>();
	/** Admitted and not yet taken by their asker. */
	readonly #admitted = new Set<string>();
	/** Starts taken through the gate, so a conversation reopening is not held again. */
	readonly #through = new Set<string>();
	/** How long each start taken through waited, oldest first, until drained. */
	#waits: AdmissionWait[] = [];

	constructor(deps: AdmissionDeps) {
		this.#deps = deps;
	}

	/** Whether starts wait for the governor now: `active` with `admission` on. */
	get governing(): boolean {
		return this.#deps.governing();
	}

	/**
	 * Whether `start` may go now. Ungoverned, it may; governed, a start the
	 * governor admitted goes once (taking its admission, unless `take` is
	 * false, as for one with no room to start yet), and any other waits,
	 * joining the line the first time it asks.
	 */
	ask(start: StartAsk, { take = true }: { take?: boolean } = {}): Admission {
		if (!this.governing || this.#through.has(start.id)) {
			this.#pending.delete(start.id);
			this.#admitted.delete(start.id);
			return ADMITTED;
		}
		const now = this.#deps.now();
		if (!take && this.#admitted.has(start.id)) {
			return ADMITTED;
		}
		if (this.#admitted.delete(start.id)) {
			const pending = this.#pending.get(start.id);
			this.#pending.delete(start.id);
			this.#taken(start.id, pending, now);
			return ADMITTED;
		}
		let pending = this.#pending.get(start.id);
		if (pending === undefined) {
			pending = {
				workload: workloadOf(start),
				since: now,
				reason: FIRST_REASON,
				memory: false,
			};
			this.#pending.set(start.id, pending);
			this.#changed();
		}
		return {
			admitted: false,
			reason: pending.reason,
			memory: pending.memory,
			since: pending.since,
		};
	}

	/** Takes `id` out of line, as when its start is stopped or given up. */
	withdraw(id: string): void {
		const was = this.#pending.delete(id) || this.#admitted.delete(id);
		if (was) {
			this.#changed();
		}
	}

	/** The starts waiting for a decision, oldest first. */
	pending(): PendingStart[] {
		return [...this.#pending.entries()]
			.filter(([id]) => !this.#admitted.has(id))
			.map(([id, pending]) => ({ id, ...pending }))
			.sort((one, other) => one.since - other.since);
	}

	/** Lets `id` go at its asker's next look; whether it was waiting. */
	admit(id: string): boolean {
		if (!this.#pending.has(id)) {
			return false;
		}
		this.#admitted.add(id);
		this.#changed();
		return true;
	}

	/** Keeps `id` waiting, saying `reason` to whoever shows it. */
	hold(id: string, reason: GovernorReason, memory: boolean): boolean {
		const pending = this.#pending.get(id);
		if (pending === undefined) {
			return false;
		}
		if (pending.reason !== reason || pending.memory !== memory) {
			pending.reason = reason;
			pending.memory = memory;
			this.#changed();
		}
		return true;
	}

	/**
	 * Lets every waiting start go, as the flag going off, leaving `active` or
	 * a trip does; resolves with how many were waiting. Each goes through the
	 * legacy path at its asker's next look, which this wakes.
	 */
	release(): number {
		const released = this.#pending.size;
		const now = this.#deps.now();
		for (const [id, pending] of this.#pending) {
			this.#taken(id, pending, now);
		}
		this.#pending.clear();
		this.#admitted.clear();
		this.#changed();
		return released;
	}

	/** The waits of the starts taken through since the last drain, oldest first. */
	drainWaits(): AdmissionWait[] {
		const waits = this.#waits;
		this.#waits = [];
		return waits;
	}

	/** Tells the callers to ask again, as after the gate stops governing. */
	wake(): void {
		this.#changed();
	}

	#taken(id: string, pending: Pending | undefined, now: number): void {
		this.#through.add(id);
		if (this.#through.size > THROUGH_KEPT) {
			const [oldest] = this.#through;
			if (oldest !== undefined) {
				this.#through.delete(oldest);
			}
		}
		if (pending !== undefined) {
			this.#waits.push({
				id,
				class:
					pending.workload.class === "background" ? "background" : "normal",
				waitedMs: now - pending.since,
			});
			if (this.#waits.length > WAITS_KEPT) {
				this.#waits.splice(0, this.#waits.length - WAITS_KEPT);
			}
		}
	}

	#changed(): void {
		this.#dispatcher.dispatch("changed");
	}
}

/** What the reason says before the governor's first tick looks at a start. */
export const FIRST_REASON: GovernorReason =
	"waits on the governor: deciding when it can start";

/** Whether a queue spot's `reason` is a governor admission hold. */
export function governorHold(reason: string): boolean {
	return reason.startsWith(GOVERNOR_HOLD);
}

/** Starts remembered as through the gate. */
const THROUGH_KEPT = 2000;
/** Waits kept between drains. */
const WAITS_KEPT = 1000;

const ADMITTED: Admission = { admitted: true };

interface Pending {
	workload: Workload;
	since: number;
	reason: GovernorReason;
	memory: boolean;
}

function workloadOf(start: StartAsk): Workload {
	return {
		id: start.id,
		kind: "conversation",
		class: start.class,
		label: start.label,
		task: start.task,
	};
}
