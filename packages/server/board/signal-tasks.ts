import { SystemWallClock } from "core/time";
import { fail } from "../exit";
import { checkName, dotted } from "../signals/signal-book";
import { sinceOf } from "../signals/time";
import type { SignalRaise } from "../signals/types";
import type { ClosesOn, Firing, StalledGate, TaskRecord } from "./task";
import type { Tasks } from "./tasks";

const wallClock = new SystemWallClock();

/**
 * What `--closes-on <signal>`, `--since <time>`, and optional `--group <name>`
 * say, as a record: a firing after `since`, by default after now, closes the
 * task. A call such as `clock.in("2 days")` is kept as written.
 */
export function closesOnFrom(
	signal: string,
	since: string,
	now: number,
	group = "",
): ClosesOn {
	const name = signal.includes("(") ? dotted(signal) : checkName(signal);
	const trimmedGroup = group.trim();
	return {
		signal: name,
		since: since === "" ? new Date(now).toISOString() : sinceOf(since, now),
		...(trimmedGroup === "" ? {} : { group: trimmedGroup }),
	};
}

/** `--since` without `--closes-on` means nothing: refuse it rather than drop it. */
export function sinceNeedsSignal(closesOn: string, since: string): void {
	if (since !== "" && closesOn === "") {
		fail("usage", "--since says from when a firing counts: add --closes-on", {
			since,
		});
	}
}

/** `--group` without `--closes-on` means nothing: refuse it rather than drop it. */
export function groupNeedsSignal(closesOn: string, group: string): void {
	if (group.trim() !== "" && (closesOn === "" || closesOn === "none")) {
		fail(
			"usage",
			"--group pairs mutually exclusive gate tasks: add --closes-on",
			{ group },
		);
	}
}

/** The tasks of `states` that close on a signal, and have not yet closed. */
export function signalTasks(states: readonly TaskRecord[]): TaskRecord[] {
	return states.filter((each) => each.closesOn !== undefined);
}

/** What the board needs of the signal service to close tasks on firings. */
interface SignalTaskDeps {
	tasks: Tasks;
	/** Every raise of the last week, by signal name, oldest first. */
	raises(): Promise<Record<string, SignalRaise[]>>;
	/** Something began to subscribe to `name`: its probe runs now. */
	subscribed(name: string): Promise<void>;
	/** A subscription to `name` ended: its probe may stop if orphaned. */
	unsubscribed?(name: string): Promise<void>;
	now?(): number;
	log: { error(message: string): void };
}

/**
 * Closes board tasks on signals. Call `sweep` after a task or a signal
 * changes, and ask `on` or `list` which tasks wait on which signal.
 */
export class SignalTasks {
	readonly #known = new Set<string>();
	#sweeping: Promise<void> = Promise.resolve();

	constructor(private readonly deps: SignalTaskDeps) {}

	/** How many active (non-stalled) open tasks close on `name`. */
	async on(name: string): Promise<number> {
		const wanted = dotted(name);
		return signalTasks(await this.deps.tasks.stored()).filter(
			(each) =>
				each.closesOn?.stalled === undefined &&
				dotted(each.closesOn?.signal ?? "") === wanted,
		).length;
	}

	/** Every open task that closes on a signal, with the signal's name and any stalled state. */
	async list(): Promise<
		{ id: number; subject: string; signal: string; stalled?: StalledGate }[]
	> {
		return signalTasks(await this.deps.tasks.stored()).map((each) => ({
			id: each.id,
			subject: each.subject,
			signal: dotted(each.closesOn?.signal ?? ""),
			...(each.closesOn?.stalled === undefined
				? {}
				: { stalled: each.closesOn.stalled }),
		}));
	}

	/**
	 * Marks open gate tasks on `name` stalled after its probe timed out or broke,
	 * excluding them from active subscriptions while keeping them and their
	 * blocked downstream tasks on the board.
	 */
	stall(name: string, reason: string): Promise<void> {
		this.#sweeping = this.#sweeping
			.then(() => this.#markStalled(name, reason))
			.catch((error) => {
				this.deps.log.error(`stalling tasks on ${name}: ${String(error)}`);
			});
		return this.#sweeping;
	}

	/** Clears stalled state on open gate tasks for `name`, e.g. when a new probe starts. */
	unstall(name: string): Promise<void> {
		this.#sweeping = this.#sweeping
			.then(() => this.#clearStalled(name))
			.catch((error) => {
				this.deps.log.error(`unstalling tasks on ${name}: ${String(error)}`);
			});
		return this.#sweeping;
	}

	/** Ends each open task whose signal was fired after its `since`, and starts the probe of each other one's signal once. */
	sweep(): Promise<void> {
		this.#sweeping = this.#sweeping
			.then(() => this.#close())
			.catch((error) => {
				this.deps.log.error(`closing tasks on signals: ${String(error)}`);
			});
		return this.#sweeping;
	}

	async #close(): Promise<void> {
		const open = signalTasks(await this.deps.tasks.stored());
		const raises = await this.deps.raises();
		const removed = new Set<number>();
		const unsubscribed = new Set<string>();
		for (const task of open) {
			if (removed.has(task.id)) {
				continue;
			}
			const closesOn = task.closesOn as ClosesOn;
			const name = dotted(closesOn.signal);
			const fired = (raises[name] ?? []).findLast(
				(each) => each.at > closesOn.since,
			);
			if (fired === undefined) {
				if (closesOn.stalled === undefined && !this.#known.has(name)) {
					this.#known.add(name);
					await this.deps.subscribed(name).catch((error: unknown) => {
						this.deps.log.error(`probing ${name}: ${String(error)}`);
					});
				}
				continue;
			}
			const firing: Firing = {
				signal: name,
				at: fired.at,
				payload: fired.payload,
			};
			await (await this.deps.tasks.find(task.id)).remove(firing);
			removed.add(task.id);
			unsubscribed.add(name);
			if (closesOn.group !== undefined) {
				const siblings = signalTasks(await this.deps.tasks.stored()).filter(
					(other) =>
						other.id !== task.id && other.closesOn?.group === closesOn.group,
				);
				for (const sibling of siblings) {
					if (removed.has(sibling.id)) {
						continue;
					}
					const siblingSignal = dotted(sibling.closesOn?.signal ?? "");
					// Re-check existence in case an earlier sibling's cascade already removed it.
					const live = await this.deps.tasks.stored();
					if (!live.some((each) => each.id === sibling.id)) {
						removed.add(sibling.id);
						continue;
					}
					await (await this.deps.tasks.find(sibling.id)).remove();
					removed.add(sibling.id);
					if (siblingSignal !== "") {
						unsubscribed.add(siblingSignal);
					}
				}
			}
		}
		for (const signal of unsubscribed) {
			if ((await this.on(signal)) === 0) {
				this.#known.delete(signal);
				await this.deps.unsubscribed?.(signal).catch((error: unknown) => {
					this.deps.log.error(`unsubscribing ${signal}: ${String(error)}`);
				});
			}
		}
	}

	async #markStalled(name: string, reason: string): Promise<void> {
		const wanted = dotted(name);
		const at = new Date(
			(this.deps.now ?? (() => wallClock.now()))(),
		).toISOString();
		const open = signalTasks(await this.deps.tasks.stored()).filter(
			(each) =>
				each.closesOn?.stalled === undefined &&
				dotted(each.closesOn?.signal ?? "") === wanted,
		);
		for (const task of open) {
			await this.deps.tasks.revise(task.id, (state) => {
				if (state.closesOn === undefined) {
					return state;
				}
				return {
					...state,
					closesOn: {
						...state.closesOn,
						stalled: { at, reason },
					},
				};
			});
		}
		this.#known.delete(wanted);
	}

	async #clearStalled(name: string): Promise<void> {
		const wanted = dotted(name);
		const open = signalTasks(await this.deps.tasks.stored()).filter(
			(each) =>
				each.closesOn?.stalled !== undefined &&
				dotted(each.closesOn?.signal ?? "") === wanted,
		);
		for (const task of open) {
			await this.deps.tasks.revise(task.id, (state) => {
				if (state.closesOn?.stalled === undefined) {
					return state;
				}
				const { stalled: _stalled, ...closesOn } = state.closesOn;
				return { ...state, closesOn };
			});
		}
		this.#known.delete(wanted);
	}
}
