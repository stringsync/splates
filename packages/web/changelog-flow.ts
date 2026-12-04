import type { ChangelogPage } from "@splates/server/changelog/browser";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";

type ChangelogEvents = { changed: undefined };

/** What the Changelog page shows: the read, why it failed, and the project picked, if any. */
export interface ChangelogState {
	data: ChangelogPage | undefined;
	failed: string | undefined;
	picked: string | undefined;
}

/** Reads the changelogs once and keeps the project picked. */
export class ChangelogFlow implements Eventful<ChangelogEvents> {
	readonly #dispatcher = new Dispatcher<ChangelogEvents>();
	readonly events = this.#dispatcher.events;
	state: ChangelogState = {
		data: undefined,
		failed: undefined,
		picked: undefined,
	};
	#disposed = false;

	constructor(private readonly load: () => Promise<ChangelogPage>) {}

	/** Reads the changelogs; a failure shows as `failed`. */
	async read(): Promise<void> {
		try {
			const data = await this.load();
			this.#set({ data, failed: undefined });
		} catch (error) {
			this.#set({ failed: messageOf(error) });
		}
	}

	/** Shows only project `name`, or every project given none. */
	pick(name: string | undefined): void {
		this.#set({ picked: name });
	}

	dispose(): void {
		this.#disposed = true;
	}

	#set(change: Partial<ChangelogState>): void {
		if (this.#disposed) {
			return;
		}
		this.state = { ...this.state, ...change };
		this.#dispatcher.dispatch("changed");
	}
}
