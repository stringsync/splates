import type { RecSessions } from "@splates/server/rec/browser";
import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { Duration, SystemTimer, type Timer } from "core/time";
import { recSessions, searchRecSessions } from "./api";

export type RecHistoryEvents = { changed: undefined };

const SEARCH_DEBOUNCE = Duration.ms(200);
const DEFAULT_TIMER = new SystemTimer();

/**
 * Loads saved Rec sessions and debounces full-text searches over their names
 * and transcripts, ignoring stale responses once superseded or disposed.
 */
export class RecHistoryController
	implements Eventful<RecHistoryEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<RecHistoryEvents>();
	readonly events = this.dispatcher.events;

	store: RecSessions | undefined = undefined;
	failed = false;
	query = "";
	matches: ReadonlySet<string> | undefined = undefined;

	private disposed = false;
	private searchRuns = 0;
	private debounce: Resource | undefined = undefined;

	constructor(
		private readonly timer: Timer = DEFAULT_TIMER,
		private readonly last: { store: RecSessions | undefined } = {
			store: undefined,
		},
	) {
		this.store = last.store;
	}

	/** Reads the saved Rec sessions from the server. */
	load(): void {
		void recSessions().then(
			(store) => {
				if (this.disposed) {
					return;
				}
				this.store = store;
				this.last.store = store;
				this.failed = false;
				this.dispatcher.dispatch("changed");
			},
			() => {
				if (this.disposed) {
					return;
				}
				this.failed = true;
				this.dispatcher.dispatch("changed");
			},
		);
	}

	/** Updates the search query and debounces the server search when non-empty. */
	setQuery(query: string): void {
		this.query = query;
		this.debounce?.dispose();
		this.debounce = undefined;
		const run = ++this.searchRuns;
		if (query.trim() === "") {
			this.matches = undefined;
			this.dispatcher.dispatch("changed");
			return;
		}
		this.dispatcher.dispatch("changed");
		this.debounce = this.timer.setTimeout(() => {
			this.debounce = undefined;
			void searchRecSessions(query).then(
				(found) => {
					if (this.disposed || run !== this.searchRuns) {
						return;
					}
					this.matches = new Set(found.map((each) => each.name));
					this.dispatcher.dispatch("changed");
				},
				() => {
					if (this.disposed || run !== this.searchRuns) {
						return;
					}
					this.matches = new Set();
					this.dispatcher.dispatch("changed");
				},
			);
		}, SEARCH_DEBOUNCE);
	}

	dispose(): void {
		this.disposed = true;
		this.searchRuns += 1;
		this.debounce?.dispose();
		this.debounce = undefined;
	}
}
