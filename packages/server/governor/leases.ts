import type { Resource } from "core/disposable";
import type { IdProvider } from "core/id";
import type { Logger } from "core/log";
import { Duration, type Timer } from "core/time";
import {
	type Arm,
	type Comparison,
	type Contamination,
	compare,
	type Environment,
	judge,
	type LeaseSample,
	leaseSampleOf,
	type RunRecord,
	type RunVerdict,
	UNKNOWN_ENVIRONMENT,
} from "./contamination";
import type { GovernorState } from "./engine";
import type { EnvironmentProbe } from "./environment";
import { type LeaseMarker, MARKER_HOLDS_MS } from "./lease-marker";
import type { AttributedProcess, WorkloadUsage } from "./ledger";
import type { Lowered, Restored } from "./priority";
import type { ProcessRow } from "./probe";
import type { Flag, Mode } from "./settings";
import type { HostSample } from "./telemetry";
import type { Root, Workload } from "./workload";

/** How long a lease waits for the machine to clear before it gives up. */
export const DRAIN_LIMIT = Duration.mins(10);
/** How long a lease may run its benchmark. */
export const RUN_LIMIT = Duration.mins(20);
/** How long other work must stay quiet before the benchmark starts. */
export const QUIET_FOR = Duration.secs(20);
/** Other work's CPU share under which the machine counts as quiet. */
export const QUIET_UNDER = 0.1;
/** How long a lease lives without hearing from its `splates exclusive`. */
export const HEARTBEAT_LOST = Duration.secs(10);
/** How often the thermal state and power source are read during a lease. */
export const ENVIRONMENT_EVERY = Duration.secs(5);
/** Ended leases kept for their callers and the page. */
export const ENDED_KEPT = 20;

/**
 * The host's exclusive benchmark leases. `splates exclusive` asks for one,
 * beats while it lives, says when each run starts and ends, and releases it.
 * With `exclusiveBenchmarks` on in `active`, leases go one at a time, first
 * come first served: a lease drains the machine (holding new agent starts
 * and premerge lock grants, letting a running merge check finish and moving
 * other Normal and Background trees to background QoS) until other work
 * stays quiet, then runs its benchmark as Exclusive, never lowered.
 * Otherwise the benchmark runs at once as Normal. Either way each run is
 * judged by the contamination rules.
 */
export class ExclusiveLeases implements Resource {
	readonly #deps: ExclusiveLeasesDeps;
	readonly #leases: Lease[] = [];
	#environment: Environment = UNKNOWN_ENVIRONMENT;
	#environmentAt = Number.NEGATIVE_INFINITY;
	#lastSample: number | null = null;
	#interval: Resource | null = null;
	#ticking: Promise<void> = Promise.resolve();
	#announced: string | null = null;

	constructor(deps: ExclusiveLeasesDeps) {
		this.#deps = deps;
	}

	start(): this {
		this.#interval = this.#deps.timer.setInterval(
			() => void this.tick(),
			Duration.secs(1),
		);
		// A marker an earlier server left holds nothing now.
		void this.#announce(null);
		return this;
	}

	dispose(): void {
		this.#interval?.dispose();
		this.#interval = null;
	}

	/** Asks for a lease for `label`, whose benchmark runs under `pid`. */
	async request(label: string, pid: number): Promise<LeaseView> {
		const now = this.#deps.now();
		const lease: Lease = {
			id: this.#deps.ids.next(),
			label,
			pid,
			exclusive: this.#exclusiveOn(),
			state: "queued",
			why: "waiting for its turn",
			requestedAt: now,
			beatAt: now,
			drainSince: null,
			quietSince: null,
			runningSince: null,
			endedAt: null,
			trips: this.#deps.governor.state().breaker.trips,
			reasons: [],
			runs: [],
			samples: [],
			lowered: new Set(),
			signalled: false,
		};
		this.#leases.push(lease);
		await this.tick();
		return this.#view(lease);
	}

	/** The lease `id` as it stands, counting the call as its caller's heartbeat. */
	async beat(id: string): Promise<LeaseView | null> {
		const lease = this.#find(id);
		if (lease === undefined) {
			return null;
		}
		lease.beatAt = this.#deps.now();
		return this.#view(lease);
	}

	/**
	 * Judges one run of lease `id`, from `start` to `end`, by the samples
	 * taken meanwhile, keeping it on the lease.
	 */
	async run(
		id: string,
		run: { arm: Arm; start: number; end: number; exitCode: number },
	): Promise<RunRecord | null> {
		const lease = this.#find(id);
		if (lease === undefined) {
			return null;
		}
		await this.tick();
		const samples = lease.samples.filter(
			(each) => each.at > run.start && each.at <= run.end + 1000,
		);
		const record: RunRecord = {
			...run,
			ms: run.end - run.start,
			verdict: judge(samples, lease.reasons),
		};
		lease.runs.push(record);
		return record;
	}

	/** Ends lease `id` as its benchmark is done, or `cancelled` when it never ran. */
	async release(id: string): Promise<LeaseView | null> {
		const lease = this.#find(id);
		if (lease === undefined) {
			return null;
		}
		if (!ended(lease)) {
			const ran = lease.state === "running";
			await this.#end(
				lease,
				ran
					? lease.reasons.length > 0 ||
						lease.runs.some((each) => each.verdict.verdict !== "clean")
						? "inconclusive"
						: "released"
					: "cancelled",
				ran ? "done" : "cancelled before it ran",
			);
		}
		return this.#view(lease);
	}

	/** Every lease waiting, draining or running, then the latest ended. */
	list(): LeaseView[] {
		return this.#leases.map((lease) => this.#view(lease));
	}

	/**
	 * Why new agent starts and premerge lock grants wait now: a lease that
	 * clears the machine drains or runs. Null when nothing holds them.
	 */
	hold(): string | null {
		return this.holding()?.reason ?? null;
	}

	/** {@link hold}, with when the lease began holding. */
	holding(): { reason: string; since: number } | null {
		const holding = this.#holding();
		return holding === undefined
			? null
			: {
					reason: `waiting for benchmark: ${holding.label}`,
					since: holding.drainSince ?? holding.requestedAt,
				};
	}

	/** The benchmark trees, by their `splates exclusive` roots, for the ledger. */
	roots(): Root[] {
		return this.#leases
			.filter((lease) => !ended(lease))
			.map((lease) => ({ pid: lease.pid, workload: workloadOf(lease) }));
	}

	/** One pass: beats, the governor's state, the drain, the run and its samples. */
	tick(): Promise<void> {
		const next = this.#ticking.then(() =>
			this.#tick().catch((error: unknown) =>
				this.#deps.log.error(`governor: exclusive leases: ${String(error)}`),
			),
		);
		this.#ticking = next;
		return next;
	}

	async #tick(): Promise<void> {
		const now = this.#deps.now();
		await this.#readEnvironment(now);
		const sample = this.#deps.telemetry.latest();
		const fresh =
			sample !== null && sample.at !== this.#lastSample ? sample : null;
		if (fresh !== null) {
			this.#lastSample = fresh.at;
		}
		const trips = this.#deps.governor.state().breaker.trips;
		for (const lease of this.#leases.filter((each) => !ended(each))) {
			if (now - lease.beatAt > HEARTBEAT_LOST.ms) {
				await this.#end(
					lease,
					"cancelled",
					"its `splates exclusive` stopped answering",
					{
						rule: "heartbeat-lost",
						at: now,
						detail: "the lease's caller stopped beating",
						sample: null,
					},
				);
				continue;
			}
			if (fresh !== null) {
				lease.samples.push(
					leaseSampleOf(fresh, workloadOf(lease).id, this.#environment),
				);
			}
			if (trips > lease.trips && lease.state === "running") {
				lease.trips = trips;
				this.#taint(lease, {
					rule: "breaker",
					at: now,
					detail: "the governor's breaker tripped during the run",
					sample: null,
				});
			}
			if (lease.exclusive && !this.#exclusiveOn()) {
				// Fail open: the holds go at once and the run carries on as Normal.
				lease.exclusive = false;
				await this.#restore(lease);
				if (lease.state === "running") {
					this.#taint(lease, {
						rule: "governor-stopped",
						at: now,
						detail: "the governor stopped clearing the machine during the run",
						sample: null,
					});
				}
			}
		}
		await this.#advance(now, fresh);
		await this.#announce(this.#holding() ?? null, now);
		this.#prune();
	}

	async #advance(now: number, sample: HostSample | null): Promise<void> {
		for (const lease of this.#leases) {
			if (lease.state === "running" && lease.runningSince !== null) {
				if (now - lease.runningSince > RUN_LIMIT.ms) {
					await this.#end(lease, "inconclusive", "ran over 20 minutes", {
						rule: "lease-timeout",
						at: now,
						detail: "the lease ran over 20 minutes",
						sample: null,
					});
				}
			}
		}
		const waiting = this.#leases.filter((lease) => !ended(lease));
		// Unexclusive leases run at once; they clear nothing.
		for (const lease of waiting) {
			if (!lease.exclusive && lease.state !== "running") {
				this.#running(
					lease,
					now,
					"running as Normal: exclusive benchmarks are off",
				);
			}
		}
		const exclusive = waiting.filter((lease) => lease.exclusive);
		const head = exclusive[0];
		if (head === undefined) {
			return;
		}
		for (const [at, lease] of exclusive.slice(1).entries()) {
			lease.why = `waiting behind ${at === 0 ? head.label : `${at + 1} other benchmarks`}`;
		}
		if (head.state === "queued") {
			head.state = "draining";
			head.drainSince = now;
			head.why = "clearing the machine";
		}
		if (head.state !== "draining" || head.drainSince === null) {
			return;
		}
		if (now - head.drainSince > DRAIN_LIMIT.ms) {
			await this.#end(
				head,
				"inconclusive",
				"the machine did not clear in 10 minutes",
				{
					rule: "drain-timeout",
					at: now,
					detail: "other work did not quiet down within 10 minutes",
					sample: null,
				},
			);
			return;
		}
		await this.#lowerOthers(head);
		const busy = this.#busy(head);
		if (busy !== null) {
			head.quietSince = null;
			head.why = busy;
			return;
		}
		if (sample === null) {
			return;
		}
		head.quietSince ??= now;
		head.why = "waiting for other work to stay quiet";
		if (now - head.quietSince >= QUIET_FOR.ms) {
			this.#running(head, now, "running its benchmark on a clear machine");
		}
	}

	/** What keeps the machine from counting as clear for `lease`, or null. */
	#busy(lease: Lease): string | null {
		const sample = this.#deps.telemetry.latest();
		if (sample === null) {
			return "waiting for telemetry";
		}
		const merging = sample.workloads?.find((each) => each.kind === "merge");
		if (merging !== undefined) {
			return `waiting for ${merging.label} to finish`;
		}
		const memory = this.#deps.governor.state().memory.state;
		if (memory === "constrained" || memory === "critical") {
			return `waiting for memory: ${memory}`;
		}
		const other = leaseSampleOf(
			sample,
			workloadOf(lease).id,
			this.#environment,
		).other;
		if (other >= QUIET_UNDER) {
			return `waiting for other work's CPU (${Math.round(other * 100)}%) to fall under ${Math.round(QUIET_UNDER * 100)}%`;
		}
		return null;
	}

	#running(lease: Lease, now: number, why: string): void {
		lease.state = "running";
		lease.runningSince = now;
		lease.why = why;
		lease.trips = this.#deps.governor.state().breaker.trips;
	}

	/** Moves every Normal and Background tree to background QoS, as the drain does. */
	async #lowerOthers(lease: Lease): Promise<void> {
		const priority = this.#deps.priority;
		const processes = this.#deps.telemetry.processes?.() ?? null;
		if (priority === null || processes === null) {
			return;
		}
		for (const { workload } of this.#deps.telemetry.workloads()) {
			if (
				lease.lowered.has(workload.id) ||
				(workload.class !== "normal" && workload.class !== "background")
			) {
				continue;
			}
			const rows = processes
				.filter((each) => each.workload === workload.id)
				.map(({ pid, start, ppid }) => ({ pid, start, ppid, pgid: 0 }));
			const done = await priority.lower(workload, rows);
			lease.lowered.add(workload.id);
			if (done.lowered > 0) {
				this.#deps.log.info(
					`governor: moved ${workload.label} to the efficiency cores for ${lease.label}`,
				);
			}
		}
	}

	async #restore(lease: Lease): Promise<void> {
		if (lease.lowered.size === 0 || this.#deps.priority === null) {
			return;
		}
		const lowered = lease.lowered;
		lease.lowered = new Set();
		const restored = await this.#deps.priority.restore((entry) =>
			lowered.has(entry.workload),
		);
		if (restored.failed.length > 0) {
			this.#deps.log.error(
				`governor: ${restored.failed.length} processes ${lease.label} lowered were not put back`,
			);
		}
	}

	#taint(lease: Lease, reason: Contamination): void {
		if (!lease.reasons.some((each) => each.rule === reason.rule)) {
			lease.reasons.push(reason);
		}
	}

	async #end(
		lease: Lease,
		state: "released" | "inconclusive" | "cancelled",
		why: string,
		reason?: Contamination,
	): Promise<void> {
		if (reason !== undefined) {
			this.#taint(lease, reason);
		}
		lease.state = state;
		lease.why = why;
		lease.endedAt = this.#deps.now();
		await this.#restore(lease);
		await this.#announce(this.#holding() ?? null, lease.endedAt);
		if (state === "inconclusive") {
			await this.#signal(lease);
		}
	}

	async #signal(lease: Lease): Promise<void> {
		if (lease.signalled) {
			return;
		}
		lease.signalled = true;
		const first =
			lease.reasons[0] ??
			lease.runs.flatMap((run) => run.verdict.reasons)[0] ??
			null;
		if (first === null) {
			return;
		}
		await Promise.resolve(
			this.#deps.listener?.benchmarkInconclusive?.({
				lease: lease.id,
				rule: first.rule,
				at: first.at,
				sample: first.sample,
			}),
		).catch((error: unknown) =>
			this.#deps.log.error(
				`governor: raising benchmark-inconclusive: ${String(error)}`,
			),
		);
	}

	#holding(): Lease | undefined {
		return this.#leases.find(
			(lease) =>
				lease.exclusive &&
				(lease.state === "draining" || lease.state === "running"),
		);
	}

	async #announce(lease: Lease | null, now = this.#deps.now()): Promise<void> {
		const id = lease?.id ?? null;
		// Written again each tick while one holds, so it lapses soon after a server dies.
		if (id === null && this.#announced === null) {
			return;
		}
		if (id !== this.#announced) {
			this.#deps.onHold?.();
		}
		this.#announced = id;
		await this.#deps.marker
			.write(
				lease === null
					? null
					: { id: lease.id, label: lease.label, until: now + MARKER_HOLDS_MS },
			)
			.catch((error: unknown) =>
				this.#deps.log.error(
					`governor: announcing the lease: ${String(error)}`,
				),
			);
	}

	async #readEnvironment(now: number): Promise<void> {
		const probe = this.#deps.environment;
		if (
			probe === null ||
			!this.#leases.some((lease) => !ended(lease)) ||
			now - this.#environmentAt < ENVIRONMENT_EVERY.ms
		) {
			return;
		}
		this.#environmentAt = now;
		this.#environment = await probe.read().catch(() => UNKNOWN_ENVIRONMENT);
	}

	#exclusiveOn(): boolean {
		const { mode, flagsOn } = this.#deps.governor;
		return mode === "active" && flagsOn.includes("exclusiveBenchmarks");
	}

	#find(id: string): Lease | undefined {
		return this.#leases.find((lease) => lease.id === id);
	}

	#prune(): void {
		const done = this.#leases.filter(ended);
		for (const lease of done.slice(0, Math.max(0, done.length - ENDED_KEPT))) {
			this.#leases.splice(this.#leases.indexOf(lease), 1);
		}
	}

	#view(lease: Lease): LeaseView {
		const waiting = this.#leases.filter(
			(each) => each.exclusive && each.state === "queued",
		);
		const at = waiting.indexOf(lease);
		const paired = lease.runs.some((run) => run.arm === "baseline");
		const comparison = paired ? compare(lease.runs) : null;
		return {
			id: lease.id,
			label: lease.label,
			state: lease.state,
			exclusive: lease.exclusive,
			place: at === -1 ? null : at + 1,
			why: lease.why,
			requestedAt: lease.requestedAt,
			drainSince: lease.drainSince,
			quietSince: lease.quietSince,
			runningSince: lease.runningSince,
			endedAt: lease.endedAt,
			latestSample: lease.samples.at(-1) ?? null,
			reasons: lease.reasons,
			runs: lease.runs,
			comparison,
			verdict: !ended(lease)
				? null
				: lease.state === "released" &&
						lease.runs.length > 0 &&
						(comparison === null || comparison.verdict === "clean")
					? "clean"
					: "inconclusive",
		};
	}
}

/**
 * Where a lease stands: `queued` behind another, `draining` while the machine
 * clears, `running` its benchmark, then `released` or `inconclusive`
 * (drained too long, run too long, a trip, a lost heartbeat), or `cancelled`
 * by its caller.
 */
export type LeaseState =
	| "queued"
	| "draining"
	| "running"
	| "released"
	| "inconclusive"
	| "cancelled";

/** One lease as its caller and the page read it. */
export interface LeaseView {
	id: string;
	label: string;
	state: LeaseState;
	/**
	 * Whether it clears the machine: with `exclusiveBenchmarks` on in
	 * `active`. Otherwise its benchmark runs as Normal and is only judged.
	 */
	exclusive: boolean;
	/** Its place among the leases waiting, 1 next; null once it drains or runs. */
	place: number | null;
	/** Why it waits, or what it does now. */
	why: string;
	requestedAt: number;
	drainSince: number | null;
	quietSince: number | null;
	runningSince: number | null;
	endedAt: number | null;
	/** Most recent 1 Hz telemetry sample taken during the lease; null before any sample. */
	latestSample: LeaseSample | null;
	/** Rules the lease itself broke (a trip, a timeout), on top of each run's. */
	reasons: Contamination[];
	runs: RunRecord[];
	/** Baseline against candidate over the clean pairs, once both arms ran; null otherwise. */
	comparison: Comparison | null;
	/**
	 * Clean only once released with every run, and any comparison, clean:
	 * what a caller acts on, never raising a regression on anything else.
	 */
	verdict: "clean" | "inconclusive" | null;
}

interface Lease {
	id: string;
	label: string;
	/** The `splates exclusive` process, the root of the benchmark's tree. */
	pid: number;
	exclusive: boolean;
	state: LeaseState;
	why: string;
	requestedAt: number;
	beatAt: number;
	drainSince: number | null;
	quietSince: number | null;
	runningSince: number | null;
	endedAt: number | null;
	/** Breaker trips the governor had counted when the lease began. */
	trips: number;
	reasons: Contamination[];
	runs: RunRecord[];
	/** Every sample since the lease began, judged by run. */
	samples: LeaseSample[];
	/** Workloads it moved to background QoS, put back when it ends. */
	lowered: Set<string>;
	signalled: boolean;
}

/** What the lease coordinator tells the health watch. */
export interface LeaseListener {
	benchmarkInconclusive?(
		inconclusive: BenchmarkInconclusive,
	): Promise<void> | void;
}

/** A lease ending `inconclusive`, as `governor.benchmark-inconclusive` carries it. */
export interface BenchmarkInconclusive {
	lease: string;
	rule: string;
	at: number;
	sample: LeaseSample | null;
}

export interface ExclusiveLeasesDeps {
	telemetry: {
		latest(): HostSample | null;
		workloads(): readonly WorkloadUsage[];
		processes?(): readonly AttributedProcess[] | null;
	};
	governor: {
		readonly mode: Mode;
		readonly flagsOn: Flag[];
		state(): {
			breaker: GovernorState["breaker"];
			memory: Pick<GovernorState["memory"], "state">;
		};
	};
	/** What other trees are moved to background QoS through while a lease drains; null where none can be. */
	priority: {
		lower(workload: Workload, rows: readonly ProcessRow[]): Promise<Lowered>;
		restore(which: (entry: { workload: string }) => boolean): Promise<Restored>;
	} | null;
	/** Announces the lease that drains or runs to merge gates in other processes. */
	marker: { write(marker: LeaseMarker | null): Promise<void> };
	environment: EnvironmentProbe | null;
	listener?: LeaseListener;
	/** Called as a lease starts or stops holding the machine, so held starts ask again. */
	onHold?: () => void;
	ids: IdProvider;
	timer: Timer;
	now: () => number;
	log: Logger;
}

function ended(lease: Lease): boolean {
	return (
		lease.state === "released" ||
		lease.state === "inconclusive" ||
		lease.state === "cancelled"
	);
}

/** The benchmark's workload: Exclusive while its lease clears the machine, else Normal. */
function workloadOf(lease: Lease): Workload {
	return {
		id: `benchmark:${lease.id}`,
		kind: "benchmark",
		class: lease.exclusive ? "exclusive" : "normal",
		label: `Benchmark ${lease.label}`,
		task: null,
	};
}

export type { RunVerdict };
