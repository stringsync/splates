import type { FinishedTask } from "@splates/server/tasks";
import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { ApiError, answered, scoped } from "./api";

export type FinishedTasksEvents = { changed: undefined };

/**
 * Reads the project's finished tasks list, keeping the last loaded list if a
 * refresh fails and discarding stale responses.
 */
export class FinishedTasksController
	implements Eventful<FinishedTasksEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<FinishedTasksEvents>();
	readonly events = this.dispatcher.events;

	listed: FinishedTask[] | undefined = undefined;
	failed = false;

	private disposed = false;
	private runs = 0;

	/** Fetches the finished tasks list from the server. */
	load(): void {
		const run = ++this.runs;
		void fetchFinishedTasks().then(
			(read) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.listed = read;
				this.failed = false;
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
	}

	dispose(): void {
		this.disposed = true;
		this.runs += 1;
	}
}

/** Every task that merged or was removed in this project, newest first. */
export async function fetchFinishedTasks(): Promise<FinishedTask[]> {
	const response = await answered(scoped("/api/finished"));
	if (!response.ok) {
		throw new ApiError("error", `finished tasks: ${response.status}`);
	}
	return (await response.json()) as FinishedTask[];
}
