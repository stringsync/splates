import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { recLog } from "./api";

export type RecSessionLogsEvents = { changed: undefined };

/**
 * Tracks the active log file for a Rec session and loads its text while
 * discarding stale responses when switching files or unmounting.
 */
export class RecSessionLogsController
	implements Eventful<RecSessionLogsEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<RecSessionLogsEvents>();
	readonly events = this.dispatcher.events;

	file: string | undefined;
	text: string | undefined = undefined;

	private disposed = false;
	private runs = 0;

	constructor(
		private readonly name: string,
		files: readonly string[],
	) {
		this.file = files[0];
	}

	/** Selects `file` and reads its contents. */
	select(file: string): void {
		this.file = file;
		this.load();
	}

	/** Loads the currently selected log file, if any. */
	load(): void {
		const run = ++this.runs;
		this.text = undefined;
		this.dispatcher.dispatch("changed");
		if (this.file === undefined) {
			return;
		}
		void recLog(this.name, this.file).then(
			(content) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.text = content;
				this.dispatcher.dispatch("changed");
			},
			() => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.text = "Could not read this log.";
				this.dispatcher.dispatch("changed");
			},
		);
	}

	dispose(): void {
		this.disposed = true;
		this.runs += 1;
	}
}
