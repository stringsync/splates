import type {
	Group,
	OptionValues,
	Rig,
	RigPresets,
	RigsPage,
	RunView,
} from "@splates/server/rigs/browser";
import type { Resource } from "core/disposable";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { Duration, SystemTimer } from "core/time";

/** Everything the Rigs page shows, replaced whole on each change. */
export type RigsState = {
	/** The rigs, runs, trees and presets, once read. */
	listing: RigsPage | null;
	/** Why the last read failed, while it is failing. */
	failed: string | null;
	/** The rig whose start form is open, with the tree it opens on. */
	starting: { group: Group; rig: Rig; tree: string | null } | null;
	/** Keys (`<group>/<rig>`) whose one-click start on main is currently in flight. */
	quickStarting: readonly string[];
	/** Run ids whose stop request is currently in flight. */
	stopping: readonly string[];
	/** Why the last one-click start was refused. */
	refused: string | null;
	/** The run open beside the list, by id. */
	open: string | null;
};

type RigsEvents = { changed: undefined };

/** What the page reads and changes the rigs through. */
export interface RigsApi {
	rigsPage(opts: { fresh?: boolean }): Promise<RigsPage>;
	startRun(request: {
		group: string;
		rig: string;
		tree: string;
		values: OptionValues;
		preset: string | null;
	}): Promise<RunView>;
	stopRun(id: string): Promise<void>;
	restartRun(id: string): Promise<RunView>;
}

/** How often the runs are read again while the page is open. */
export const RUNS_EVERY_MS = 2000;

/**
 * The Rigs page's state: the listing, read again every two seconds while
 * watched, the start form open on a rig, and the run open beside the list.
 */
export class RigsFlow implements Eventful<RigsEvents>, Resource {
	readonly #dispatcher = new Dispatcher<RigsEvents>();
	readonly events = this.#dispatcher.events;
	state: RigsState = {
		listing: null,
		failed: null,
		starting: null,
		quickStarting: [],
		stopping: [],
		refused: null,
		open: null,
	};

	constructor(
		private readonly api: RigsApi,
		private readonly last: { listing: RigsPage | null } = { listing: null },
	) {
		this.state = { ...this.state, listing: last.listing };
	}

	#timer: Resource | null = null;

	/** Reads the listing now and every two seconds, until the watch or the flow is disposed. */
	watch(every = RUNS_EVERY_MS): Resource {
		this.dispose();
		void this.refresh();
		this.#timer = new SystemTimer().setInterval(
			() => void this.refresh(),
			Duration.ms(every),
		);
		return { dispose: () => this.dispose() };
	}

	dispose(): void {
		if (this.#timer !== null) {
			this.#timer.dispose();
			this.#timer = null;
		}
	}

	/** Reads the listing again; `fresh` runs every rig command's describe first. */
	async refresh(fresh = false): Promise<void> {
		try {
			this.#set({ listing: await this.api.rigsPage({ fresh }), failed: null });
		} catch (error) {
			this.#set({
				failed: messageOf(error),
			});
		}
	}

	/** The run open beside the list, as last read. */
	opened(): RunView | null {
		const { listing, open } = this.state;
		return listing?.runs.find((run) => run.id === open) ?? null;
	}

	/** The trees `rig` of `group` runs on now, where it cannot start again. */
	busy(group: string, rig: string): string[] {
		return (this.state.listing?.runs ?? [])
			.filter(
				(run) =>
					run.group === group && run.rig === rig && run.state !== "exited",
			)
			.map((run) => run.tree);
	}

	/** The live run of `rig` in `group` on main, or null if none is active there. */
	mainRun(group: string, rig: string): RunView | null {
		const main = this.#mainTree();
		return (
			this.state.listing?.runs.find(
				(run) =>
					run.group === group &&
					run.rig === rig &&
					run.tree === main &&
					run.state !== "exited",
			) ?? null
		);
	}

	/** Starts `rig` of `group` on main with default options, returning its run id or null if refused. */
	async quickStart(group: Group, rig: Rig): Promise<string | null> {
		const key = `${group.name}/${rig.name}`;
		if (this.state.quickStarting.includes(key)) {
			return null;
		}
		const values: OptionValues = Object.fromEntries(
			rig.options.map((option) => [option.name, option.default]),
		);
		this.#set({
			quickStarting: [...this.state.quickStarting, key],
			refused: null,
		});
		try {
			const run = await this.api.startRun({
				group: group.name,
				rig: rig.name,
				tree: this.#mainTree(),
				values,
				preset: null,
			});
			this.#set({
				quickStarting: this.state.quickStarting.filter((each) => each !== key),
			});
			this.started(run.id);
			return run.id;
		} catch (error) {
			this.#set({
				quickStarting: this.state.quickStarting.filter((each) => each !== key),
				refused: messageOf(error),
			});
			return null;
		}
	}

	/** Opens the start form of `rig`, on `tree` when given. */
	startForm(group: Group, rig: Rig, tree: string | null = null): void {
		this.#set({ starting: { group, rig, tree }, refused: null });
	}

	closeStart(): void {
		this.#set({ starting: null });
	}

	/** Closes the start form on run `id` having started, and opens it. */
	started(id: string): void {
		this.#set({ starting: null, open: id });
		void this.refresh();
	}

	open(id: string | null): void {
		this.#set({ open: id });
	}

	/** Stops run `id`, or dismisses it once exited, closing it once it leaves the list. */
	async stop(id: string): Promise<void> {
		if (this.state.stopping.includes(id)) {
			return;
		}
		this.#set({ stopping: [...this.state.stopping, id] });
		try {
			await this.api.stopRun(id);
			await this.refresh();
			const stillListed =
				this.state.listing?.runs.some((run) => run.id === id) ?? false;
			if (this.state.open === id && !stillListed) {
				this.#set({ open: null });
			}
		} finally {
			this.#set({
				stopping: this.state.stopping.filter((each) => each !== id),
			});
		}
	}

	/** Restarts run `id` with the same options, keeping it open; says why when refused. */
	async restart(id: string): Promise<void> {
		try {
			await this.api.restartRun(id);
			this.#set({ refused: null });
		} catch (error) {
			this.#set({ refused: messageOf(error) });
		}
		await this.refresh();
	}

	/** Dismisses exited run `id` and opens the start form again on its tree. */
	async again(run: RunView): Promise<void> {
		const group = this.state.listing?.groups.find(
			(each) => each.name === run.group,
		);
		const rig = group?.rigs.find((each) => each.name === run.rig);
		await this.stop(run.id);
		if (group !== undefined && rig !== undefined) {
			this.startForm(group, rig, run.tree);
		}
	}

	/** Takes the presets a save or drop answered with. */
	presets(presets: RigPresets): void {
		const { listing } = this.state;
		if (listing !== null) {
			this.#set({ listing: { ...listing, presets } });
		}
	}

	#mainTree(): string {
		const trees = this.state.listing?.trees ?? [];
		return trees.includes("main") ? "main" : (trees[0] ?? "main");
	}

	#set(change: Partial<RigsState>): void {
		this.state = { ...this.state, ...change };
		this.last.listing = this.state.listing;
		this.#dispatcher.dispatch("changed");
	}
}
