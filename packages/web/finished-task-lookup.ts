import type { FinishedPlan } from "@splates/server/tasks";
import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { answered, scoped } from "./api";
import { fetchFinishedTasks } from "./finished-tasks-controller";

export type FinishedTaskLookupEvents = { changed: undefined };

export type FinishedTaskMatch =
	| { status: "loading" }
	| { status: "found"; key: string }
	| { status: "missing" }
	| { status: "failed" };

/**
 * Looks up the newest finished task with `name`, supporting retries and
 * ignoring stale results once disposed.
 */
export class FinishedTaskLookup
	implements Eventful<FinishedTaskLookupEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<FinishedTaskLookupEvents>();
	readonly events = this.dispatcher.events;

	match: FinishedTaskMatch = { status: "loading" };

	private disposed = false;
	private runs = 0;

	constructor(private readonly name: string) {}

	/** Reads the finished task list and locates the newest entry for `name`. */
	load(): void {
		const run = ++this.runs;
		if (this.match.status !== "loading") {
			this.match = { status: "loading" };
			this.dispatcher.dispatch("changed");
		}
		void fetchFinishedTasks().then(
			async (read) => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				let found = read.find((each) => each.task === this.name)?.key;
				if (found === undefined) {
					const response = await answered(
						scoped(`/api/finished/${encodeURIComponent(this.name)}`),
					).catch(() => null);
					if (this.disposed || run !== this.runs) {
						return;
					}
					if (response?.ok) {
						const archived = (await response.json()) as FinishedPlan;
						found = archived.key;
					}
				}
				this.match =
					found === undefined
						? { status: "missing" }
						: { status: "found", key: found };
				this.dispatcher.dispatch("changed");
			},
			() => {
				if (this.disposed || run !== this.runs) {
					return;
				}
				this.match = { status: "failed" };
				this.dispatcher.dispatch("changed");
			},
		);
	}

	dispose(): void {
		this.disposed = true;
		this.runs += 1;
	}
}
