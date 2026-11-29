import type { ProcessRow } from "./probe";

/**
 * What an actuator keeps to undo its change to one process, written to the
 * priority journal before the change: macOS needs nothing, Linux the nice
 * value the process had. Plain JSON, so a server started later can restore
 * what an earlier one lowered.
 */
export type RestoreToken = Record<string, number | string | boolean | null>;

/** What a lower or restore came to. */
export type Actuated =
	| { ok: true }
	/** Nothing changed, for `reason`: a permission refused, a command missing, a platform with no lever. */
	| { ok: false; reason: string };

/**
 * The platform's lever on CPU priority: lowering a process so other work
 * gets the fast cores first, and putting it back. It is told which process
 * to act on and never decides; {@link PriorityControl} checks identity,
 * class and ownership before calling it, and journals what it lowers.
 * Every platform has one: `taskpolicy` on macOS, `renice` on Linux, and
 * {@link NoopActuator} elsewhere.
 */
export interface PriorityActuator {
	/** The platform it acts on, for the log and the journal. */
	readonly platform: string;
	/**
	 * What undoing a lower of `row` will need, read before it is lowered, or
	 * why it cannot be lowered safely: one that could not be put back is
	 * never lowered.
	 */
	prepare(row: ProcessRow): Promise<RestoreToken | { refused: string }>;
	lower(row: ProcessRow): Promise<Actuated>;
	/** Puts `row` back as `token` says it was; harmless on one never lowered. */
	restore(row: ProcessRow, token: RestoreToken): Promise<Actuated>;
	/**
	 * Whether `row` runs at its restored priority now; true where the
	 * platform cannot tell, so an unknown is never a failure.
	 */
	restored(row: ProcessRow, token: RestoreToken): Promise<boolean>;
}

/** The actuator for a platform with no lever: it changes nothing and says why. */
export class NoopActuator implements PriorityActuator {
	constructor(readonly platform: string) {}

	async prepare(): Promise<{ refused: string }> {
		return { refused: `no priority lever on ${this.platform}` };
	}

	async lower(): Promise<Actuated> {
		return { ok: false, reason: `no priority lever on ${this.platform}` };
	}

	async restore(): Promise<Actuated> {
		return { ok: true };
	}

	async restored(): Promise<boolean> {
		return true;
	}
}
