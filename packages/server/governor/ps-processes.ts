import type { Fs, Ps } from "core/system";
import {
	identityKey,
	type ProcessProbe,
	type ProcessRow,
	type ProcessSample,
	type ProcessUsage,
} from "./probe";

/**
 * The server's user's processes through `ps`, where libproc is not there:
 * start times to the second, resident size for footprint, and no QoS,
 * runnable or performance-core times. A process's environment is read from
 * `/proc` where there is one.
 */
export class PsProcessProbe implements ProcessProbe {
	readonly #uid = process.getuid?.() ?? null;
	/** What each process the last listing found had used, as `ps` gives both at once. */
	#used = new Map<string, ProcessUsage>();

	constructor(
		private readonly ps: Ps,
		private readonly fs: Fs | null = null,
	) {}

	async list(): Promise<ProcessRow[] | null> {
		if (this.ps.platform === "win32") {
			return null;
		}
		// `lstart` last, as it holds spaces.
		const { exitCode, stdout } = await this.ps.spawnCapture([
			"ps",
			"-axo",
			"pid=,ppid=,pgid=,uid=,time=,rss=,lstart=",
		]);
		if (exitCode !== 0) {
			return null;
		}
		const samples = parsePs(stdout, this.#uid);
		this.#used = new Map(samples.map((each) => [identityKey(each), each]));
		return samples;
	}

	async row(pid: number): Promise<ProcessRow | null> {
		if (this.ps.platform === "win32" || pid <= 0) {
			return null;
		}
		const { exitCode, stdout } = await this.ps.spawnCapture([
			"ps",
			"-o",
			"pid=,ppid=,pgid=,uid=,time=,rss=,lstart=",
			"-p",
			String(pid),
		]);
		if (exitCode !== 0) {
			return null;
		}
		const [found] = parsePs(stdout, this.#uid);
		return found === undefined || found.pid !== pid
			? null
			: { pid, ppid: found.ppid, pgid: found.pgid, start: found.start };
	}

	usage(row: ProcessRow): ProcessUsage | null {
		return this.#used.get(identityKey(row)) ?? null;
	}

	async env(pid: number, name: string): Promise<string | null> {
		if (this.fs === null || this.ps.platform !== "linux") {
			return null;
		}
		try {
			const environ = await this.fs.read(`/proc/${pid}/environ`);
			const prefix = `${name}=`;
			return (
				environ
					.split("\0")
					.find((each) => each.startsWith(prefix))
					?.slice(prefix.length) ?? null
			);
		} catch {
			return null;
		}
	}
}

/**
 * The rows of `ps -axo pid=,ppid=,pgid=,uid=,time=,rss=,lstart=` owned by
 * `uid` (every row for null), each start in µs to the second `ps` gives.
 */
export function parsePs(stdout: string, uid: number | null): ProcessSample[] {
	const samples: ProcessSample[] = [];
	for (const line of stdout.split("\n")) {
		const [pid, ppid, pgid, owner, time, rss, ...lstart] = line
			.trim()
			.split(/\s+/);
		if (rss === undefined || (uid !== null && Number(owner) !== uid)) {
			continue;
		}
		const start = Date.parse(lstart.join(" "));
		const sample: ProcessSample = {
			pid: Number(pid),
			ppid: Number(ppid),
			pgid: Number(pgid),
			start: start * 1000,
			cpu: secondsOf(time ?? "") * 1e9,
			memory: Number(rss) * 1024,
			background: null,
			runnable: null,
			performance: null,
		};
		if (
			Number.isFinite(
				sample.pid + sample.ppid + sample.pgid + sample.start + sample.cpu,
			)
		) {
			samples.push(sample);
		}
	}
	return samples;
}

/**
 * Seconds in a CPU time as `ps` writes it: `[dd-][hh:]mm:ss[.ss]`, macOS
 * running minutes past 59 (`123:04.56`) where Linux writes hours.
 */
function secondsOf(time: string): number {
	const [days, clock] = time.includes("-") ? time.split("-") : ["0", time];
	return (
		Number(days) * 86_400 +
		(clock ?? "")
			.split(":")
			.reduce((seconds, part) => seconds * 60 + Number(part), 0)
	);
}
