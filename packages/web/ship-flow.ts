import type {
	Bump,
	Composed,
	Currents,
	Listing,
	Offered,
	Pick,
	RunState,
	Shippables,
	SuggestedRelease,
	Suggestions,
	Supervise,
	Unshipped,
} from "@splates/server/ship";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { firstChoice, type Picks, picksOf } from "./ship-pick-list";

/** Where the Ships page is: picking, choosing what is needed first, or reviewing. */
export type Stage =
	| { at: "pick" }
	| { at: "needed"; offered: Offered[] }
	| { at: "review"; plan: Composed; offered: Offered[]; picks: Pick[] };

/** Everything the Ships page shows, replaced whole on each change. */
export type ShipFlowState = {
	/** The targets, once read. */
	listing: Listing | null;
	/** Why the targets could not be read. */
	failed: string | null;
	/** Each target's unshipped commit count, as far as counted yet. */
	unshipped: Unshipped;
	counting: boolean;
	readingVersion: boolean;
	readingSuggestions: boolean;
	/** Each target's current version, as far as read yet. */
	current: Currents;
	/** The versions each target may ship, as far as read yet. */
	shippable: Shippables;
	/** Each target's suggested bump and release notes, as far as read yet. */
	suggestions: Suggestions;
	picks: Picks;
	/** The targets added on the Needed first screen, each with its bump. */
	added: Picks;
	stage: Stage;
	/** A plan is being composed. */
	planning: boolean;
	/** Why the last plan or start was refused. */
	refused: string | null;
	/** The ship is being started. */
	starting: boolean;
	/** The run under way, or null; while there is one, no other can start. */
	active: RunState | null;
	/**
	 * Supervision of the ship to start: whether it is on, and how many fixes
	 * the supervisor may send by itself (kept while off).
	 */
	supervise: { on: boolean; budget: number };
	autoApprove: boolean;
};

/** The fixes a supervised ship starts with, and the most the Review screen offers. */
export const SUPERVISE_FIXES = 5;
export const SUPERVISE_MOST = 10;

/**
 * Takes the Ships page from a pick, through the targets the pick needs
 * shipped first, to the plan to review: one method per control on the page.
 */
export class ShipFlow implements Eventful<ShipFlowEvents> {
	private readonly dispatcher = new Dispatcher<ShipFlowEvents>();
	readonly events = this.dispatcher.events;
	state: ShipFlowState = {
		listing: null,
		failed: null,
		unshipped: {},
		counting: true,
		readingVersion: true,
		readingSuggestions: true,
		current: {},
		shippable: {},
		suggestions: {},
		picks: new Map(),
		added: new Map(),
		stage: { at: "pick" },
		planning: false,
		refused: null,
		starting: false,
		active: null,
		supervise: { on: true, budget: SUPERVISE_FIXES },
		autoApprove: true,
	};

	/** Bumped by every run the stream pushes, so a read begun before it is stale. */
	private pushed = 0;

	/** Monotonic counter so an older Review re-plan never overwrites a newer one. */
	private planSeq = 0;

	/** Target names whose bump the user explicitly overrode, so late suggestions do not overwrite them. */
	private readonly overridden = new Set<string>();

	constructor(private readonly planner: Planner) {}

	/** The targets as read, or why they could not be. */
	listed(listing: Listing): void {
		this.set({ listing });
	}

	/** Switches supervision of the ship to start on or off. */
	supervising(on: boolean): void {
		this.set({ supervise: { ...this.state.supervise, on } });
	}

	/** Switches auto-approving of the ship to start on or off. */
	autoApproving(on: boolean): void {
		this.set({ autoApprove: on });
	}

	/** Sets the supervisor's fixes, from 1 to {@link SUPERVISE_MOST}. */
	fixes(budget: number): void {
		const kept = Math.min(SUPERVISE_MOST, Math.max(1, Math.round(budget)));
		this.set({ supervise: { ...this.state.supervise, budget: kept } });
	}

	/** The unshipped counts, once they come back. */
	counted(unshipped: Unshipped): void {
		this.set({ unshipped, counting: false });
	}

	/** The current versions, once they come back. */
	versioned(current: Currents): void {
		this.set({ current, readingVersion: false });
	}

	/** The versions each target may ship, once they come back. */
	shippables(shippable: Shippables): void {
		this.set({ shippable });
	}

	/** The bump suggestions, once they come back; upgrades any unoverridden default picks. */
	suggested(suggestions: Suggestions): void {
		const { listing, picks, added } = this.state;
		const served = new Map(
			(listing?.targets ?? []).map((each) => [each.plan.name, each]),
		);
		const upgrade = (map: Picks): Picks => {
			let changed = false;
			const next = new Map(map);
			for (const [name, choice] of map) {
				const suggestion = suggestions[name];
				const target = served.get(name);
				if (
					suggestion !== undefined &&
					target !== undefined &&
					!this.overridden.has(name) &&
					choice === firstChoice(target)
				) {
					const suggestedChoice = firstChoice(target, suggestion);
					if (suggestedChoice !== choice) {
						next.set(name, suggestedChoice);
						changed = true;
					}
				}
			}
			return changed ? next : map;
		};
		this.set({
			suggestions,
			readingSuggestions: false,
			picks: upgrade(picks),
			added: upgrade(added),
		});
	}

	unlisted(error: unknown): void {
		this.set({ failed: messageOf(error) });
	}

	/**
	 * Call before reading the runs, and pass what it returns to
	 * {@link underWay} and {@link newest}, which then drop the read if the
	 * stream pushed a run meanwhile.
	 */
	reading(): number {
		// A pushed run is newer than any read begun before it.
		return this.pushed;
	}

	/**
	 * The runs under way, read at `stamp` (from {@link reading}) on opening
	 * the page or once its stream is back; the first is the one.
	 */
	underWay(runs: readonly RunState[], stamp = this.pushed): void {
		if (stamp !== this.pushed) {
			return;
		}
		this.set({
			active: runs.find((run) => run.status === "running") ?? null,
		});
	}

	/** The newest run, read when none runs: one that failed is still the active ship. */
	newest(run: RunState | undefined, stamp = this.pushed): void {
		if (
			stamp === this.pushed &&
			this.state.active === null &&
			run?.status === "failed"
		) {
			this.set({ active: run });
		}
	}

	/** Run `run` moved, as the page's stream says: under way, or over. */
	moved(run: RunState): void {
		this.pushed++;
		const { active } = this.state;
		if (
			run.status === "running" ||
			(run.status === "failed" && active?.id === run.id)
		) {
			this.set({ active: run });
		} else if (active?.id === run.id) {
			this.set({ active: null });
		}
	}

	pick(picks: Picks): void {
		for (const name of this.overridden) {
			if (!picks.has(name) && !this.state.added.has(name)) {
				this.overridden.delete(name);
			}
		}
		this.set({ picks });
	}

	add(added: Picks): void {
		for (const name of this.overridden) {
			if (!added.has(name) && !this.state.picks.has(name)) {
				this.overridden.delete(name);
			}
		}
		this.set({ added });
	}

	/** Next on the pick: Needed first when the picks depend on others, or Review. */
	async next(): Promise<void> {
		const { stage, picks, added, listing, suggestions } = this.state;
		if (stage.at === "pick") {
			const plan = await this.compose(picks);
			if (plan === null) {
				return;
			}
			if (plan.offered.length === 0) {
				this.set({
					stage: { at: "review", plan, offered: [], picks: picksOf(picks) },
				});
				return;
			}
			const served = new Map(
				(listing?.targets ?? []).map((each) => [each.plan.name, each]),
			);
			this.set({
				added: new Map(
					plan.offered.flatMap((offer) => {
						const target = served.get(offer.name);
						return target === undefined
							? []
							: [
									[
										offer.name,
										firstChoice(target, suggestions[offer.name]),
									] as const,
								];
					}),
				),
				stage: { at: "needed", offered: plan.offered },
			});
		} else if (stage.at === "needed") {
			const all = new Map([...added, ...picks]);
			const plan = await this.compose(all);
			if (plan !== null) {
				this.set({
					stage: {
						at: "review",
						plan,
						offered: stage.offered,
						picks: picksOf(all),
					},
				});
			}
		}
	}

	/**
	 * Populates `picks` with a suggested release bundle's targets and suggested
	 * bumps and jumps straight to Review, where the user still approves the ship.
	 */
	async reviewSuggested(bundle: SuggestedRelease): Promise<void> {
		const { listing, suggestions } = this.state;
		if (listing === null || bundle.targets.length === 0) {
			return;
		}
		const served = new Map(
			listing.targets.map((each) => [each.plan.name, each]),
		);
		const mergedSuggestions: Suggestions = { ...suggestions };
		const bundlePicks = new Map<string, ReturnType<typeof firstChoice>>();
		for (const entry of bundle.targets) {
			const target = served.get(entry.name);
			if (target === undefined) {
				continue;
			}
			const suggestion = entry.suggestion ?? suggestions[entry.name];
			if (
				suggestion !== undefined &&
				mergedSuggestions[entry.name] === undefined
			) {
				mergedSuggestions[entry.name] = suggestion;
			}
			bundlePicks.set(entry.name, firstChoice(target, suggestion));
		}
		if (bundlePicks.size === 0) {
			return;
		}
		this.overridden.clear();
		this.set({
			picks: bundlePicks,
			added: new Map(),
			suggestions: mergedSuggestions,
		});
		const plan = await this.compose(bundlePicks);
		if (plan !== null) {
			this.set({
				stage: {
					at: "review",
					plan,
					offered: [],
					picks: picksOf(bundlePicks),
				},
			});
		}
	}

	/** Overrides (or resets) one target's bump on Review and re-plans in place. */
	async overrideBump(name: string, bump: Bump): Promise<void> {
		const { stage, picks, added, suggestions } = this.state;
		if (stage.at !== "review") {
			return;
		}
		const suggestion = suggestions[name];
		if (suggestion !== undefined && bump === suggestion.bump) {
			this.overridden.delete(name);
		} else {
			this.overridden.add(name);
		}
		const nextPicks = picks.has(name) ? new Map(picks).set(name, bump) : picks;
		const nextAdded = added.has(name) ? new Map(added).set(name, bump) : added;
		const all = new Map([...nextAdded, ...nextPicks]);
		this.set({ picks: nextPicks, added: nextAdded });
		const seq = ++this.planSeq;
		const plan = await this.compose(all);
		if (
			plan !== null &&
			seq === this.planSeq &&
			this.state.stage.at === "review"
		) {
			this.set({
				stage: {
					at: "review",
					plan,
					offered: this.state.stage.offered,
					picks: picksOf(all),
				},
			});
		}
	}

	/**
	 * Starts the ship the Review screen shows and is back on an empty pick
	 * for the next, the run in hand to show; a refusal stays under the steps.
	 */
	async ship(): Promise<RunState | null> {
		const { stage, starting, active } = this.state;
		// A failed ship is still shown as active but holds nothing back.
		if (
			stage.at !== "review" ||
			starting ||
			(active !== null && active.status === "running")
		) {
			return null;
		}
		this.set({ starting: true, refused: null });
		try {
			const { on, budget } = this.state.supervise;
			const run = await this.planner.start(
				reviewed(stage.picks, stage.plan),
				on ? { budget } : undefined,
				this.state.autoApprove,
			);
			this.overridden.clear();
			this.set({
				active: run.status === "running" ? run : this.state.active,
				starting: false,
				picks: new Map(),
				added: new Map(),
				stage: { at: "pick" },
			});
			return run;
		} catch (error) {
			this.set({ starting: false, refused: messageOf(error) });
			return null;
		}
	}

	/** Back a screen: from Review to Needed first when it was shown, else to the pick. */
	back(): void {
		const { stage } = this.state;
		this.set({
			refused: null,
			stage:
				stage.at === "review" && stage.offered.length > 0
					? { at: "needed", offered: stage.offered }
					: { at: "pick" },
		});
	}

	private async compose(from: Picks): Promise<Composed | null> {
		this.set({ planning: true, refused: null });
		try {
			const plan = await this.planner.plan(picksOf(from));
			this.set({ planning: false });
			return plan;
		} catch (error) {
			this.set({ planning: false, refused: messageOf(error) });
			return null;
		}
	}

	private set(change: Partial<ShipFlowState>): void {
		this.state = { ...this.state, ...change };
		this.dispatcher.dispatch("changed");
	}
}

/**
 * `picks` as reviewed: a target whose plan resolved a version ships at that
 * exact version, so a bump is not resolved again, perhaps differently, on
 * starting.
 */
function reviewed(picks: readonly Pick[], plan: Composed): Pick[] {
	const versions = new Map(
		plan.targets.flatMap((each) =>
			each.version === undefined ? [] : [[each.name, each.version] as const],
		),
	);
	return picks.map((pick) => {
		const version = versions.get(pick.name);
		return version === undefined ? pick : { name: pick.name, version };
	});
}

export type ShipFlowEvents = { changed: undefined };

/** Composes a plan of picks, as the server's plan route does. */
export interface Planner {
	plan(picks: readonly Pick[]): Promise<Composed>;
	/** Starts a ship of `picks`, supervised when given, as the server's start route does. */
	start(
		picks: readonly Pick[],
		supervise?: Supervise,
		autoApprove?: boolean,
	): Promise<RunState>;
}
