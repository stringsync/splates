import type { UnusedQuotaReport } from "@splates/server/spend";
import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { unusedQuota } from "./api";

export type UnusedQuotaEvents = { changed: undefined };

export type Lookback = 28 | 90;

/**
 * Loads the unused-quota report for the selected lookback window and reloads
 * cleanly when the window or billing inputs change.
 */
export class UnusedQuotaController
	implements Eventful<UnusedQuotaEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<UnusedQuotaEvents>();
	readonly events = this.dispatcher.events;

	days: Lookback = 28;
	report: UnusedQuotaReport | undefined = undefined;
	error: string | undefined = undefined;

	private disposed = false;
	private runs = 0;

	/** Switches the lookback window and reads its report. */
	setDays(days: Lookback): void {
		if (days === this.days) {
			return;
		}
		this.days = days;
		this.dispatcher.dispatch("changed");
		this.load();
	}

	/** Fetches the report for the active lookback window. */
	load(): void {
		const run = ++this.runs;
		void unusedQuota(this.days).then(
			(next) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.report = next;
				this.error = undefined;
				this.dispatcher.dispatch("changed");
			},
			(caught: Error) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.error = caught.message;
				this.dispatcher.dispatch("changed");
			},
		);
	}

	dispose(): void {
		this.disposed = true;
		this.runs += 1;
	}
}
