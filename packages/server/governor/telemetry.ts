import type { Resource } from "core/disposable";
import type { Logger } from "core/log";
import { Duration, type Timer } from "core/time";
import type { Log, Storage } from "../storage";
import { threadCpu } from "./cpu-clock";
import type { AttributedProcess, ProcessLedger, WorkloadUsage } from "./ledger";
import type {
	CoreTimes,
	HostProbe,
	MemoryReading,
	Pressure,
	ProcessProbe,
} from "./probe";
import {
	OTHER,
	type Root,
	type WorkloadClass,
	type WorkloadKind,
} from "./workload";

/** How often the host is sampled. */
export const SAMPLE_EVERY = Duration.secs(1);
/** The EWMA time constant CPU is smoothed by. */
export const SMOOTHING = Duration.secs(10);
/** How many samples are kept in memory: 15 minutes at 1 Hz. */
export const RING = 900;
/** How far back trends look. */
export const TREND = Duration.mins(10);
/** How many days of minute rollups are kept, one rotated segment a day. */
export const KEEP_DAYS = 7;
const ROTATE = Duration.days(1);
/** Workloads lighter than this in a minute are left out of its rollup. */
const ROLLUP_CORES = 0.01;
const ROLLUP_BYTES = 50 * 2 ** 20;

/**
 * The host's resource readings, taken once a second by one sampler the
 * whole server shares: CPU per core and smoothed, memory with pressure,
 * swap and the compressor, and each workload's use through the ledger. It
 * keeps 15 minutes in memory and a minute rollup on disk for a week, and
 * only ever reads: it changes no process and no schedule.
 */
export class HostTelemetry implements Resource {
	readonly #deps: HostTelemetryDeps;
	readonly #ring: HostSample[] = [];
	readonly #rollups: Log<MinuteRollup> | null;
	#cores: CoreTimes[] | null = null;
	#counters: MemoryReading["counters"] = null;
	#minute: HostSample[] = [];
	#ticks = 0;
	#ticking = false;
	#missed = 0;
	#workloads: WorkloadUsage[] = [];
	#processes: AttributedProcess[] | null = null;
	#interval: Resource | null = null;
	#writing: Promise<void> = Promise.resolve();

	constructor(deps: HostTelemetryDeps) {
		this.#deps = deps;
		this.#rollups =
			deps.storage?.log<MinuteRollup>("governor/telemetry.jsonl", {
				segments: "governor/telemetry",
			}) ?? null;
	}

	/** Samples every `SAMPLE_EVERY` until disposed. */
	start(): this {
		this.#interval ??= this.#deps.timer.setInterval(
			() => void this.tick(),
			SAMPLE_EVERY,
		);
		return this;
	}

	dispose(): void {
		this.#interval?.dispose();
		this.#interval = null;
		this.#deps.processes?.dispose?.();
	}

	/** The newest sample, or null before the first. */
	latest(): HostSample | null {
		return this.#ring.at(-1) ?? null;
	}

	/** Every sample kept, oldest first. */
	samples(): readonly HostSample[] {
		return this.#ring;
	}

	/** Each workload's use at the newest sample that read processes. */
	workloads(): readonly WorkloadUsage[] {
		return this.#workloads;
	}

	/**
	 * The processes a workload holds at the newest sample that read them,
	 * each with the workload's id; null before any or where none can be read.
	 */
	processes(): readonly AttributedProcess[] | null {
		return this.#processes;
	}

	/** Each core's times at the newest sample, or null before the first. */
	coreTimes(): CoreTimes[] | null {
		return this.#cores;
	}

	/** Logical performance cores on this host, falling back to all sampled cores where undifferentiated. */
	performanceCores(): number | null {
		const perf = this.#deps.host.performanceCores?.() ?? null;
		if (perf !== null && perf > 0) {
			return perf;
		}
		const latest = this.latest();
		return latest !== null && latest.cores.length > 0
			? latest.cores.length
			: null;
	}

	/** Ticks skipped because the one before had not finished. */
	get missed(): number {
		return this.#missed;
	}

	/** The telemetry's own CPU over the samples kept, as a share of one core (mean and p95). */
	cost(): { mean: number; p95: number } {
		const shares = this.#ring.map((each) => each.cost / SAMPLE_EVERY.ms);
		return { mean: mean(shares), p95: quantile(shares, 0.95) };
	}

	/** How memory moved over the last `TREND`, or null with under a minute of samples. */
	trends(): MemoryTrends | null {
		const now = this.latest();
		if (now === null) {
			return null;
		}
		const since = now.at - TREND.ms;
		const window = this.#ring.filter((each) => each.at >= since);
		const first = window[0];
		if (first === undefined || now.at - first.at < Duration.mins(1).ms) {
			return null;
		}
		const minutes = (each: HostSample) => (each.at - first.at) / 60_000;
		const available = slope(
			window.map((each) => [minutes(each), each.memory.available]),
		);
		const compressed = window.every((each) => each.memory.compressed !== null)
			? slope(
					window.map((each) => [minutes(each), each.memory.compressed ?? 0]),
				)
			: null;
		const governedSamples = window.filter((each) => each.workloads !== null);
		const governed =
			governedSamples.length < 2
				? null
				: slope(
						governedSamples.map((each) => [
							minutes(each),
							(each.workloads ?? [])
								.filter((use) => use.class !== null && use.kind !== "leftover")
								.reduce((sum, use) => sum + use.memory, 0),
						]),
					);
		const floor = now.memory.total * 0.1;
		return {
			available,
			compressed,
			governed,
			tenPercentIn:
				available < 0
					? Math.max(0, (now.memory.available - floor) / -available)
					: null,
		};
	}

	/** Takes one sample; one already under way makes this one a miss. */
	async tick(): Promise<void> {
		if (this.#ticking) {
			this.#missed++;
			return;
		}
		this.#ticking = true;
		try {
			await this.#sample();
		} catch (error) {
			this.#deps.log.error(`host telemetry: ${String(error)}`);
		} finally {
			this.#ticking = false;
		}
	}

	/** Waits for rollups being written, as a test or a shutdown does. */
	async flushed(): Promise<void> {
		await this.#writing;
	}

	async #sample(): Promise<void> {
		const deps = this.#deps;
		const cpu = deps.cpu ?? threadCpu;
		let mark = cpu();
		let cost = 0;
		const at = deps.now();
		const cores = deps.host.cpus();
		const shares = coreShares(this.#cores, cores);
		this.#cores = cores;
		const busy = shares.total;
		const memory = deps.host.memory();
		const previous = this.latest();
		const seconds = previous === null ? 0 : (at - previous.at) / 1000;
		const rates =
			memory.counters === null || this.#counters === null || seconds <= 0
				? null
				: {
						swapins: rate(
							memory.counters.swapins,
							this.#counters.swapins,
							seconds,
						),
						swapouts: rate(
							memory.counters.swapouts,
							this.#counters.swapouts,
							seconds,
						),
						pageouts: rate(
							memory.counters.pageouts,
							this.#counters.pageouts,
							seconds,
						),
						compressions: rate(
							memory.counters.compressions,
							this.#counters.compressions,
							seconds,
						),
					};
		this.#counters = memory.counters;
		cost += cpu() - mark;
		let workloads: SampledWorkload[] | null = null;
		const every = Math.max(1, deps.every ?? 1);
		if (deps.processes !== null && this.#ticks % every === 0) {
			// The spawners' own lists, not the telemetry's work, are left out of its cost.
			const roots = await deps.roots();
			mark = cpu();
			const listed = await deps.processes.list();
			if (listed !== null) {
				const reading = await deps.ledger.observe(listed, roots, at);
				this.#processes = reading.processes;
				this.#workloads = withOthers(
					reading.workloads,
					busy * cores.length,
					memory,
				);
				workloads = this.#workloads.map((use) => ({
					id: use.workload.id,
					kind: use.workload.kind,
					class: use.workload.class,
					label: use.workload.label,
					task: use.workload.task,
					cpu: use.cpu,
					memory: use.memory,
					background: use.background,
					runnable: use.runnable,
					performance: use.performance,
					processes: use.processes,
				}));
			}
			cost += cpu() - mark;
		}
		this.#ticks++;
		const smoothed =
			previous === null
				? busy
				: ewma(previous.smoothed, busy, at - previous.at, SMOOTHING.ms);
		const sample: HostSample = {
			at,
			cpu: busy,
			cores: shares.each,
			smoothed,
			memory,
			rates,
			workloads,
			cost,
		};
		this.#ring.push(sample);
		if (this.#ring.length > RING) {
			this.#ring.splice(0, this.#ring.length - RING);
		}
		this.#rollUp(sample);
	}

	/** Adds `sample` to its minute, writing the minute before once it is over. */
	#rollUp(sample: HostSample): void {
		const minute = Math.floor(sample.at / 60_000) * 60_000;
		const open = this.#minute[0];
		if (
			open !== undefined &&
			Math.floor(open.at / 60_000) * 60_000 !== minute
		) {
			const rollup = rollupOf(this.#minute);
			this.#minute = [];
			const rollups = this.#rollups;
			if (rollups !== null) {
				this.#writing = this.#writing
					.then(() => this.#write(rollups, rollup, sample.at))
					.catch((error: unknown) =>
						this.#deps.log.error(`host telemetry rollup: ${String(error)}`),
					);
			}
		}
		this.#minute.push(sample);
	}

	async #write(
		rollups: Log<MinuteRollup>,
		rollup: MinuteRollup,
		now: number,
	): Promise<void> {
		const first = await rollups.first();
		if (first !== null && now - first.at >= ROTATE.ms) {
			await rollups.rotate();
			// A segment a day, so a week's are the newest `KEEP` days of them.
			const segments = await rollups.segments();
			for (const segment of segments.slice(0, -KEEP_DAYS)) {
				await rollups.dropSegment(segment);
			}
		}
		await rollups.append(rollup);
	}
}

/** What one second's reading found. */
export interface HostSample {
	/** When it was taken, as epoch ms. */
	at: number;
	/** The share of all cores busy since the sample before, 0 to 1. */
	cpu: number;
	/** Each core's busy share since the sample before. */
	cores: number[];
	/** `cpu` smoothed with τ = `SMOOTHING`. */
	smoothed: number;
	memory: MemoryReading;
	/** Paging and compression, per second since the sample before; null where unknown. */
	rates: {
		swapins: number;
		swapouts: number;
		pageouts: number;
		compressions: number;
	} | null;
	/** What each workload used, light ones and all; absent when processes were not sampled. */
	workloads: SampledWorkload[] | null;
	/** The ms the telemetry itself spent taking it. */
	cost: number;
}

/** A workload's use in one sample, kept small for the ring. */
export interface SampledWorkload {
	id: string;
	kind: WorkloadKind;
	class: WorkloadClass | null;
	label: string;
	task: string | null;
	cpu: number;
	memory: number;
	background: number | null;
	runnable: number | null;
	performance: number | null;
	processes: number;
}

/** How memory moved over the last `TREND`, per minute. */
export interface MemoryTrends {
	/** Available memory's slope in bytes per minute; negative is shrinking. */
	available: number;
	compressed: number | null;
	/** The summed footprint of every governed workload's tree. */
	governed: number | null;
	/** Minutes until available memory reaches 10% of the total at this slope, or null when it is not shrinking. */
	tenPercentIn: number | null;
}

/** One minute of samples, kept on disk for a week. */
export interface MinuteRollup {
	/** The minute's start, as epoch ms. */
	at: number;
	samples: number;
	cpu: { mean: number; max: number };
	smoothed: number;
	memory: {
		total: number;
		available: number;
		held: number;
		compressed: number | null;
		swap: number | null;
	};
	/** Pages swapped out within the minute; null where unknown. */
	swapouts: number | null;
	pressure: Pressure | null;
	/** The telemetry's own CPU, ms per sample. */
	cost: number;
	workloads: {
		id: string;
		kind: WorkloadKind;
		class: WorkloadClass | null;
		task: string | null;
		cpu: number;
		memory: number;
	}[];
}

export interface HostTelemetryDeps {
	host: HostProbe;
	/** Null where processes cannot be read: host figures only. */
	processes: ProcessProbe | null;
	ledger: ProcessLedger;
	/** The workload roots the spawners declare now: the server, agents, rigs. */
	roots: () => Promise<Root[]>;
	timer: Timer;
	now: () => number;
	/**
	 * The CPU in ms the server's thread has used, `threadCpu` by default,
	 * to time the telemetry's own work by: wall time would also count the
	 * thread waiting for a core on a busy host, and the process's CPU every
	 * other thread's.
	 */
	cpu?: () => number;
	/** Where minute rollups go; null keeps none. */
	storage: Storage | null;
	log: Logger;
	/** Processes are sampled every this many ticks: 1 natively, more through `ps`. */
	every?: number;
}

/** One minute's samples as their rollup. */
export function rollupOf(samples: HostSample[]): MinuteRollup {
	const first = samples[0];
	const last = samples.at(-1);
	if (first === undefined || last === undefined) {
		throw new Error("a rollup of no samples");
	}
	const cpu = samples.map((each) => each.cpu);
	const worst = (one: Pressure | null, other: Pressure | null) =>
		PRESSURE_RANK[other ?? "normal"] > PRESSURE_RANK[one ?? "normal"]
			? other
			: one;
	const sampled = samples.filter((each) => each.workloads !== null);
	const byId = new Map<string, MinuteRollup["workloads"][number]>();
	for (const each of sampled) {
		for (const use of each.workloads ?? []) {
			const total = byId.get(use.id) ?? {
				id: use.id,
				kind: use.kind,
				class: use.class,
				task: use.task,
				cpu: 0,
				memory: 0,
			};
			total.cpu += use.cpu / sampled.length;
			total.memory = Math.max(total.memory, use.memory);
			byId.set(use.id, total);
		}
	}
	const counted = samples.filter((each) => each.rates !== null);
	return {
		at: Math.floor(first.at / 60_000) * 60_000,
		samples: samples.length,
		cpu: { mean: mean(cpu), max: Math.max(...cpu) },
		smoothed: last.smoothed,
		memory: {
			total: last.memory.total,
			available: Math.min(...samples.map((each) => each.memory.available)),
			held: Math.max(...samples.map((each) => each.memory.held)),
			compressed:
				last.memory.compressed === null
					? null
					: Math.max(...samples.map((each) => each.memory.compressed ?? 0)),
			swap:
				last.memory.swap === null
					? null
					: Math.max(...samples.map((each) => each.memory.swap?.used ?? 0)),
		},
		// Samples come a second apart, so each rate is about its second's pages.
		swapouts:
			counted.length === 0
				? null
				: Math.round(
						counted.reduce(
							(total, each) => total + (each.rates?.swapouts ?? 0),
							0,
						),
					),
		pressure: samples.reduce<Pressure | null>(
			(found, each) => worst(found, each.memory.pressure),
			null,
		),
		cost: mean(samples.map((each) => each.cost)),
		workloads: [...byId.values()].filter(
			(each) => each.cpu >= ROLLUP_CORES || each.memory >= ROLLUP_BYTES,
		),
	};
}

const PRESSURE_RANK: Record<Pressure, number> = {
	normal: 0,
	warn: 1,
	critical: 2,
};

/**
 * `workloads` with other apps' use filled in as what the host used, in
 * cores and held bytes, less every workload's.
 */
export function withOthers(
	workloads: WorkloadUsage[],
	cores: number,
	memory: MemoryReading,
): WorkloadUsage[] {
	const governed = workloads.filter((use) => use.workload !== OTHER);
	const other = workloads.find((use) => use.workload === OTHER);
	const cpu = governed.reduce((total, use) => total + use.cpu, 0);
	const held = governed.reduce((total, use) => total + use.memory, 0);
	return [
		...governed,
		{
			workload: OTHER,
			cpu: Math.max(0, cores - cpu),
			background: null,
			runnable: null,
			performance: null,
			memory: Math.max(0, memory.held - held),
			processes: other?.processes ?? 0,
		},
	];
}

/** Each core's busy share between two readings, and all of them together. */
export function coreShares(
	before: CoreTimes[] | null,
	after: CoreTimes[],
): { total: number; each: number[] } {
	let busy = 0;
	let total = 0;
	const each = after.map((times, index) => {
		const then = before?.[index];
		if (then === undefined) {
			return 0;
		}
		const all = sum(times) - sum(then);
		const idle = times.idle - then.idle;
		if (all <= 0) {
			return 0;
		}
		busy += all - idle;
		total += all;
		return clamp((all - idle) / all);
	});
	return { total: total > 0 ? clamp(busy / total) : 0, each };
}

/** `value` blended into `smoothed` after `ms`, with time constant `tau` ms. */
export function ewma(
	smoothed: number,
	value: number,
	ms: number,
	tau: number,
): number {
	if (ms <= 0) {
		return smoothed;
	}
	const keep = Math.exp(-ms / tau);
	return smoothed * keep + value * (1 - keep);
}

/** The least-squares slope of `points`, as y per x; 0 for fewer than 2. */
export function slope(points: [number, number][]): number {
	const count = points.length;
	if (count < 2) {
		return 0;
	}
	const across = points.reduce((total, [at]) => total + at, 0) / count;
	const level = points.reduce((total, [, value]) => total + value, 0) / count;
	let numerator = 0;
	let denominator = 0;
	for (const [at, value] of points) {
		numerator += (at - across) * (value - level);
		denominator += (at - across) ** 2;
	}
	return denominator === 0 ? 0 : numerator / denominator;
}

function rate(now: number, then: number, seconds: number): number {
	return Math.max(0, now - then) / seconds;
}

function sum(times: CoreTimes): number {
	return times.user + times.nice + times.sys + times.idle + times.irq;
}

function mean(values: number[]): number {
	return values.length === 0
		? 0
		: values.reduce((total, each) => total + each, 0) / values.length;
}

function quantile(values: number[], share: number): number {
	if (values.length === 0) {
		return 0;
	}
	const sorted = [...values].sort((one, other) => one - other);
	return (
		sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0
	);
}

function clamp(share: number): number {
	return Math.min(Math.max(share, 0), 1);
}
