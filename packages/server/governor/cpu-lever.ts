import type { GovernorActuators } from "./engine";
import type { JournalEntry } from "./journal";
import type { AttributedProcess } from "./ledger";
import type { Lowered, Restored } from "./priority";
import { identityKey, type ProcessProbe, type ProcessRow } from "./probe";
import type { Workload } from "./workload";

/**
 * The governor's `cpuPriority` lever: it lowers a workload's whole tree, as
 * the latest telemetry attributes its processes (descendants and helpers
 * included), through {@link PriorityControl}, which checks identity and
 * class and journals each process first; and restores only what that
 * workload has journaled.
 */
export class CpuLever implements NonNullable<GovernorActuators["cpuPriority"]> {
	readonly #deps: CpuLeverDeps;

	constructor(deps: CpuLeverDeps) {
		this.#deps = deps;
	}

	/** Whether any process of `workload`'s tree went to the lowered priority. */
	async lower(workload: Workload): Promise<boolean> {
		const mine = new Set(
			(this.#deps.telemetry.processes() ?? [])
				.filter((each) => each.workload === workload.id)
				.map(identityKey),
		);
		if (mine.size === 0) {
			return false;
		}
		const rows = ((await this.#deps.probe.list()) ?? []).filter((row) =>
			mine.has(identityKey(row)),
		);
		if (rows.length === 0) {
			return false;
		}
		return (await this.#deps.control.lower(workload, rows)).lowered > 0;
	}

	/** Whether every journaled process of `workload` is back or gone. */
	async restore(workload: Workload): Promise<boolean> {
		const done = await this.#deps.control.restore(
			(entry) => entry.workload === workload.id,
		);
		return done.failed.length === 0;
	}
}

export interface CpuLeverDeps {
	telemetry: { processes(): readonly AttributedProcess[] | null };
	probe: Pick<ProcessProbe, "list">;
	control: {
		lower(workload: Workload, rows: readonly ProcessRow[]): Promise<Lowered>;
		restore(which: (entry: JournalEntry) => boolean): Promise<Restored>;
	};
}
