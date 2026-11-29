/**
 * What the host telemetry reads the machine through, the same on every
 * platform: `darwinProbes` reads macOS natively, `fallbackProbes` reads
 * through `os` and `ps` elsewhere, and a remote worker would bring its own.
 */

/** A process's identity as one string, for maps. */
export function identityKey({ pid, start }: Identity): string {
	return `${pid}@${start}`;
}

/** One core's CPU time since boot, in ms, as `os.cpus()` gives it. */
export type CoreTimes = Record<
	"user" | "nice" | "sys" | "idle" | "irq",
	number
>;

/** The kernel's memory pressure level; null where it cannot be read. */
export type Pressure = "normal" | "warn" | "critical";

/** The machine's memory at one moment, in bytes and cumulative page counts. */
export interface MemoryReading {
	total: number;
	/**
	 * What could be had without paging: free, inactive, speculative and
	 * purgeable, as the governor's memory state reads it.
	 */
	available: number;
	/**
	 * What apps and the system hold (app memory, wired and compressed), the
	 * figure the page's memory bar and the busy checks have always used.
	 */
	held: number;
	/** Physical memory the compressor occupies; null where unknown. */
	compressed: number | null;
	/** Purgeable memory, reclaimable on demand; null where unknown. */
	purgeable: number | null;
	/** Swap in use and its size; null where unknown. */
	swap: { used: number; total: number } | null;
	/**
	 * Cumulative counters since boot, which only their rates mean anything
	 * by; null where unknown.
	 */
	counters: {
		swapins: number;
		swapouts: number;
		compressions: number;
		decompressions: number;
		pageouts: number;
	} | null;
	pressure: Pressure | null;
}

/** The host as a whole. */
export interface HostProbe {
	cpus(): CoreTimes[];
	memory(): MemoryReading;
	/** Logical performance cores on this host; absent or null treats every core as one. */
	performanceCores?(): number | null;
}

/**
 * Who a process is: its pid and when it started, in µs since the epoch. A
 * pid alone is reused; the pair is not.
 */
export interface Identity {
	pid: number;
	start: number;
}

/** Where one of the server's user's processes sits in the process tree. */
export interface ProcessRow extends Identity {
	ppid: number;
	pgid: number;
}

/** What one process has used since it started. */
export interface ProcessUsage {
	/** User and system CPU time since it started, in ns. */
	cpu: number;
	/** Its physical footprint (or resident size where that is all there is), in bytes. */
	memory: number;
	/** CPU time spent at background QoS, in ns; null where unknown. */
	background: number | null;
	/** Time spent runnable, waiting for or on a CPU, in ns; null where unknown. */
	runnable: number | null;
	/** CPU time on performance cores, in ns; null where unknown. */
	performance: number | null;
}

/** A process with what it has used. */
export interface ProcessSample extends ProcessRow, ProcessUsage {}

/**
 * The server's user's processes: the tree of all of them, cheaply, and the
 * usage of those a workload holds, so other apps cost no more than a row.
 */
export interface ProcessProbe {
	/** Every process the server's user owns, or null when they cannot be listed. */
	list(): Promise<ProcessRow[] | null>;
	/**
	 * `pid` as it is now, read on its own rather than from the last listing,
	 * or null once it is gone, belongs to another user, or cannot be read:
	 * what a priority change checks a stored identity against just before
	 * it acts.
	 */
	row(pid: number): Promise<ProcessRow | null>;
	/** What `row` has used, or null once it has ended or cannot be read. */
	usage(row: ProcessRow): ProcessUsage | null;
	/**
	 * The value of `name` in `pid`'s environment, or null when it has none
	 * or it cannot be read. Read once per process, on first sight.
	 */
	env(pid: number, name: string): Promise<string | null>;
	/** Releases what it holds open, once the telemetry reading it is disposed. */
	dispose?(): void;
}
