import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import {
	type Admission,
	type AdmissionEvents,
	GOVERNOR_HOLD,
	type StartAsk,
} from "./admission";

/**
 * The gate automatic agent starts ask, `inner` (the governor's admission)
 * wrapped so that while an exclusive benchmark lease holds the machine every
 * start waits, saying so, whatever admission would say; and each change in
 * the hold tells the starts to ask again, as `inner`'s own changes do.
 */
export class LeaseStartGate implements Eventful<AdmissionEvents>, Resource {
	readonly #dispatcher = new Dispatcher<AdmissionEvents>();
	readonly events = this.#dispatcher.events;
	readonly #unlisten: () => void;

	constructor(
		private readonly inner: Eventful<AdmissionEvents> & {
			ask(start: StartAsk): Admission;
			withdraw(id: string): void;
		},
		/** Why a lease holds every start now, and since when; null when none does. */
		private readonly hold: () => { reason: string; since: number } | null,
	) {
		this.#unlisten = inner.events.on("changed", () => this.changed());
	}

	ask(start: StartAsk): Admission {
		const held = this.hold();
		if (held !== null) {
			return {
				admitted: false,
				reason: `${GOVERNOR_HOLD}: ${held.reason}`,
				memory: false,
				since: held.since,
			};
		}
		return this.inner.ask(start);
	}

	withdraw(id: string): void {
		this.inner.withdraw(id);
	}

	/** Tells the starts waiting to ask again: call it as a lease starts or stops holding. */
	changed(): void {
		this.#dispatcher.dispatch("changed");
	}

	dispose(): void {
		this.#unlisten();
	}
}
