import type { Logger } from "core/log";
import { RunError } from "./run-error";
import type { RunState } from "./run-state";
import type { ShipEngine } from "./ship-engine";

/**
 * Runs the staging checks a ship carries. A task that cannot prove its
 * change before it is deployed leaves a staging check on the board
 * (`splates task add --staging-check <target>`); a step of the ship that
 * comes after that target calls `start` and then `status` until every check
 * has passed, through `splates ships checks <target>`.
 *
 * A check passes when its agent removes it as done, and fails when its agent
 * defers it back to the board, where it waits for the next ship.
 */
export class ShipChecks {
	constructor(
		private readonly engine: Pick<ShipEngine, "get" | "list">,
		private readonly desk: CheckDesk,
		private readonly now: () => number,
		private readonly log: Logger,
	) {}

	/**
	 * Starts an agent on each staging check of `target` the run carries and
	 * nobody is working, and answers every such check to follow. `run` names
	 * the run; without it, the one run under way that ships `target`.
	 */
	async start(target: string, run?: string): Promise<StartedChecks> {
		const state = await this.#run(target, run);
		const step = stepAfter(state, target);
		const since = this.now();
		const checks: StartedCheck[] = [];
		for (const check of await this.desk.open(target)) {
			if (!(await this.#carried(state, check))) {
				continue;
			}
			checks.push({ id: check.id, subject: check.subject });
			if (check.takenBy !== null) {
				continue;
			}
			await this.desk.take(check.id, { run: state.id, step });
			await this.desk
				.start(check.id, state.id, promptOf(state.id, target))
				.catch((error: unknown) =>
					this.log.error(
						`The staging check #${check.id} of ${target} did not start: ${String(error)}`,
					),
				);
		}
		return { run: state.id, step, since, checks };
	}

	/**
	 * Where each of `tasks`, checks `start` answered at `since`, stands: one
	 * set aside since then failed, and one gone from the board ended as its
	 * agent removed it.
	 */
	async status(
		tasks: readonly number[],
		since: number,
	): Promise<{ id: number; standing: CheckStanding }[]> {
		return Promise.all(
			tasks.map(async (id) => {
				const open = await this.desk.find(id);
				if (open === null) {
					return { id, standing: (await this.desk.ended(id)) ?? "passed" };
				}
				const deferred =
					open.takenBy === null &&
					open.deferredAt !== null &&
					open.deferredAt >= since;
				return { id, standing: deferred ? "failed" : "running" } as const;
			}),
		);
	}

	async #run(target: string, id?: string): Promise<RunState> {
		if (id !== undefined) {
			const state = await this.engine.get(id);
			if (state === null) {
				throw new RunError(`No ship run is "${id}"`, 404);
			}
			return state;
		}
		const under = (await this.engine.list()).filter(
			(each) =>
				each.status === "running" &&
				each.targets.some((shipped) => shipped.name === target),
		);
		const [only, ...others] = under;
		if (only === undefined) {
			throw new RunError(
				`No ship under way ships ${target}: its staging checks run only from a step of the ship that released it`,
				404,
			);
		}
		if (others.length > 0) {
			throw new RunError(
				`${under.length} ships under way ship ${target}: name one with --run`,
			);
		}
		return only;
	}

	/** Whether `run` carries what `check` checks; a run in the main tree carries all that merged. */
	async #carried(run: RunState, check: OpenCheck): Promise<boolean> {
		if (check.change === null) {
			return false;
		}
		return (
			run.commit === undefined ||
			(await this.desk.carries(run.commit, check.change))
		);
	}
}

/** A staging check still on the board, as the desk reads it. */
export interface OpenCheck {
	/** Its board task. */
	id: number;
	subject: string;
	/** The started task working it now, or null while nobody is. */
	takenBy: string | null;
	/**
	 * The commit that holds the change it checks: the one recorded on it, or
	 * the one the task it was added in merged as. Null while that task has
	 * yet to merge, so no release carries it.
	 */
	change: string | null;
	/** When it was last set aside with `splates defer`, or null for never. */
	deferredAt: number | null;
}

/** Where a ship's staging checks are: the board, and the agents that take them. */
interface CheckDesk {
	/** Every staging check on the board for ship target `target`. */
	open(target: string): Promise<OpenCheck[]>;
	/** Whether `commit` holds `change`. */
	carries(commit: string, change: string): Promise<boolean>;
	/** Marks board task `task` as started by `ship`, so the run shows it. */
	take(task: number, ship: { run: string; step: string }): Promise<void>;
	/** Starts an agent's conversation on board task `task` for run `run`, telling it `prompt`. */
	start(task: number, run: string, prompt: string): Promise<void>;
	/**
	 * How board task `task` ended once it left the board: `passed` when its
	 * agent removed it as done, `failed` when it was removed as blocked.
	 * Null while it is still on the board.
	 */
	ended(task: number): Promise<"passed" | "failed" | null>;
	/** The board task `task` while it is on the board, or null once gone. */
	find(task: number): Promise<OpenCheck | null>;
}

/** A check a ship started or found under way, to follow by its board task. */
interface StartedCheck {
	id: number;
	subject: string;
}

/** What `ShipChecks.start` answers: the run, and the checks to follow. */
export interface StartedChecks {
	run: string;
	step: string;
	/** When they were started, which `status` takes to tell a later deferral. */
	since: number;
	checks: StartedCheck[];
}

/** Where a started check stands. */
export type CheckStanding = "running" | "passed" | "failed";

/**
 * The step of `run` the checks of `target` belong to: the one at work in a
 * target that ships after `target`, which is the step that asked; `checks`
 * when none is, as when asked by hand.
 */
function stepAfter(run: RunState, target: string): string {
	for (const each of run.targets) {
		if (each.name !== target && !each.dependencies.includes(target)) {
			continue;
		}
		const at = each.steps.find(
			(step) => step.status === "running" || step.status === "waiting",
		);
		if (at !== undefined) {
			return at.id;
		}
	}
	return "checks";
}

/** What a check's agent is told beyond its task: whose it is and how it ends. */
function promptOf(run: string, target: string): string {
	return [
		`This task is a staging check of ship run ${run}: ${target} now runs the change it names, and the ship waits on it before going further.`,
		"Read `references/staging-checks.md` of the splates skill and follow Running a check. Check exactly what the task says against the deployed target, change no code, and start no ship.",
		`Passed: \`splates ships note ${run} "<what you saw>"\`, then \`splates remove <task> --reason done\`.`,
		`Failed: \`splates ships note ${run} "<what you saw>"\`, then \`splates defer <task> --board --why "<what failed>"\`, which stops the ship.`,
	].join("\n\n");
}
