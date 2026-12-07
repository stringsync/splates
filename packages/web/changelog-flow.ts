import type {
	ChangelogPage,
	ChangelogPending,
	ChangelogRelease,
} from "@splates/server/changelog/browser";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import type { ChangelogQuery } from "./api/changelog";

type ChangelogEvents = { changed: undefined };

/** What the Changelog page shows of the pages read so far. */
export interface ChangelogFeed {
	pending: ChangelogPending[];
	releases: ChangelogRelease[];
	/** The cursor of the page after these, absent once every one is read. */
	next?: string;
}

/**
 * What the Changelog page shows: the project folders to pick from, the feed
 * of the one picked (or all), and why a read failed.
 */
export interface ChangelogState {
	/** Every project folder with a changelog; empty until the first read. */
	projects: string[];
	/** The pages read for `picked`; undefined while its first page loads. */
	feed: ChangelogFeed | undefined;
	/** Whether the next page is on its way. */
	loadingMore: boolean;
	failed: string | undefined;
	picked: string | undefined;
}

/** What a revisit of the Changelog page opens on before it reads again. */
export type ChangelogShown = Pick<
	ChangelogState,
	"projects" | "feed" | "picked"
>;

/**
 * Reads the changelogs a page at a time: `read` loads the first page of the
 * project picked, `more` the next, and `pick` starts over for another.
 */
export class ChangelogFlow implements Eventful<ChangelogEvents> {
	readonly #dispatcher = new Dispatcher<ChangelogEvents>();
	readonly events = this.#dispatcher.events;
	state: ChangelogState = {
		projects: [],
		feed: undefined,
		loadingMore: false,
		failed: undefined,
		picked: undefined,
	};
	#disposed = false;
	// Bumped on each pick, so a page read for the project picked before lands nowhere.
	#generation = 0;

	constructor(
		private readonly load: (query: ChangelogQuery) => Promise<ChangelogPage>,
		private readonly last: ChangelogShown = {
			projects: [],
			feed: undefined,
			picked: undefined,
		},
	) {
		this.state = { ...this.state, ...last };
	}

	/** Reads the first page of the project picked; a failure shows as `failed`. */
	async read(): Promise<void> {
		const generation = this.#generation;
		try {
			const page = await this.load(this.#query(undefined));
			if (generation !== this.#generation) {
				return;
			}
			this.#set({
				projects: page.projects,
				feed: {
					pending: page.pending,
					releases: page.releases,
					...(page.next !== undefined && { next: page.next }),
				},
				failed: undefined,
			});
		} catch (error) {
			if (generation === this.#generation) {
				this.#set({ failed: messageOf(error) });
			}
		}
	}

	/** Reads the page after those shown, when there is one and it is not on its way. */
	async more(): Promise<void> {
		const feed = this.state.feed;
		if (feed?.next === undefined || this.state.loadingMore) {
			return;
		}
		const generation = this.#generation;
		this.#set({ loadingMore: true });
		try {
			const page = await this.load(this.#query(feed.next));
			if (generation !== this.#generation) {
				return;
			}
			this.#set({
				feed: {
					pending: feed.pending,
					releases: [...feed.releases, ...page.releases],
					...(page.next !== undefined && { next: page.next }),
				},
				loadingMore: false,
				failed: undefined,
			});
		} catch (error) {
			if (generation === this.#generation) {
				this.#set({ loadingMore: false, failed: messageOf(error) });
			}
		}
	}

	/** Shows only project `name`, or every project given none, from its first page. */
	pick(name: string | undefined): void {
		this.#generation++;
		this.#set({
			picked: name,
			feed: undefined,
			loadingMore: false,
			failed: undefined,
		});
		void this.read();
	}

	dispose(): void {
		this.#disposed = true;
	}

	#query(cursor: string | undefined): ChangelogQuery {
		return {
			...(this.state.picked !== undefined && { folder: this.state.picked }),
			...(cursor !== undefined && { cursor }),
		};
	}

	#set(change: Partial<ChangelogState>): void {
		if (this.#disposed) {
			return;
		}
		this.state = { ...this.state, ...change };
		this.last.projects = this.state.projects;
		this.last.feed = this.state.feed;
		this.last.picked = this.state.picked;
		this.#dispatcher.dispatch("changed");
	}
}
