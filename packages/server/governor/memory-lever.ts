import type { Resource } from "core/disposable";
import { Duration, type Timer } from "core/time";
import type { GovernorActuators } from "./engine";
import type { AttributedProcess } from "./ledger";
import { identityKey, type ProcessProbe } from "./probe";
import type { Workload } from "./workload";

/** How long a leftover gets after TERM to exit before it is killed. */
export const RECLAIM_GRACE = Duration.secs(5);

/**
 * The governor's `memoryControl` lever: under Critical memory it ends
 * ownerless leftovers (a browser, rig or language server whose task has
 * ended), the only way memory is freed. It acts only on a workload the
 * ledger calls a leftover and never on a Protected one, and signals only a
 * process whose pid still belongs to the process the telemetry saw (pid and
 * start time), so a reused pid is never hit. Each gets TERM, then KILL if it
 * is still there after `grace`; `halt` cancels the KILLs still to come, as
 * the flag going off does.
 */
export class MemoryLever
	implements NonNullable<GovernorActuators["memoryControl"]>
{
	readonly #deps: MemoryLeverDeps;
	readonly #pending = new Set<Resource>();

	constructor(deps: MemoryLeverDeps) {
		this.#deps = deps;
	}

	/** Whether any process of `leftovers` was sent TERM. */
	async reclaim(leftovers: Workload[]): Promise<boolean> {
		const ids = new Set(
			leftovers
				.filter(
					(each) => each.kind === "leftover" && each.class !== "protected",
				)
				.map((each) => each.id),
		);
		if (ids.size === 0) {
			return false;
		}
		const seen = (this.#deps.telemetry.processes() ?? []).filter((each) =>
			ids.has(each.workload),
		);
		return this.#signalTree(seen);
	}

	/**
	 * Stops one non-protected workload at the user's explicit request under
	 * Critical memory, using the same identity-verified TERM then KILL sequence.
	 */
	async stop(workload: Workload): Promise<boolean> {
		if (workload.class === "protected" || workload.kind === "server") {
			return false;
		}
		const seen = (this.#deps.telemetry.processes() ?? []).filter(
			(each) => each.workload === workload.id,
		);
		return this.#signalTree(seen);
	}

	async #signalTree(seen: readonly AttributedProcess[]): Promise<boolean> {
		const live = await this.#verified(seen);
		if (live.length === 0) {
			return false;
		}
		await this.#deps.kill(
			live.map((each) => each.pid),
			"TERM",
		);
		const pending = this.#deps.timer.setTimeout(() => {
			this.#pending.delete(pending);
			void this.#finish(live);
		}, this.#deps.grace ?? RECLAIM_GRACE);
		this.#pending.add(pending);
		return true;
	}

	/** Cancels every KILL still to come. */
	halt(): void {
		for (const pending of this.#pending) {
			pending.dispose();
		}
		this.#pending.clear();
	}

	/** KILLs what is still the same process after the grace. */
	async #finish(sent: readonly AttributedProcess[]): Promise<void> {
		const left = await this.#verified(sent);
		if (left.length > 0) {
			await this.#deps.kill(
				left.map((each) => each.pid),
				"KILL",
			);
		}
	}

	/** Those of `processes` whose pid still names the same process. */
	async #verified(
		processes: readonly AttributedProcess[],
	): Promise<AttributedProcess[]> {
		const own = this.#deps.self;
		const live: AttributedProcess[] = [];
		for (const each of processes) {
			if (each.pid <= 1 || each.pid === own) {
				continue;
			}
			const row = await this.#deps.probe.row(each.pid).catch(() => null);
			if (row !== null && identityKey(row) === identityKey(each)) {
				live.push(each);
			}
		}
		return live;
	}
}

export interface MemoryLeverDeps {
	telemetry: { processes(): readonly AttributedProcess[] | null };
	probe: Pick<ProcessProbe, "row">;
	/** Sends `signal` to `pids`, never throwing. */
	kill(pids: number[], signal: "TERM" | "KILL"): Promise<void>;
	timer: Timer;
	/** The server's own pid, never signalled. */
	self: number;
	grace?: Duration;
}
