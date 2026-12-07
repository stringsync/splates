import type { PeriodId } from "@splates/server/stats/browser";
import type { Resource } from "core/disposable";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { type AutopickScores, autopickScores } from "./autopick-api";

export type AutopickScorecardEvents = { changed: undefined };

export type ScoreRead = { scores: AutopickScores } | { error: string };

/** The period and scores a revisit of the scorecard opens on before reading again. */
export type ScorecardShown = {
	period: PeriodId;
	scores: AutopickScores | undefined;
};

/**
 * Loads Autopick scorecard outcomes for the selected period, discarding stale
 * responses when the period, rules, or mount changes.
 */
export class AutopickScorecardController
	implements Eventful<AutopickScorecardEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<AutopickScorecardEvents>();
	readonly events = this.dispatcher.events;

	period: PeriodId = "7d";
	read: ScoreRead | undefined = undefined;

	private disposed = false;
	private runs = 0;

	constructor(
		private readonly last: ScorecardShown = { period: "7d", scores: undefined },
	) {
		this.period = last.period;
		this.read = last.scores === undefined ? undefined : { scores: last.scores };
	}

	/** Switches to `period`, clears the shown scorecard, and reads the new period. */
	setPeriod(period: PeriodId): void {
		if (period === this.period) {
			return;
		}
		this.period = period;
		this.last.period = period;
		this.last.scores = undefined;
		this.reload();
	}

	/** Clears the current read and fetches the active period again. */
	reload(): void {
		this.read = undefined;
		this.dispatcher.dispatch("changed");
		this.refresh();
	}

	/** Fetches the active period while keeping any current scores on screen until ready. */
	refresh(): void {
		const run = ++this.runs;
		void autopickScores(this.period).then(
			(scores) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.read = { scores };
				this.last.scores = scores;
				this.dispatcher.dispatch("changed");
			},
			(error: unknown) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.read = {
					error: messageOf(error),
				};
				this.dispatcher.dispatch("changed");
			},
		);
	}

	dispose(): void {
		this.disposed = true;
		this.runs += 1;
	}
}
