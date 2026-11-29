import type { Ps } from "core/system";
import type { Actuated, PriorityActuator, RestoreToken } from "./actuator";
import type { ProcessProbe, ProcessRow } from "./probe";

/**
 * Background CPU time a restored process may still gain over the settle
 * while the change takes hold, in ns, before it counts as not restored.
 */
const STILL_BACKGROUND_NS = 5_000_000;

/**
 * The macOS lever: `taskpolicy -b` moves a process to background QoS,
 * which confines it to the efficiency cores, and `taskpolicy -B` puts it
 * back at once. Both work on the user's own processes without root. A
 * child started after `-b` inherits it and one already running does not,
 * so the caller acts on each process of a tree. Whether a process is back
 * is read from its background-QoS CPU time, which stops growing once it is.
 */
export class DarwinActuator implements PriorityActuator {
	readonly platform = "darwin";

	constructor(
		private readonly ps: Pick<Ps, "spawnCapture">,
		private readonly probe: Pick<ProcessProbe, "usage">,
		/** How long `restored` watches a busy process's background time. */
		private readonly settle: () => Promise<void> = () => Bun.sleep(500),
	) {}

	async prepare(): Promise<RestoreToken> {
		return {};
	}

	lower(row: ProcessRow): Promise<Actuated> {
		return this.#taskpolicy("-b", row);
	}

	restore(row: ProcessRow): Promise<Actuated> {
		return this.#taskpolicy("-B", row);
	}

	async restored(row: ProcessRow): Promise<boolean> {
		const before = this.probe.usage(row);
		if (before?.background == null) {
			// Gone, or its usage unreadable: nothing left running lowered.
			return true;
		}
		await this.settle();
		const after = this.probe.usage(row);
		return (
			after?.background == null ||
			after.background - before.background <= STILL_BACKGROUND_NS
		);
	}

	async #taskpolicy(flag: "-b" | "-B", row: ProcessRow): Promise<Actuated> {
		try {
			const { exitCode, stderr } = await this.ps.spawnCapture([
				"taskpolicy",
				flag,
				"-p",
				String(row.pid),
			]);
			return exitCode === 0
				? { ok: true }
				: {
						ok: false,
						reason: `taskpolicy ${flag} -p ${row.pid} exited ${exitCode}: ${stderr.trim()}`,
					};
		} catch (error) {
			return {
				ok: false,
				reason: `taskpolicy ${flag} -p ${row.pid}: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	}
}
