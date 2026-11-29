import {
	type Identity,
	identityKey,
	type ProcessProbe,
	type ProcessRow,
	type ProcessSample,
	type ProcessUsage,
} from "./probe";
import {
	markedWorkload,
	OTHER,
	RANK,
	type Root,
	WORKLOAD_ENV,
	type Workload,
	type WorkloadClass,
} from "./workload";

/**
 * Which workload each of the server's user's processes belongs to, and what
 * each workload's tree uses. A process is known by its pid and start time,
 * so a reused pid starts afresh. Each belongs to the nearest root above it;
 * one reparented away (Chromium under launchd, say) keeps the workload it
 * had when first seen, and one never seen under a root goes with a root in
 * its process group. It only observes: nothing here changes a process.
 */
export class ProcessLedger {
	readonly #env: Pick<ProcessProbe, "env"> | null;
	readonly #usage: (row: ProcessRow) => ProcessUsage | null;
	readonly #tracked = new Map<string, Tracked>();
	readonly #pids = new Map<number, string>();
	/** The identity each workload's root was bound to. */
	readonly #bound = new Map<string, Identity>();
	/** Every workload seen, for naming what one leaves behind. */
	readonly #seen = new Map<string, Workload>();
	#at: number | null = null;
	readonly counts: LedgerCounts = { reused: 0, staleRoots: 0, envReads: 0 };

	/**
	 * Pass `probe` to read the usage of each process a workload holds, and
	 * the workloads spawners declare in `WORKLOAD_ENV`; without it, rows
	 * carry their own usage, as a test's do, and no environment is read.
	 */
	constructor({
		probe = null,
	}: { probe?: Pick<ProcessProbe, "env" | "usage"> | null } = {}) {
		this.#env = probe;
		this.#usage =
			probe === null
				? (row) => ("cpu" in row ? (row as ProcessSample) : null)
				: (row) => probe.usage(row);
	}

	async observe(
		rows: ProcessRow[],
		roots: Root[],
		at: number,
	): Promise<LedgerReading> {
		const current = new Map(rows.map((each) => [each.pid, each]));
		for (const row of rows) {
			const key = identityKey(row);
			const known = this.#pids.get(row.pid);
			if (known !== undefined && known !== key) {
				this.counts.reused++;
				this.#tracked.delete(known);
			}
			this.#pids.set(row.pid, key);
		}
		for (const [pid, key] of this.#pids) {
			if (!current.has(pid)) {
				this.#pids.delete(pid);
				this.#tracked.delete(key);
			}
		}
		const fresh: ProcessRow[] = [];
		for (const row of rows) {
			const key = identityKey(row);
			if (!this.#tracked.has(key)) {
				this.#tracked.set(key, { used: null, owner: null, marked: null });
				fresh.push(row);
			}
		}

		const rooted = this.#bind(roots, current);
		let owners = this.#resolve(current, rooted);
		// New processes the server spawned itself may say in their environment
		// whose they are: read once, on first sight. Those under another root
		// are that root's, and other apps are nothing's. Parents first, as they
		// started first, so a marked one's children are found under it and not
		// read themselves.
		if (this.#env !== null) {
			fresh.sort((one, other) => one.start - other.start);
			for (const row of fresh) {
				const key = identityKey(row);
				const tracked = this.#tracked.get(key);
				if (tracked === undefined || owners.get(key)?.kind !== "server") {
					continue;
				}
				this.counts.envReads++;
				const value = await this.#env.env(row.pid, WORKLOAD_ENV);
				const workload = value === null ? null : markedWorkload(value);
				if (workload !== null) {
					tracked.marked = workload;
					owners = this.#resolve(current, rooted);
				}
			}
		}

		const live = new Set<string>();
		for (const workload of rooted.values()) {
			live.add(workload.id);
		}
		for (const tracked of this.#tracked.values()) {
			if (tracked.marked !== null) {
				live.add(tracked.marked.id);
			}
		}
		const users = new Map(
			roots.flatMap((root) =>
				root.users === undefined ? [] : [[root.workload.id, root.users]],
			),
		);

		const since = this.#at === null ? null : at - this.#at;
		const cores = (ns: number | null) =>
			ns === null || since === null || since <= 0 ? 0 : ns / (since * 1e6);
		const usage = new Map<string, WorkloadUsage>();
		const processes: AttributedProcess[] = [];
		for (const row of rows) {
			const key = identityKey(row);
			const tracked = this.#tracked.get(key);
			if (tracked === undefined) {
				continue;
			}
			const owner = owners.get(key) ?? null;
			tracked.owner = owner?.id ?? tracked.owner;
			const workload = this.#effective(owner, live, users);
			const total = usage.get(workload.id) ?? {
				workload,
				cpu: 0,
				background: null,
				runnable: null,
				performance: null,
				memory: 0,
				processes: 0,
			};
			total.processes++;
			usage.set(workload.id, total);
			// Other apps' use is the host's less the workloads', so reading
			// each of theirs would cost the most for the least.
			if (workload === OTHER) {
				continue;
			}
			const used = this.#usage(row);
			if (used === null) {
				continue;
			}
			const before = tracked.used;
			tracked.used = used;
			processes.push({
				pid: row.pid,
				start: row.start,
				ppid: row.ppid,
				workload: workload.id,
				cpu: used.cpu / 1e9,
				memory: used.memory,
			});
			// One started since the observation before spent all its time
			// since; one only now attributed, its time from here on.
			const born =
				before === null && this.#at !== null && row.start / 1000 >= this.#at;
			const spent = (field: keyof ProcessUsage): number | null => {
				const now = used[field];
				if (now === null) {
					return null;
				}
				const then = before?.[field] ?? (born ? 0 : now);
				return Math.max(0, now - then);
			};
			total.cpu += cores(spent("cpu"));
			for (const field of ["background", "runnable", "performance"] as const) {
				const ns = spent(field);
				if (ns !== null) {
					total[field] = (total[field] ?? 0) + cores(ns);
				}
			}
			total.memory += used.memory;
		}
		this.#at = at;
		return { at, since, workloads: [...usage.values()], processes };
	}

	/**
	 * Each root's identity, keyed by it. A workload's root is bound to the
	 * process its pid named when first declared; a later declaration of the
	 * same pid with another start time means the root ended and its pid was
	 * reused, so it is not bound.
	 */
	#bind(
		roots: Root[],
		current: Map<number, ProcessRow>,
	): Map<string, Workload> {
		const rooted = new Map<string, Workload>();
		for (const { pid, workload } of roots) {
			this.#seen.set(workload.id, workload);
			const sample = current.get(pid);
			if (sample === undefined) {
				continue;
			}
			const bound = this.#bound.get(workload.id);
			if (
				bound !== undefined &&
				bound.pid === pid &&
				bound.start !== sample.start
			) {
				this.counts.staleRoots++;
				continue;
			}
			this.#bound.set(workload.id, { pid, start: sample.start });
			rooted.set(identityKey(sample), workload);
		}
		for (const id of this.#bound.keys()) {
			if (!roots.some((root) => root.workload.id === id)) {
				this.#bound.delete(id);
			}
		}
		return rooted;
	}

	/** Each process's workload: its nearest root, else the one it had, else its group's. */
	#resolve(
		current: Map<number, ProcessRow>,
		rooted: Map<string, Workload>,
	): Map<string, Workload | null> {
		const owners = new Map<string, Workload | null>();
		const groups = new Map<number, Workload>();
		for (const [key, workload] of rooted) {
			const pid = Number(key.slice(0, key.indexOf("@")));
			const pgid = current.get(pid)?.pgid;
			// The first root in a group stands for it, the server's first.
			if (pgid !== undefined && !groups.has(pgid)) {
				groups.set(pgid, workload);
			}
		}
		const resolving = new Set<string>();
		const resolve = (sample: ProcessRow): Workload | null => {
			const key = identityKey(sample);
			const done = owners.get(key);
			if (done !== undefined) {
				return done;
			}
			const root = rooted.get(key);
			const tracked = this.#tracked.get(key);
			if (root !== undefined || tracked?.marked) {
				const owner = root ?? tracked?.marked ?? null;
				owners.set(key, owner);
				return owner;
			}
			if (resolving.has(key)) {
				return null;
			}
			resolving.add(key);
			const parent = current.get(sample.ppid);
			// A parent must have started first; one that did not holds a reused pid.
			const chained =
				sample.ppid > 1 && parent !== undefined && parent.start <= sample.start
					? resolve(parent)
					: null;
			const kept =
				tracked?.owner === null || tracked?.owner === undefined
					? null
					: (this.#seen.get(tracked.owner) ?? null);
			const owner = chained ?? kept ?? groups.get(sample.pgid) ?? null;
			resolving.delete(key);
			owners.set(key, owner);
			return owner;
		};
		for (const sample of current.values()) {
			resolve(sample);
		}
		for (const tracked of this.#tracked.values()) {
			if (tracked.marked !== null) {
				this.#seen.set(tracked.marked.id, tracked.marked);
			}
		}
		return owners;
	}

	/**
	 * The workload a process counts toward: its owner while that lives, with
	 * a shared service's class raised to its highest live user's; a
	 * Background leftover once its owner and every user has ended; other
	 * apps for none.
	 */
	#effective(
		owner: Workload | null,
		live: Set<string>,
		users: Map<string, string[]>,
	): Workload {
		if (owner === null) {
			return OTHER;
		}
		const declared = users.get(owner.id);
		const using = (declared ?? []).filter((id) => live.has(id));
		const ended =
			declared === undefined ? !live.has(owner.id) : using.length === 0;
		if (ended) {
			return {
				id: `leftover:${owner.id}`,
				kind: "leftover",
				class: "background",
				label: `${owner.label}, left running`,
				task: owner.task,
			};
		}
		if (declared === undefined) {
			return owner;
		}
		// A shared service with live users takes the highest of their classes.
		let top: WorkloadClass | null = null;
		for (const id of using) {
			const each = this.#seen.get(id)?.class ?? null;
			if (each !== null && (top === null || RANK[each] > RANK[top])) {
				top = each;
			}
		}
		return { ...owner, class: top };
	}
}

/**
 * What a workload's tree used over the stretch since the observation
 * before. Other apps carry only their count: their use is the host's less
 * every workload's.
 */
export interface WorkloadUsage {
	workload: Workload;
	/** CPU used, in cores. */
	cpu: number;
	/** CPU used at background QoS, in cores; null where unknown. */
	background: number | null;
	/** Time runnable, in cores: more than `cpu` means it wanted CPU it did not get. */
	runnable: number | null;
	/** CPU used on performance cores, in cores; null where unknown. */
	performance: number | null;
	/** Summed physical footprint, in bytes. */
	memory: number;
	processes: number;
}

/** One process as the ledger last saw it, with its workload. */
export interface AttributedProcess extends Identity {
	ppid: number;
	workload: string;
	/** CPU time since it started, in seconds. */
	cpu: number;
	memory: number;
}

/** What one observation found. */
export interface LedgerReading {
	at: number;
	/** The ms since the observation before; null for the first. */
	since: number | null;
	workloads: WorkloadUsage[];
	processes: AttributedProcess[];
}

/** How often the ledger has caught a pid it knew taken by another process. */
export interface LedgerCounts {
	/** A pid listed again with another start time: reused, never confused. */
	reused: number;
	/** A root declared by a pid that now belongs to another process, so not bound. */
	staleRoots: number;
	/** Environment reads for a declared workload, once per new process at most. */
	envReads: number;
}

interface Tracked {
	/** What it had used when last read; null before. */
	used: ProcessUsage | null;
	/** The workload it belonged to when last attributed. */
	owner: string | null;
	/** The workload its environment declares, once read. */
	marked: Workload | null;
}
