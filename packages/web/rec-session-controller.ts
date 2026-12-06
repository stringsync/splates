import type { RecSessionDetail } from "@splates/server/rec/browser";
import type { Resource } from "core/disposable";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { recSession, recSessions } from "./api";

export type RecSessionEvents = { changed: undefined };

/**
 * Loads one saved Rec session and surfaces errors from session actions
 * (rename, delete, open folder, send to agent), silent once disposed.
 */
export class RecSessionController
	implements Eventful<RecSessionEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<RecSessionEvents>();
	readonly events = this.dispatcher.events;

	session: RecSessionDetail | undefined = undefined;
	policy: string | undefined = undefined;
	failed = false;
	problem: string | undefined = undefined;

	private disposed = false;
	private runs = 0;

	constructor(private readonly name: string) {}

	/** Reads the session's details from the server. */
	load(): void {
		const run = ++this.runs;
		this.session = undefined;
		this.failed = false;
		this.dispatcher.dispatch("changed");
		void recSession(this.name).then(
			(loaded) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.session = loaded;
				this.dispatcher.dispatch("changed");
			},
			() => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.failed = true;
				this.dispatcher.dispatch("changed");
			},
		);
		void recSessions().then(
			(store) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.policy = store.policy || undefined;
				this.dispatcher.dispatch("changed");
			},
			() => {},
		);
	}

	/** Runs an async session action, clearing or recording any error message. */
	async attempt(work: () => Promise<void>): Promise<void> {
		try {
			await work();
			if (this.disposed) {
				return;
			}
			this.problem = undefined;
			this.dispatcher.dispatch("changed");
		} catch (error: unknown) {
			if (this.disposed) {
				return;
			}
			this.problem = messageOf(error);
			this.dispatcher.dispatch("changed");
		}
	}

	dispose(): void {
		this.disposed = true;
		this.runs += 1;
	}
}
