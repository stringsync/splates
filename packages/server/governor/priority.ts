import type { Logger } from "core/log";
import type { Document } from "../storage";
import type { PriorityActuator, RestoreToken } from "./actuator";
import type { JournalEntry, PriorityJournal } from "./journal";
import { identityKey, type ProcessProbe, type ProcessRow } from "./probe";
import type { Workload, WorkloadClass } from "./workload";

/**
 * The one place a process's CPU priority is changed, on any platform.
 * Before each change it reads the process again and acts only when its
 * pid and start time still match, so a pid the system has reused is never
 * touched; it acts only on the server's user's processes, as the probe
 * sees no others; and it never lowers a Protected or Exclusive workload.
 * Each process is journaled in machine storage before it is lowered, so
 * {@link restore} puts back everything an earlier server lowered too,
 * however that server ended. It decides nothing: the governor engine says
 * what to lower, and nothing does yet.
 */
export class PriorityControl {
	readonly #probe: Pick<ProcessProbe, "list" | "row">;
	readonly #actuator: PriorityActuator;
	readonly #journal: Document<PriorityJournal>;
	readonly #log: Logger;
	readonly #now: () => number;
	/** Changes run one at a time, so a restore never races a lower. */
	#queue: Promise<unknown> = Promise.resolve();

	constructor(deps: PriorityControlDeps) {
		this.#probe = deps.probe;
		this.#actuator = deps.actuator;
		this.#journal = deps.journal;
		this.#log = deps.log;
		this.#now = deps.now ?? Date.now;
	}

	get platform(): string {
		return this.#actuator.platform;
	}

	/**
	 * Lowers each of `rows`, the processes of `workload`'s tree as the
	 * ledger last saw them; a Protected or Exclusive workload, or one other
	 * apps run, is refused whole.
	 */
	lower(workload: Workload, rows: readonly ProcessRow[]): Promise<Lowered> {
		return this.#serial(() => this.#lower(workload, rows));
	}

	/**
	 * Puts back every journaled process `which` picks (all of them by
	 * default), with each process started under one since it was lowered,
	 * which inherited it. Idempotent: what is back, gone, or reused leaves
	 * the journal, and running it again finds nothing to do. Run it on boot
	 * before anything else lowers, and whenever the governor stops acting.
	 */
	restore(
		which: (entry: JournalEntry) => boolean = () => true,
	): Promise<Restored> {
		return this.#serial(() => this.#restore(which));
	}

	/** {@link restore} for every journaled process. */
	restoreAll(): Promise<Restored> {
		return this.restore();
	}

	/** What the journal holds now. */
	async journaled(): Promise<JournalEntry[]> {
		return (await this.#journal.read())?.lowered ?? [];
	}

	async #lower(
		workload: Workload,
		rows: readonly ProcessRow[],
	): Promise<Lowered> {
		const skipped: Lowered["skipped"] = [];
		if (workload.class === null || !LOWERABLE.has(workload.class)) {
			const reason = `${workload.class ?? "ungoverned"} workloads are never lowered`;
			return {
				lowered: 0,
				skipped: rows.map(({ pid }) => ({ pid, reason })),
			};
		}
		const journaled = new Set((await this.journaled()).map(identityKey));
		const ready: { row: ProcessRow; token: RestoreToken }[] = [];
		for (const row of rows) {
			const now = await this.#current(row);
			if (now === null) {
				skipped.push({ pid: row.pid, reason: "gone or its pid reused" });
				continue;
			}
			if (journaled.has(identityKey(now))) {
				skipped.push({ pid: row.pid, reason: "already lowered" });
				continue;
			}
			const token = await this.#actuator.prepare(now);
			if ("refused" in token) {
				skipped.push({ pid: row.pid, reason: String(token.refused) });
				continue;
			}
			ready.push({ row: now, token });
		}
		if (ready.length === 0) {
			return { lowered: 0, skipped };
		}
		const at = this.#now();
		// Journaled first: a server that dies between the two still restores it.
		await this.#journal.update((current) => ({
			lowered: [
				...(current?.lowered ?? []),
				...ready.map(({ row, token }) => ({
					pid: row.pid,
					start: row.start,
					workload: workload.id,
					platform: this.#actuator.platform,
					token,
					at,
				})),
			],
		}));
		const unchanged = new Set<string>();
		let lowered = 0;
		for (const { row } of ready) {
			// Read once more just before acting, the narrowest window there is.
			const now = await this.#current(row);
			const done =
				now === null
					? { ok: false as const, reason: "gone or its pid reused" }
					: await this.#actuator.lower(now);
			if (done.ok) {
				lowered++;
			} else {
				unchanged.add(identityKey(row));
				skipped.push({ pid: row.pid, reason: done.reason });
			}
		}
		if (unchanged.size > 0) {
			await this.#drop(unchanged);
		}
		for (const each of skipped) {
			this.#log.info(
				`governor: left ${each.pid} of ${workload.id} at its priority: ${each.reason}`,
			);
		}
		return { lowered, skipped };
	}

	async #restore(which: (entry: JournalEntry) => boolean): Promise<Restored> {
		const entries = (await this.journaled()).filter(which);
		const result: Restored = { restored: 0, gone: 0, failed: [] };
		if (entries.length === 0) {
			return result;
		}
		const table = (await this.#probe.list().catch(() => null)) ?? [];
		const done = new Set<string>();
		const handled = new Set<string>();
		for (const entry of entries) {
			const key = identityKey(entry);
			const now = await this.#current(entry);
			if (now === null) {
				result.gone++;
				done.add(key);
				continue;
			}
			let back = true;
			for (const row of [now, ...inheritors(table, entry)]) {
				const each = identityKey(row);
				if (handled.has(each)) {
					continue;
				}
				handled.add(each);
				const reason = await this.#putBack(row, entry.token);
				if (reason === null) {
					if (row === now) {
						result.restored++;
					}
				} else if (row === now) {
					back = false;
					result.failed.push({ pid: row.pid, reason });
				} else {
					this.#log.error(
						`governor: could not restore ${row.pid}, started under ${entry.pid}: ${reason}`,
					);
				}
			}
			if (back) {
				done.add(key);
			}
		}
		if (done.size > 0) {
			await this.#drop(done);
		}
		for (const each of result.failed) {
			this.#log.error(
				`governor: could not restore ${each.pid}: ${each.reason}`,
			);
		}
		return result;
	}

	/** Puts `row` back and checks it is: null when it is, else why not. */
	async #putBack(row: ProcessRow, token: RestoreToken): Promise<string | null> {
		const now = await this.#current(row);
		if (now === null) {
			return null;
		}
		const done = await this.#actuator.restore(now, token);
		if (!done.ok) {
			return done.reason;
		}
		return (await this.#actuator.restored(now, token))
			? null
			: "still running at the lowered priority after its restore";
	}

	/** `row` read again, or null once its pid is gone or belongs to another process. */
	async #current(row: ProcessRow | JournalEntry): Promise<ProcessRow | null> {
		const now = await this.#probe.row(row.pid).catch(() => null);
		return now !== null && now.start === row.start ? now : null;
	}

	async #drop(keys: ReadonlySet<string>): Promise<void> {
		await this.#journal.update((current) => ({
			lowered: (current?.lowered ?? []).filter(
				(each) => !keys.has(identityKey(each)),
			),
		}));
	}

	#serial<T>(run: () => Promise<T>): Promise<T> {
		const next = this.#queue.then(run, run);
		this.#queue = next.catch(() => {});
		return next;
	}
}

/**
 * The processes under `entry` in `table` started since it was lowered,
 * which inherited its priority: a child started after a lower runs lowered
 * too, and one already running before it was journaled on its own. Starts
 * are compared to the second, the most `ps` gives.
 */
function inheritors(
	table: readonly ProcessRow[],
	entry: JournalEntry,
): ProcessRow[] {
	const since = Math.floor(entry.at / 1000) * 1_000_000;
	const children = new Map<number, ProcessRow[]>();
	for (const each of table) {
		children.set(each.ppid, [...(children.get(each.ppid) ?? []), each]);
	}
	const found: ProcessRow[] = [];
	const seen = new Set<number>([entry.pid]);
	const queue = [entry.pid];
	for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
		for (const child of children.get(at) ?? []) {
			if (!seen.has(child.pid)) {
				seen.add(child.pid);
				queue.push(child.pid);
				if (child.start >= since) {
					found.push(child);
				}
			}
		}
	}
	return found;
}

/** The classes a priority may be lowered for; Protected and Exclusive never are. */
const LOWERABLE: ReadonlySet<WorkloadClass> = new Set(["normal", "background"]);

/** What a {@link PriorityControl.lower} came to. */
export interface Lowered {
	lowered: number;
	/** Each process left alone, and why. */
	skipped: { pid: number; reason: string }[];
}

/** What a {@link PriorityControl.restore} came to. */
export interface Restored {
	/** Processes put back and checked to be back. */
	restored: number;
	/** Journaled processes since ended, or whose pid another process now holds: dropped, never touched. */
	gone: number;
	/** Processes not put back, kept in the journal to try again. */
	failed: { pid: number; reason: string }[];
}

export interface PriorityControlDeps {
	probe: Pick<ProcessProbe, "list" | "row">;
	actuator: PriorityActuator;
	journal: Document<PriorityJournal>;
	log: Logger;
	now?: () => number;
}
