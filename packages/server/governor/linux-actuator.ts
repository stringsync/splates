import type { Fs, Ps } from "core/system";
import type { Actuated, PriorityActuator, RestoreToken } from "./actuator";
import type { ProcessRow } from "./probe";

/** The nice value a lowered process runs at: the lowest priority there is. */
export const LOWERED_NICE = 19;

/** `CAP_SYS_NICE`'s bit in `/proc/<pid>/status`'s capability masks. */
const CAP_SYS_NICE = 23n;

/**
 * The Linux lever: `renice` to 19, and back to the nice value the process
 * had. Linux keeps nice per thread, so every thread of the process is
 * reniced. An ordinary user may raise a nice value but not lower it again
 * unless the process's `RLIMIT_NICE` allows it or the server holds
 * `CAP_SYS_NICE`, so a process that could not be put back is refused
 * before it is touched. Cgroups' `cpu.weight` could come later behind the
 * same interface.
 */
export class LinuxActuator implements PriorityActuator {
	readonly platform = "linux";
	#privileged: Promise<boolean> | null = null;

	constructor(
		private readonly ps: Pick<Ps, "spawnCapture" | "pid">,
		private readonly fs: Pick<Fs, "read" | "readdir">,
	) {}

	async prepare(row: ProcessRow): Promise<RestoreToken | { refused: string }> {
		const nices = await this.#nices(row.pid);
		const nice = nices[0];
		if (nice === undefined) {
			return { refused: `cannot read /proc/${row.pid}` };
		}
		if (nices.some((each) => each !== nice)) {
			return {
				refused: `${row.pid}'s threads run at several nice values, which one restore cannot put back`,
			};
		}
		if (nice >= LOWERED_NICE) {
			return { refused: `${row.pid} already runs at nice ${nice}` };
		}
		if (!(await this.#privilegedNow())) {
			const limit = niceLimit(
				await this.fs.read(`/proc/${row.pid}/limits`).catch(() => ""),
			);
			if (limit === null || 20 - limit > nice) {
				return {
					refused: `${row.pid} could not be put back to nice ${nice} without CAP_SYS_NICE or a "Max nice priority" of ${20 - nice}`,
				};
			}
		}
		return { nice };
	}

	lower(row: ProcessRow): Promise<Actuated> {
		return this.#renice(row, LOWERED_NICE);
	}

	restore(row: ProcessRow, token: RestoreToken): Promise<Actuated> {
		const { nice } = token;
		return typeof nice === "number"
			? this.#renice(row, nice)
			: Promise.resolve({
					ok: false,
					reason: `no nice value journaled for ${row.pid}`,
				});
	}

	async restored(row: ProcessRow, token: RestoreToken): Promise<boolean> {
		return (await this.#nices(row.pid)).every((each) => each === token.nice);
	}

	async #renice(row: ProcessRow, nice: number): Promise<Actuated> {
		const threads = await this.#threads(row.pid);
		if (threads.length === 0) {
			return { ok: false, reason: `${row.pid} has no threads to renice` };
		}
		try {
			// The priority before `-p`, which BSD and util-linux both read as
			// the value to set, never an increment.
			const { exitCode, stderr } = await this.ps.spawnCapture([
				"renice",
				String(nice),
				"-p",
				...threads.map(String),
			]);
			return exitCode === 0
				? { ok: true }
				: {
						ok: false,
						reason: `renice ${nice} -p ${row.pid} exited ${exitCode}: ${stderr.trim()}`,
					};
		} catch (error) {
			return {
				ok: false,
				reason: `renice ${nice} -p ${row.pid}: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	}

	async #threads(pid: number): Promise<number[]> {
		const names = await this.fs
			.readdir(`/proc/${pid}/task`)
			.catch(() => [] as string[]);
		return names.map(Number).filter((each) => Number.isInteger(each));
	}

	/** Each thread's nice value; none once the process is gone. */
	async #nices(pid: number): Promise<number[]> {
		const nices: number[] = [];
		for (const tid of await this.#threads(pid)) {
			const nice = niceOf(
				await this.fs.read(`/proc/${pid}/task/${tid}/stat`).catch(() => ""),
			);
			if (nice !== null) {
				nices.push(nice);
			}
		}
		return nices;
	}

	#privilegedNow(): Promise<boolean> {
		this.#privileged ??= this.fs
			.read(`/proc/${this.ps.pid}/status`)
			.then(holdsSysNice)
			.catch(() => false);
		return this.#privileged;
	}
}

/**
 * The nice value in a `/proc/<pid>/stat` line: its 19th field, counted
 * past the command, which sits in parentheses and may hold spaces and
 * parentheses of its own. Null for a line that is not one.
 */
export function niceOf(stat: string): number | null {
	const close = stat.lastIndexOf(")");
	if (close === -1) {
		return null;
	}
	// Fields from the 3rd on, so the 19th is at 16.
	const nice = Number(
		stat
			.slice(close + 1)
			.trim()
			.split(/\s+/)[16],
	);
	return Number.isInteger(nice) ? nice : null;
}

/**
 * The soft `Max nice priority` in `/proc/<pid>/limits`, as `RLIMIT_NICE`
 * counts it: 20 less the lowest nice value an ordinary user may set, so 0
 * allows none below 20. Null when it is missing; unlimited reads as 40.
 */
export function niceLimit(limits: string): number | null {
	const line = limits
		.split("\n")
		.find((each) => each.startsWith("Max nice priority"));
	const soft = line?.slice("Max nice priority".length).trim().split(/\s+/)[0];
	if (soft === undefined) {
		return null;
	}
	if (soft === "unlimited") {
		return 40;
	}
	const value = Number(soft);
	return Number.isInteger(value) ? value : null;
}

/** Whether a `/proc/<pid>/status` shows root or `CAP_SYS_NICE` in effect. */
export function holdsSysNice(status: string): boolean {
	const field = (name: string) =>
		status
			.split("\n")
			.find((each) => each.startsWith(`${name}:`))
			?.slice(name.length + 1)
			.trim();
	if (field("Uid")?.split(/\s+/)[1] === "0") {
		return true;
	}
	const caps = field("CapEff");
	return (
		caps !== undefined && ((BigInt(`0x${caps}`) >> CAP_SYS_NICE) & 1n) === 1n
	);
}
