import type { FileDiff } from "@splates/server/tasks";
import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { taskDiff } from "./api";

export type ChangesPaneEvents = { changed: undefined };

/**
 * Reads a task's diff against its base, keeping only the newest response and
 * staying silent once disposed.
 */
export class ChangesPaneController
	implements Eventful<ChangesPaneEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<ChangesPaneEvents>();
	readonly events = this.dispatcher.events;

	files: FileDiff[] | undefined = undefined;
	error: string | undefined = undefined;

	private disposed = false;
	private runs = 0;

	constructor(private readonly task: string) {}

	/** Reads the task's diff again. */
	load(): void {
		const run = ++this.runs;
		void taskDiff(this.task).then(
			(read) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.files = read;
				this.error = undefined;
				this.dispatcher.dispatch("changed");
			},
			(failed: unknown) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.error = String(failed);
				this.dispatcher.dispatch("changed");
			},
		);
	}

	dispose(): void {
		this.disposed = true;
		this.runs += 1;
	}
}
