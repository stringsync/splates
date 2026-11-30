import type { Resource } from "core/disposable";
import type { Logger } from "core/log";
import { Duration, type Timer } from "core/time";
import { fail } from "../exit";
import type { Document, Log } from "../storage";
import { AdmissionGate, GOVERNOR_HOLD } from "./admission";
import { type Band, CpuBands } from "./cpu";
import { threadCpu } from "./cpu-clock";
import type {
	BreakerEvent,
	BreakerTrigger,
	Decision,
	DecisionKind,
} from "./decisions";
import { duration, percent } from "./format";
import type { BenchmarkInconclusive } from "./leases";
import type { WorkloadUsage } from "./ledger";
import { type MemoryState, MemoryStates } from "./memory";
import type { Restored } from "./priority";
import { Rotation } from "./rotation";
import {
	DEFAULT_SETTINGS,
	FLAGS,
	type Flag,
	type GovernorSettings,
	type Lockout,
	MemoryGuardrails,
	type Mode,
	type Overrides,
	patched,
	type SettingsPatch,
	settingsOf,
	type WorkloadOverride,
} from "./settings";
import type { HostSample, HostTelemetry } from "./telemetry";
import { TickWatch, type Trip } from "./tick-watch";
import type { WatchdogVerdict } from "./watchdogs";
import type { Workload } from "./workload";

/**
 * The host's one resource governor: each second it reads the telemetry and
 * runs the CPU control law and the memory state machine on it. In `observe`
 * it only tracks the bands; in `simulate` it also decides what it would
 * admit, hold, lower and restore, recording each decision with its reason
 * and carrying none out; in `active` it carries out those of the
 * capabilities that are on, through `actuators`. `off` runs no tick at all
 * and restores every priority. Anything going wrong with the governor
 * itself trips its breaker, which falls back to `observe` and restores
 * everything.
 */
export class Governor implements Resource {
	readonly #deps: GovernorDeps;
	#settings: GovernorSettings = DEFAULT_SETTINGS;
	#loaded: Promise<void> | null = null;
	#interval: Resource | null = null;
	readonly #cpu = new CpuBands();
	#memory = new MemoryStates();
	/** Leftovers reclaimed while memory is Critical, so each is stopped once. */
	#reclaimed = new Set<string>();
	/** Human-readable labels of leftovers reclaimed during the current Critical stretch. */
	#reclaimedLabels: string[] = [];
	#lastReclaim: number | null = null;
	#ticks = 0;
	#ticking = false;
	readonly #watch = new TickWatch();
	#lastTickAt: number | null = null;
	#lastSampleAt: number | null = null;
	#smoothed: number | null = null;
	/** Workloads seen at the tick before, so a new agent is a start. */
	#seen: Set<string> | null = null;
	#held: Held[] = [];
	readonly #rotation = new Rotation();
	#lastStart: number | null = null;
	#lastPriority: number | null = null;
	#decisions: Decision[] = [];
	#events: BreakerEvent[] = [];
	#tripped = false;
	#trips = 0;
	/** Set while a legacy trial window holds `active` back to `observe`. */
	#holdout: string | null = null;
	#writing: Promise<void> = Promise.resolve();
	/**
	 * Where queued tasks and automatic agents wait before they start, while
	 * `active` has `admission` on; otherwise it admits every ask at once.
	 */
	readonly admission: AdmissionGate;

	constructor(deps: GovernorDeps) {
		this.#deps = deps;
		this.admission = new AdmissionGate({
			governing: () => this.#governing(),
			now: deps.now,
		});
	}

	/**
	 * Whether starts wait at the gate: `active`, with `admission` on, or with
	 * `memoryControl` on while memory is Constrained or Critical, neither
	 * locked.
	 */
	#governing(): boolean {
		if (this.mode !== "active") {
			return false;
		}
		const on = this.flagsOn;
		return (
			on.includes("admission") ||
			(on.includes("memoryControl") && tight(this.#memory.state))
		);
	}

	/** Whether memory holds starts: always as a simulation, in `active` only under `memoryControl`. */
	#memoryHolds(): boolean {
		return this.mode !== "active" || this.flagsOn.includes("memoryControl");
	}

	/** Whether the CPU law paces starts: unless the gate governs for memory alone. */
	#cpuPaces(): boolean {
		return (
			this.mode !== "active" ||
			this.flagsOn.includes("admission") ||
			!this.#governing()
		);
	}

	/** Reads the stored settings and, unless they say `off`, ticks every second. */
	async start(): Promise<this> {
		await this.#load();
		if (this.#settings.mode !== "off") {
			this.#run();
		}
		return this;
	}

	dispose(): void {
		this.#interval?.dispose();
		this.#interval = null;
	}

	get settings(): GovernorSettings {
		return this.#settings;
	}

	/**
	 * The mode the governor runs in: the stored one, except that a legacy
	 * trial window or a temporary manual pause holds `active` to `observe`.
	 */
	get mode(): Mode {
		return (this.#holdout !== null || this.pausedUntil !== null) &&
			this.#settings.mode === "active"
			? "observe"
			: this.#settings.mode;
	}

	/** Epoch ms when a temporary pause override expires, or null when not paused. */
	get pausedUntil(): number | null {
		const until = this.#settings.overrides.pauseUntil;
		return until !== null && until > this.#deps.now() ? until : null;
	}

	/** Whether any temporary manual override (pause or workload) is active now. */
	hasActiveOverride(): boolean {
		if (this.pausedUntil !== null) {
			return true;
		}
		const now = this.#deps.now();
		return Object.values(this.#settings.overrides.workloads).some(
			(each) => each.until > now,
		);
	}

	/** The capabilities on and not locked, in `FLAGS` order. */
	get flagsOn(): Flag[] {
		return FLAGS.filter(
			(flag) =>
				this.#settings.flags[flag] &&
				this.#settings.lockouts[flag] === undefined,
		);
	}

	/** Whether active governance is skipping busy-only run approvals right now. */
	get skipBusyApprovals(): boolean {
		return this.mode === "active" && this.flagsOn.includes("skipBusyApprovals");
	}

	get ticks(): number {
		return this.#ticks;
	}

	/** Whether the governor ticks: every mode but `off`. */
	get running(): boolean {
		return this.#interval !== null;
	}

	/**
	 * Lays `patch` over the settings and stores them, applying them on the
	 * next tick. Switching to `off` stops ticking and restores every
	 * priority at once; leaving `simulate` or `active` forgets what it held
	 * and lowered, restoring too when it was `active`. A mode the user sets
	 * clears a tripped breaker.
	 */
	async update(patch: SettingsPatch): Promise<GovernorSettings> {
		await this.#load();
		const before = this.#settings;
		const governed = this.#governing();
		const unlocking = new Set(patch.unlock ?? []);
		const locked = FLAGS.filter(
			(flag) =>
				patch.flags?.[flag] === true &&
				before.lockouts[flag] !== undefined &&
				!unlocking.has(flag),
		);
		if (locked.length > 0) {
			fail(
				"usage",
				`${locked.join(", ")} ${locked.length === 1 ? "is" : "are"} locked off by the health watch: unlock first`,
				{ locked },
			);
		}
		const after = patched(before, patch);
		const checkedMemory = MemoryGuardrails.safeParse(after.memory);
		if (!checkedMemory.success) {
			fail(
				"usage",
				`governor memory guardrails: ${checkedMemory.error.message}`,
			);
		}
		await this.#deps.settings.write(after);
		this.#settings = after;
		if (patch.mode !== undefined) {
			this.#tripped = false;
		}
		const turnedOff = FLAGS.some(
			(flag) => before.flags[flag] && !after.flags[flag],
		);
		await this.#enter(before.mode, after.mode);
		if (after.mode === "active" && before.mode === "active" && turnedOff) {
			// What a capability now off lowered or held goes back at once.
			this.#forget();
			await this.#restoreAll();
		}
		if (governed && !this.#governing()) {
			// Every held start goes through the legacy path at once.
			this.#forget();
		}
		return after;
	}

	/**
	 * Starts or ends a legacy trial window, named `window`: while one runs,
	 * `active` behaves as `observe`, so it forgets and restores what it held
	 * and lowered on the way in, as leaving `active` does.
	 */
	async holdout(window: string | null): Promise<void> {
		const before = this.mode;
		this.#holdout = window;
		if (before === "active" && this.mode !== "active") {
			this.#forget();
			await this.#restoreAll();
		}
	}

	/**
	 * Switches `flags` off and locks them, falling back to `observe` and
	 * restoring every priority and held start, as a trip does, and resolves
	 * once stored. Nothing unlocks them but the user.
	 */
	async lock(flags: readonly Flag[], lock: Omit<Lockout, "at">): Promise<void> {
		await this.#load();
		if (flags.length === 0) {
			return;
		}
		const at = this.#deps.now();
		const before = this.#settings;
		const lockouts = { ...before.lockouts };
		const off = { ...before.flags };
		for (const flag of flags) {
			lockouts[flag] = { ...lock, at };
			off[flag] = false;
		}
		this.#settings = {
			...before,
			mode: before.mode === "active" ? "observe" : before.mode,
			flags: off,
			lockouts,
		};
		await this.#deps.settings
			.write(this.#settings)
			.catch((error: unknown) =>
				this.#deps.log.error(`governor: storing a lock: ${String(error)}`),
			);
		this.#forget();
		await this.#restoreAll();
		this.#deps.log.error(
			`governor: locked ${flags.join(", ")} (${lock.reason}): ${lock.detail}; back to observe`,
		);
		for (const flag of flags) {
			await this.#tell((listener) => listener.locked?.(flag, { ...lock, at }));
		}
	}

	/**
	 * Trips the breaker from outside, as a regression watchdog does: falls
	 * back to `observe`, restores every priority and lets every held start
	 * go. Resolves once done.
	 */
	trip(trigger: BreakerTrigger, reason: string): Promise<BreakerEvent> {
		return this.#trip(trigger, reason);
	}

	/**
	 * Trips the breaker if any tripping regression watchdog has fired while
	 * `active`; non-tripping watchdogs (such as `loop-lag`, which trials judge
	 * against the legacy arm) leave the engine active.
	 */
	async checkWatchdogs(
		verdicts: readonly WatchdogVerdict[],
	): Promise<BreakerEvent | null> {
		if (this.mode !== "active") {
			return null;
		}
		const fired = verdicts.find((each) => each.trips && each.state === "fired");
		if (fired === undefined) {
			return null;
		}
		return this.#trip("watchdog", `${fired.name}: ${fired.detail}`);
	}

	/**
	 * Sets a temporary manual override (`pause` governance, `protect` a
	 * workload from lowering, or `drain` a non-protected workload onto
	 * efficiency cores) for `minutes` (1 to 1440), applying it immediately.
	 */
	async setOverride(override: ManualOverrideInput): Promise<GovernorState> {
		await this.#load();
		const now = this.#deps.now();
		if (
			!Number.isFinite(override.minutes) ||
			override.minutes < 1 ||
			override.minutes > 24 * 60
		) {
			fail("usage", "override duration must be between 1 and 1440 minutes");
		}
		const until = now + Math.round(override.minutes * 60_000);
		const before = this.#settings;
		const beforeMode = this.mode;
		if (override.kind === "pause") {
			this.#settings = {
				...before,
				overrides: { ...before.overrides, pauseUntil: until },
			};
			await this.#deps.settings.write(this.#settings);
			if (beforeMode === "active" && this.mode !== "active") {
				this.#forget();
				await this.#restoreAll();
			}
			this.#recordManual(
				"band",
				null,
				null,
				`Manual override: paused governance for ${duration(until - now)}`,
			);
			return this.state();
		}
		const live = this.#deps.telemetry
			.workloads()
			.find((each) => each.workload.id === override.workloadId);
		if (
			override.kind === "drain" &&
			(live?.workload.class === "protected" ||
				live?.workload.kind === "server" ||
				override.workloadId === "server")
		) {
			fail(
				"usage",
				"protected workloads and the server cannot be moved to efficiency cores",
			);
		}
		const entry: WorkloadOverride = {
			kind: override.kind,
			label: override.label || live?.workload.label || override.workloadId,
			until,
		};
		this.#settings = {
			...before,
			overrides: {
				...before.overrides,
				workloads: {
					...before.overrides.workloads,
					[override.workloadId]: entry,
				},
			},
		};
		await this.#deps.settings.write(this.#settings);
		const workload: Workload = live?.workload ?? {
			id: override.workloadId,
			kind: "conversation",
			class: override.kind === "protect" ? "protected" : "normal",
			label: entry.label,
			task: null,
		};
		if (override.kind === "protect") {
			const lowered = this.#rotation
				.list()
				.find((each) => each.workload.id === override.workloadId);
			if (lowered !== undefined) {
				this.#rotation.restore(override.workloadId, now);
				await this.#deps.actuators?.cpuPriority?.restore(lowered.workload);
			}
			this.#recordManual(
				"restore",
				"cpuPriority",
				workload,
				`Manual override: protected ${entry.label} for ${duration(until - now)}`,
			);
		} else {
			const reason = `Manual override: kept on efficiency cores for ${duration(until - now)}`;
			this.#rotation.lower(workload, now, reason);
			const acted =
				(await this.#deps.actuators?.cpuPriority?.lower(workload)) ?? false;
			this.#recordManual(
				"lower",
				"cpuPriority",
				workload,
				reason,
				acted ? "acted" : "simulated",
			);
		}
		return this.state();
	}

	/** Clears a temporary pause override, one workload override, or all overrides. */
	async clearOverride(
		target: { kind: "pause" } | { workloadId: string } | { all: true },
	): Promise<GovernorState> {
		await this.#load();
		const now = this.#deps.now();
		const before = this.#settings.overrides;
		const workloads = { ...before.workloads };
		let pauseUntil = before.pauseUntil;
		const toRestore: string[] = [];

		if ("all" in target) {
			pauseUntil = null;
			for (const [id, entry] of Object.entries(workloads)) {
				if (entry.kind === "drain") {
					toRestore.push(id);
				}
				delete workloads[id];
			}
		} else if ("kind" in target && target.kind === "pause") {
			pauseUntil = null;
		} else if ("workloadId" in target) {
			const existing = workloads[target.workloadId];
			if (existing?.kind === "drain") {
				toRestore.push(target.workloadId);
			}
			delete workloads[target.workloadId];
		}

		this.#settings = {
			...this.#settings,
			overrides: { pauseUntil, workloads },
		};
		await this.#deps.settings.write(this.#settings);
		for (const id of toRestore) {
			const lowered = this.#rotation
				.list()
				.find((each) => each.workload.id === id);
			if (lowered !== undefined) {
				this.#rotation.restore(id, now);
				await this.#deps.actuators?.cpuPriority?.restore(lowered.workload);
				this.#recordManual(
					"restore",
					"cpuPriority",
					lowered.workload,
					`Manual override cleared: restored ${lowered.workload.label}`,
				);
			}
		}
		return this.state();
	}

	/** Admits one held start immediately as a manual override; returns whether it was held. */
	async admitNow(id: string): Promise<boolean> {
		await this.#load();
		const held = this.#held.find((each) => each.workload.id === id);
		const admitted = this.admission.admit(id);
		if (!admitted && held === undefined) {
			return false;
		}
		this.#held = this.#held.filter((each) => each.workload.id !== id);
		this.#lastStart = this.#deps.now();
		this.#recordManual(
			"admit",
			"admission",
			held?.workload ?? {
				id,
				kind: "conversation",
				class: "normal",
				label: id,
				task: null,
			},
			`Manual override: started ${held?.workload.label ?? id} now`,
			"acted",
		);
		return true;
	}

	/**
	 * Stops one non-protected workload at the user's explicit request, allowed
	 * only while host memory is Critical (one-tap stop for offered workloads).
	 */
	async stopWorkload(id: string): Promise<boolean> {
		await this.#load();
		if (this.#memory.state !== "critical") {
			fail(
				"usage",
				"stopping a workload is only offered while host memory is critical",
			);
		}
		const found = this.#deps.telemetry
			.workloads()
			.find((each) => each.workload.id === id);
		if (found === undefined) {
			return false;
		}
		if (
			found.workload.class === "protected" ||
			found.workload.kind === "server"
		) {
			fail("usage", "protected workloads and the server cannot be stopped");
		}
		const stop = this.#deps.actuators?.memoryControl?.stop;
		if (stop === undefined) {
			fail("uninitialized", "no memory reclamation actuator is wired");
		}
		const stopped = await stop(found.workload);
		this.#recordManual(
			"memory",
			"memoryControl",
			found.workload,
			`Manual stop under critical memory: ${found.workload.label}`,
			stopped ? "acted" : "failed",
		);
		return stopped;
	}

	/** What the page reads. */
	state(): GovernorState {
		const now = this.#deps.now();
		const activeWorkloads: Record<string, WorkloadOverride> = {};
		for (const [id, entry] of Object.entries(
			this.#settings.overrides.workloads,
		)) {
			if (entry.until > now) {
				activeWorkloads[id] = entry;
			}
		}
		return {
			settings: this.#settings,
			ticks: this.#ticks,
			at: this.#lastTickAt,
			cpu: {
				smoothed: this.#smoothed,
				band: this.#cpu.band,
				bandSince: this.#cpu.changedAt,
				overFor: this.#cpu.overFor(this.#lastTickAt ?? 0),
			},
			memory: {
				state: this.#memory.state,
				since: this.#memory.changedAt,
				why: this.#memory.why,
				draining:
					tight(this.#memory.state) &&
					this.mode === "active" &&
					this.flagsOn.includes("memoryControl"),
				reclaimed: [...this.#reclaimedLabels],
				offered: this.#memory.state === "critical" ? this.#offered() : [],
			},
			held: this.#held.map(({ workload, since, reason }) => ({
				id: workload.id,
				label: workload.label,
				since,
				reason,
			})),
			lowered: this.#rotation.list().map(({ workload, since, reason }) => ({
				id: workload.id,
				label: workload.label,
				since,
				reason,
			})),
			overrides: {
				pauseUntil: this.pausedUntil,
				workloads: activeWorkloads,
			},
			lastStart: this.#lastStart,
			mode: this.mode,
			holdout: this.#holdout,
			breaker: {
				tripped: this.#tripped,
				last: this.#events.at(-1) ?? null,
				trips: this.#trips,
			},
			cost: this.#watch.cost / TICK.ms,
		};
	}

	/** The newest decisions, oldest first. */
	decisions(limit = DECISIONS_KEPT): Decision[] {
		return this.#decisions.slice(-limit);
	}

	/** The newest breaker events, oldest first. */
	events(): BreakerEvent[] {
		return [...this.#events];
	}

	/** Waits for decisions and events being written. */
	async flushed(): Promise<void> {
		await this.#writing;
	}

	/**
	 * Runs one tick, as the interval does: one still running makes this
	 * one a miss, and anything it throws trips the breaker.
	 */
	async tick(): Promise<void> {
		if (this.#settings.mode === "off") {
			return;
		}
		if (this.#ticking) {
			if (this.#deciding()) {
				await this.#tripOn(
					this.#watch.missed("the tick before had not finished"),
				);
			}
			return;
		}
		this.#ticking = true;
		const cpu = this.#deps.cpu ?? threadCpu;
		const mark = cpu();
		const trips = this.#trips;
		try {
			await this.#tick();
		} catch (error) {
			if (!this.#deciding()) {
				this.#deps.log.error(
					`governor: tick failed in observe: ${String(error)}`,
				);
			} else {
				const trigger = triggerOf(error);
				await this.#trip(
					trigger,
					trigger === "exception"
						? `a governor tick threw: ${String(error)}`
						: error instanceof Error
							? error.message
							: String(error),
				);
			}
		} finally {
			// A tick that tripped spent its time restoring, which is the
			// breaker's work and not billed to the window after the trip.
			if (this.#trips === trips) {
				this.#watch.spent(cpu() - mark);
			}
			this.#ticking = false;
		}
	}

	async #load(): Promise<void> {
		this.#loaded ??= this.#deps.settings
			.read()
			.then(async (stored) => {
				this.#settings = settingsOf(stored);
				// The page's breaker history outlives a restart.
				const events = (await this.#deps.events?.replay()) ?? [];
				this.#events = events.slice(-EVENTS_KEPT);
			})
			.catch((error: unknown) => {
				this.#deps.log.error(`governor: reading settings: ${String(error)}`);
			});
		await this.#loaded;
	}

	#run(): void {
		this.#interval ??= this.#deps.timer.setInterval(
			() => void this.tick(),
			TICK,
		);
	}

	async #enter(from: Mode, to: Mode): Promise<void> {
		if (to === "off") {
			this.dispose();
			this.#forget();
			await this.#restoreAll();
			return;
		}
		this.#run();
		const deciding = (mode: Mode) => mode === "simulate" || mode === "active";
		if (deciding(from) && !deciding(to)) {
			this.#forget();
		}
		if (from === "active" && to !== "active") {
			await this.#restoreAll();
		}
	}

	/** Drops everything held and lowered, as leaving a deciding mode does. */
	#forget(): number {
		const released = Math.max(this.#held.length, this.admission.release());
		this.#held = [];
		this.#rotation.clear();
		this.#seen = null;
		this.#reclaimed.clear();
		this.#reclaimedLabels = [];
		this.#lastReclaim = null;
		// No KILL still to come once nothing governs memory.
		this.#deps.actuators?.memoryControl?.halt?.();
		return released;
	}

	async #restoreAll(): Promise<Restored | null> {
		try {
			return (await this.#deps.priority?.restoreAll()) ?? null;
		} catch (error) {
			this.#deps.log.error(`governor: restoring priorities: ${String(error)}`);
			return null;
		}
	}

	/** Whether the governor is in a deciding mode (`simulate` or `active`). */
	#deciding(): boolean {
		return this.mode === "simulate" || this.mode === "active";
	}

	async #tick(): Promise<void> {
		const deps = this.#deps;
		const at = deps.now();
		const deciding = this.#deciding();
		const late =
			!deciding || this.#lastTickAt === null
				? null
				: // In active, loop lag is judged by the trials against the legacy
					// arm, not by the breaker: it is how the host runs under load.
					this.#watch.late(at - this.#lastTickAt - TICK.ms, at, {
						trip: this.mode !== "active",
					});
		if (!deciding) {
			this.#watch.reset();
		}
		this.#lastTickAt = at;
		this.#ticks++;
		if (await this.#tripOn(late)) {
			return;
		}
		const sample = deps.telemetry.latest();
		if (sample === null || sample.at === this.#lastSampleAt) {
			if (deciding) {
				await this.#tripOn(
					this.#watch.missed("the telemetry took no new sample", {
						waiting: sample === null,
					}),
				);
			}
			return;
		}
		this.#watch.ran();
		this.#lastSampleAt = sample.at;
		this.#smoothed = sample.smoothed;
		const sampling = deps.telemetry.samples().map((each) => each.cost);
		if (
			deciding &&
			(await this.#tripOn(this.#watch.overCost(sampling, TICK.ms)))
		) {
			return;
		}
		const settings = this.#settings;
		await this.#expireOverrides(sample, at);
		const before = this.#cpu.band;
		const band = this.#cpu.read(sample.smoothed, at, settings.bands);
		const memoryBefore = this.#memory.state;
		const governed = this.#governing();
		const memory = this.#memory.read(
			sample,
			deps.telemetry.trends(),
			settings.cooldowns.memory,
			settings.memory,
		);
		if (this.mode === "observe") {
			return;
		}
		if (band !== before) {
			await this.#decide(sample, {
				kind: "band",
				flag: null,
				workload: null,
				reason: `CPU ${percent(sample.smoothed)} moved from ${before} to ${band}`,
			});
		}
		if (memory !== memoryBefore) {
			await this.#memoryChanged(sample, memoryBefore, memory);
		}
		if (governed && !this.#governing()) {
			// Memory cleared with only `memoryControl` holding: every held start goes.
			this.admission.release();
			this.#held = [];
		}
		if (memory === "critical") {
			await this.#reclaim(sample, at);
		} else {
			this.#reclaimed.clear();
			this.#reclaimedLabels = [];
			this.#lastReclaim = null;
		}
		await this.#admission(sample, at);
		await this.#priority(sample, at);
		await this.#watchStarvation(sample, at);
	}

	/** Trips on `trip` when there is one in a deciding mode, resolving with whether the mode demoted. */
	async #tripOn(trip: Trip | null): Promise<boolean> {
		if (trip === null || !this.#deciding()) {
			return false;
		}
		const before = this.mode;
		await this.#trip(trip.trigger, trip.reason);
		return this.mode !== before;
	}

	async #memoryChanged(
		sample: HostSample,
		from: MemoryState,
		to: MemoryState,
	): Promise<void> {
		const why = this.#memory.why ?? "memory is clear again";
		// The gate itself holds while memory is tight; the decision records it.
		const gated = (actuators: GovernorActuators) =>
			actuators.memoryControl === undefined ? undefined : Promise.resolve(true);
		if (tight(to) && !tight(from)) {
			await this.#decide(sample, {
				kind: "memory",
				flag: "memoryControl",
				workload: null,
				reason: `Memory ${to}: cut admission off and drain at safe boundaries, as ${why}`,
				act: gated,
			});
		}
		if (to === "critical") {
			const offered = this.#offered();
			const leftovers = this.#leftovers();
			await this.#tell((listener) =>
				listener.memoryCritical?.({
					at: sample.at,
					available: sample.memory.available,
					total: sample.memory.total,
					pressure: sample.memory.pressure ?? null,
					swapPerSecond:
						sample.rates === null
							? null
							: sample.rates.swapins + sample.rates.swapouts,
					swapDeltaMb: Math.round(this.#memory.swapGrowth / 2 ** 20),
					reclaimed: leftovers.map(({ label }) => label),
					offered,
				}),
			);
		}
		if (!tight(to) && tight(from)) {
			await this.#decide(sample, {
				kind: "memory",
				flag: "memoryControl",
				workload: null,
				reason: `Memory ${to}: lift the admission cutoff, as ${why}`,
				act: gated,
			});
		}
	}

	/** Ownerless leftovers live now and not yet reclaimed. */
	#leftovers(): Workload[] {
		return this.#deps.telemetry
			.workloads()
			.filter(
				({ workload }) =>
					workload.kind === "leftover" &&
					workload.class !== "protected" &&
					!this.#isProtectedOverride(workload.id) &&
					!this.#reclaimed.has(workload.id),
			)
			.map(({ workload }) => workload);
	}

	/** Largest non-protected workloads offered to the user for one-tap stop under critical memory. */
	#offered(): { id: string; label: string; memory: number }[] {
		return this.#deps.telemetry
			.workloads()
			.filter(
				({ workload }) =>
					workload.kind !== "leftover" &&
					(workload.class === "normal" || workload.class === "background") &&
					!this.#isProtectedOverride(workload.id),
			)
			.sort((one, other) => other.memory - one.memory)
			.slice(0, OFFERED_KEPT)
			.map(({ workload, memory }) => ({
				id: workload.id,
				label: workload.label,
				memory,
			}));
	}

	#isProtectedOverride(id: string, now = this.#deps.now()): boolean {
		const entry = this.#settings.overrides.workloads[id];
		return entry !== undefined && entry.kind === "protect" && entry.until > now;
	}

	#isDrainedOverride(id: string, now = this.#deps.now()): boolean {
		const entry = this.#settings.overrides.workloads[id];
		return entry !== undefined && entry.kind === "drain" && entry.until > now;
	}

	/** Drops expired pause and workload overrides, restoring any expired drain. */
	async #expireOverrides(sample: HostSample, at: number): Promise<void> {
		const current = this.#settings.overrides;
		let changed = false;
		let pauseUntil = current.pauseUntil;
		if (pauseUntil !== null && pauseUntil <= at) {
			pauseUntil = null;
			changed = true;
		}
		const workloads = { ...current.workloads };
		const expiredDrains: string[] = [];
		for (const [id, entry] of Object.entries(workloads)) {
			if (entry.until <= at) {
				if (entry.kind === "drain") {
					expiredDrains.push(id);
				}
				delete workloads[id];
				changed = true;
			}
		}
		if (!changed) {
			return;
		}
		this.#settings = {
			...this.#settings,
			overrides: { pauseUntil, workloads },
		};
		await this.#deps.settings
			.write(this.#settings)
			.catch((error: unknown) =>
				this.#deps.log.error(
					`governor: clearing expired overrides: ${String(error)}`,
				),
			);
		for (const id of expiredDrains) {
			const lowered = this.#rotation
				.list()
				.find((each) => each.workload.id === id);
			if (lowered !== undefined) {
				this.#rotation.restore(id, at);
				await this.#restore(
					sample,
					lowered.workload,
					"Restore: manual efficiency-core override expired",
				);
			}
		}
	}

	#recordManual(
		kind: DecisionKind,
		flag: Flag | null,
		workload: Workload | null,
		reason: string,
		outcome: Decision["outcome"] = "acted",
	): void {
		this.#record({
			at: this.#deps.now(),
			mode: this.#settings.mode === "active" ? "active" : "simulate",
			kind,
			flag,
			workload: workload?.id ?? null,
			label: workload?.label ?? null,
			reason,
			outcome,
			cpu: this.#smoothed ?? 0,
			band: this.#cpu.band,
			memory: this.#memory.state,
		});
	}

	/**
	 * While memory is Critical, stops ownerless leftovers: those live on
	 * entering it, then any new one, one round per `RECLAIM_EVERY`. Nothing
	 * else is ever stopped; the signal offers the rest to the user.
	 */
	async #reclaim(sample: HostSample, at: number): Promise<void> {
		const first = this.#lastReclaim === null;
		if (!first && at - (this.#lastReclaim ?? 0) < RECLAIM_EVERY) {
			return;
		}
		const leftovers = this.#leftovers();
		if (!first && leftovers.length === 0) {
			return;
		}
		this.#lastReclaim = at;
		for (const each of leftovers) {
			this.#reclaimed.add(each.id);
			if (!this.#reclaimedLabels.includes(each.label)) {
				this.#reclaimedLabels.push(each.label);
			}
		}
		await this.#decide(sample, {
			kind: "memory",
			flag: "memoryControl",
			workload: null,
			reason:
				leftovers.length === 0
					? "Memory critical: no ownerless leftovers to stop"
					: `Memory critical: stop ${leftovers.length} ownerless leftover${leftovers.length === 1 ? "" : "s"} to free memory (${leftovers.map(({ label }) => label).join(", ")})`,
			act:
				leftovers.length === 0
					? undefined
					: (actuators) => actuators.memoryControl?.reclaim(leftovers),
		});
	}

	/**
	 * Holds and lets go agent starts, aged ones first, then Normal before
	 * Background, oldest first within each. Governing, the starts are those
	 * waiting at the gate, before they spawn; otherwise they are the agents
	 * it sees appear, judged after the fact for `simulate`'s log.
	 */
	async #admission(sample: HostSample, at: number): Promise<void> {
		const workloads = this.#deps.telemetry.workloads();
		const agents = workloads.filter(
			({ workload }) => workload.kind === "conversation",
		);
		const ids = new Set(agents.map(({ workload }) => workload.id));
		const seen = this.#seen;
		this.#seen = ids;
		const settings = this.#settings;
		const governing = this.#governing();
		const admitFlag: Flag =
			governing && !this.flagsOn.includes("admission")
				? "memoryControl"
				: "admission";
		if (governing) {
			const before = new Map(
				this.#held.map((held) => [held.workload.id, held]),
			);
			this.#held = this.admission.pending().map(({ workload, since }) => ({
				workload,
				since,
				reason: before.get(workload.id)?.reason ?? "",
			}));
		} else {
			this.#held = this.#held.filter(({ workload }) => ids.has(workload.id));
			if (seen === null) {
				// The first tick deciding: what runs already started before it.
				return;
			}
			for (const { workload } of agents) {
				if (!seen.has(workload.id)) {
					this.#held.push({ workload, since: at, reason: "" });
				}
			}
		}
		const aged = (held: Held) =>
			at - held.since >= settings.starvation.admitAfter * 1000;
		const order = (held: Held) =>
			aged(held) ? 0 : held.workload.class === "background" ? 2 : 1;
		const line = [...this.#held].sort(
			(one, other) => order(one) - order(other) || one.since - other.since,
		);
		const still: Held[] = [];
		for (const held of line) {
			const waited = at - held.since;
			const blocked = this.#blocked(sample, at, waited, held.workload);
			if (blocked === null) {
				this.#lastStart = at;
				await this.#decide(sample, {
					kind: "admit",
					flag: admitFlag,
					workload: held.workload,
					reason:
						waited === 0
							? `Start at once: ${this.#room(sample)}`
							: aged(held)
								? `Start after ${duration(waited)} held, by aging, whatever the band`
								: `Start after ${duration(waited)} held: ${this.#room(sample)}`,
					act: (actuators) =>
						governing
							? Promise.resolve(this.admission.admit(held.workload.id))
							: actuators.admission?.admit(held.workload),
				});
				continue;
			}
			if (held.reason !== blocked) {
				held.reason = blocked;
				const memoryHold = blocked.startsWith("memory");
				await this.#decide(sample, {
					kind: "hold",
					flag: memoryHold ? "memoryControl" : "admission",
					workload: held.workload,
					reason: `Hold: ${blocked}`,
					act: (actuators) =>
						governing
							? Promise.resolve(
									this.admission.hold(
										held.workload.id,
										`${GOVERNOR_HOLD}: ${blocked}`,
										memoryHold,
									),
								)
							: actuators.admission?.hold(held.workload),
				});
			}
			still.push(held);
		}
		this.#held = still;
	}

	/** Why a start that has waited `waited` ms cannot go now, or null when it can. */
	#blocked(
		sample: HostSample,
		at: number,
		waited: number,
		workload: Workload,
	): string | null {
		const settings = this.#settings;
		const memory = this.#memoryHolds() ? this.#memory.state : "normal";
		if (memory === "critical") {
			return `memory is critical, as ${this.#memory.why}`;
		}
		if (waited >= settings.starvation.admitAfter * 1000) {
			return null;
		}
		if (memory === "constrained") {
			return `memory is constrained, as ${this.#memory.why}`;
		}
		if (!this.#cpuPaces()) {
			return null;
		}
		const band = this.#cpu.band;
		const cpu = percent(sample.smoothed);
		if (band === "over" || band === "hot") {
			return this.#overCpu(sample.smoothed);
		}
		if (band === "near" && workload.class === "background") {
			return `CPU ${cpu} is near the ${percent(settings.target)} target, and Background starts wait for it to stay under ${percent(settings.bands.near.leave.at)}`;
		}
		const pace =
			band === "near" ? settings.cooldowns.near : settings.cooldowns.green;
		const since = this.#lastStart === null ? Infinity : at - this.#lastStart;
		if (since < pace * 1000) {
			return `one start per ${pace} s while CPU ${cpu} is ${band === "near" ? "near the target" : "under it"}; the last was ${duration(since)} ago`;
		}
		return null;
	}

	#room(sample: HostSample): string {
		return `CPU ${percent(sample.smoothed)} is ${this.#cpu.band === "near" ? "near" : "under"} the ${percent(this.#settings.target)} target, memory ${this.#memory.state}`;
	}

	/**
	 * Explains why CPU is still held in the Over or Hot band, matching the
	 * displayed percentages so hysteresis never claims a lower reading is
	 * above the target.
	 */
	#overCpu(smoothed: number): string {
		const settings = this.#settings;
		const cpu = Math.round(smoothed * 100);
		const target = Math.round(settings.target * 100);
		if (cpu > target) {
			return `CPU ${cpu}% is above the ${target}% target`;
		}
		if (cpu === target) {
			return `CPU ${cpu}% is at the ${target}% target`;
		}
		return `CPU ${cpu}% is still cooling from over the ${target}% target (needs ${percent(settings.bands.over.leave.at)} or under for ${duration(settings.bands.over.leave.for * 1000)})`;
	}

	/** Lowers and restores trees for the CPU law, one action per cooldown. */
	async #priority(sample: HostSample, at: number): Promise<void> {
		const settings = this.#settings;
		const { starvation, cooldowns } = settings;
		const live = new Map(
			this.#deps.telemetry
				.workloads()
				.map((use) => [use.workload.id, use] as const),
		);
		for (const lowered of this.#rotation.list()) {
			if (!live.has(lowered.workload.id)) {
				this.#rotation.restore(lowered.workload.id, at);
				await this.#restore(
					sample,
					lowered.workload,
					"Restore: it ended, so what it left lowered is put back",
				);
				continue;
			}
			if (this.#isProtectedOverride(lowered.workload.id, at)) {
				this.#rotation.restore(lowered.workload.id, at);
				await this.#restore(
					sample,
					lowered.workload,
					"Restore: protected by manual override",
				);
			}
		}
		for (const { lowered, stretch, overStretch } of this.#rotation.due(
			at,
			starvation,
		)) {
			if (this.#isDrainedOverride(lowered.workload.id, at)) {
				continue;
			}
			this.#rotation.rotateOut(lowered.workload.id, at);
			await this.#restore(
				sample,
				lowered.workload,
				overStretch
					? `Restore after ${duration(stretch)} in background QoS, rotating it out so no tree stays lowered`
					: `Restore: it used its ${duration(starvation.lowerBudget * 1000)} in background QoS of the last ${duration(starvation.lowerWindow * 1000)}`,
			);
		}
		for (const [id, entry] of Object.entries(settings.overrides.workloads)) {
			if (entry.kind !== "drain" || entry.until <= at) {
				continue;
			}
			const use = live.get(id);
			if (
				use !== undefined &&
				use.workload.class !== "protected" &&
				use.workload.kind !== "server" &&
				!this.#rotation.list().some((each) => each.workload.id === id)
			) {
				await this.#lower(
					sample,
					use.workload,
					at,
					`Manual override: kept on efficiency cores for ${duration(entry.until - at)}`,
				);
			}
		}
		const cooled =
			(this.#lastPriority === null ||
				at - this.#lastPriority >= cooldowns.priority * 1000) &&
			(this.#lastStart === null ||
				at - this.#lastStart >= cooldowns.start * 1000);
		if (!cooled) {
			return;
		}
		const band = this.#cpu.band;
		if (band === "green") {
			const oldest = this.#rotation
				.list()
				.find((each) => !this.#isDrainedOverride(each.workload.id, at));
			if (oldest !== undefined) {
				this.#rotation.restore(oldest.workload.id, at);
				this.#lastPriority = at;
				await this.#restore(
					sample,
					oldest.workload,
					`Restore: CPU ${percent(sample.smoothed)} is back under ${percent(settings.bands.near.leave.at)}`,
				);
			}
			return;
		}
		if (band !== "over" && band !== "hot") {
			return;
		}
		const eligible = (use: WorkloadUsage) =>
			!this.#isProtectedOverride(use.workload.id, at) &&
			this.#rotation.eligible(use.workload.id, at, starvation) &&
			use.cpu > 0;
		const background = [...live.values()]
			.filter((use) => use.workload.class === "background" && eligible(use))
			.sort((first, second) => second.cpu - first.cpu)[0];
		if (background !== undefined) {
			await this.#lower(
				sample,
				background.workload,
				at,
				`Lower: ${this.#overCpu(sample.smoothed)}, Background work goes first`,
			);
			return;
		}
		if (band !== "hot") {
			return;
		}
		const recent = this.#recentCpu(at);
		const normal = [...live.values()]
			.filter((use) => use.workload.class === "normal" && eligible(use))
			.sort(
				(first, second) =>
					(recent.get(second.workload.id) ?? second.cpu) -
					(recent.get(first.workload.id) ?? first.cpu),
			)[0];
		if (normal !== undefined) {
			const cores = recent.get(normal.workload.id) ?? normal.cpu;
			await this.#lower(
				sample,
				normal.workload,
				at,
				`Lower: CPU ${percent(sample.smoothed)} stayed hot, and this is the largest Normal tree at ${cores.toFixed(1)} cores over 30 s`,
			);
		}
	}

	async #lower(
		sample: HostSample,
		workload: Workload,
		at: number,
		reason: string,
	): Promise<void> {
		this.#rotation.lower(workload, at, reason);
		this.#lastPriority = at;
		await this.#decide(sample, {
			kind: "lower",
			flag: "cpuPriority",
			workload,
			reason,
			act: (actuators) => actuators.cpuPriority?.lower(workload),
		});
	}

	async #restore(
		sample: HostSample,
		workload: Workload,
		reason: string,
	): Promise<void> {
		const outcome = await this.#decide(sample, {
			kind: "restore",
			flag: "cpuPriority",
			workload,
			reason,
			act: (actuators) => actuators.cpuPriority?.restore(workload),
		});
		if (outcome === "failed") {
			throw tripping(
				"restore-unverified",
				`restoring ${workload.label} failed`,
			);
		}
	}

	/** Each workload's mean CPU in cores over the last `LARGEST_OVER`. */
	#recentCpu(at: number): Map<string, number> {
		const sums = new Map<string, number>();
		let count = 0;
		for (const sample of this.#deps.telemetry.samples()) {
			if (at - sample.at > LARGEST_OVER || sample.workloads === null) {
				continue;
			}
			count++;
			for (const use of sample.workloads) {
				sums.set(use.id, (sums.get(use.id) ?? 0) + use.cpu);
			}
		}
		return new Map(
			[...sums].map(([id, sum]) => [id, count === 0 ? 0 : sum / count]),
		);
	}

	/** Trips when a start or a tree waited longer than the design allows. */
	async #watchStarvation(sample: HostSample, at: number): Promise<void> {
		const { starvation } = this.#settings;
		const starved = this.#held.find(
			({ since }) =>
				at - since > starvation.admitAfter * 1000 &&
				sample.smoothed < STARVATION_CPU &&
				this.#memory.state !== "critical",
		);
		if (starved !== undefined) {
			await this.#trip(
				"starvation",
				`${starved.workload.label} was held ${duration(at - starved.since)} while CPU was ${percent(sample.smoothed)}`,
				{
					workload: starved.workload.label,
					class: starved.workload.class,
					heldMs: at - starved.since,
					backgroundMs: null,
					cpuSmoothed: sample.smoothed,
					memoryState: this.#memory.state,
				},
			);
			return;
		}
		const stuck = this.#rotation
			.list()
			.find(
				({ workload, since }) =>
					!this.#isDrainedOverride(workload.id, at) &&
					at - since > starvation.lowerBudget * 1000,
			);
		if (stuck !== undefined) {
			await this.#trip(
				"starvation",
				`${stuck.workload.label} stayed in background QoS ${duration(at - stuck.since)}`,
				{
					workload: stuck.workload.label,
					class: stuck.workload.class,
					heldMs: null,
					backgroundMs: at - stuck.since,
					cpuSmoothed: sample.smoothed,
					memoryState: this.#memory.state,
				},
			);
		}
	}

	/**
	 * Records a decision, carrying it out when `active` has its capability on
	 * and an actuator wired for it, and resolves with its outcome.
	 */
	async #decide(
		sample: HostSample,
		decision: {
			kind: DecisionKind;
			flag: Flag | null;
			workload: Workload | null;
			reason: string;
			act?: (actuators: GovernorActuators) => Promise<boolean> | undefined;
		},
	): Promise<Decision["outcome"]> {
		const settings = this.#settings;
		const mode = this.mode === "active" ? "active" : "simulate";
		let outcome: Decision["outcome"] = "simulated";
		if (
			mode === "active" &&
			decision.flag !== null &&
			settings.flags[decision.flag] &&
			settings.lockouts[decision.flag] === undefined &&
			decision.act !== undefined
		) {
			const acting = decision.act(this.#deps.actuators ?? {});
			outcome =
				acting === undefined
					? "not-connected"
					: (await acting)
						? "acted"
						: "failed";
		}
		this.#record({
			at: this.#lastTickAt ?? this.#deps.now(),
			mode,
			kind: decision.kind,
			flag: decision.flag,
			workload: decision.workload?.id ?? null,
			label: decision.workload?.label ?? null,
			reason: decision.reason,
			outcome,
			cpu: sample.smoothed,
			band: this.#cpu.band,
			memory: this.#memory.state,
		});
		return outcome;
	}

	#record(decision: Decision): void {
		this.#decisions.push(decision);
		if (this.#decisions.length > DECISIONS_KEPT) {
			this.#decisions.splice(0, this.#decisions.length - DECISIONS_KEPT);
		}
		const log = this.#deps.decisions;
		if (log !== null) {
			this.#write(async () => {
				// A segment a day, keeping a week's.
				const first = await log.first();
				if (first !== null && decision.at - first.at >= Duration.days(1).ms) {
					await log.rotate();
					for (const old of (await log.segments()).slice(0, -KEEP_DAYS)) {
						await log.dropSegment(old);
					}
				}
				await log.append(decision);
			}, "decision");
		}
	}

	#write(append: () => Promise<void>, what: string): void {
		this.#writing = this.#writing
			.then(append)
			.catch((error: unknown) =>
				this.#deps.log.error(`governor: writing a ${what}: ${String(error)}`),
			);
	}

	async #trip(
		trigger: BreakerTrigger,
		reason: string,
		starved?: BreakerEvent["starved"],
	): Promise<BreakerEvent> {
		const before = this.#settings;
		const mode = this.mode;
		const flags = mode === "active" ? this.flagsOn : [];
		// Loop lag under heavy host load is what simulate is meant to shadow; record
		// the trip without ending the dry run. Active still fails open to observe.
		const demote = !(trigger === "loop-lag" && mode === "simulate");
		const released = demote ? this.#forget() : 0;
		if (demote) {
			this.#settings = { ...before, mode: "observe" };
			this.#tripped = true;
		}
		this.#trips++;
		this.#run();
		const stored = demote
			? this.#deps.settings
					.write(this.#settings)
					.catch((error: unknown) =>
						this.#deps.log.error(`governor: storing a trip: ${String(error)}`),
					)
			: Promise.resolve();
		const restored = demote ? await this.#restoreAll() : null;
		await stored;
		const event: BreakerEvent = {
			at: this.#deps.now(),
			trigger,
			reason,
			mode,
			flags,
			restored: restored?.restored ?? 0,
			verifyFailures: restored?.failed.length ?? 0,
			released,
			decisionsTail: this.#decisions.slice(-20),
			...(starved === undefined ? {} : { starved }),
		};
		this.#events.push(event);
		if (this.#events.length > EVENTS_KEPT) {
			this.#events.splice(0, this.#events.length - EVENTS_KEPT);
		}
		const log = this.#deps.events;
		if (log !== null) {
			this.#write(() => log.append(event), "breaker event");
		}
		this.#deps.log.error(
			demote
				? `governor: breaker tripped (${trigger}): ${reason}; back to observe, ${event.restored} restored, ${event.verifyFailures} not`
				: `governor: breaker tripped (${trigger}): ${reason}; staying in simulate`,
		);
		const since = event.at - TRIPS_WITHIN;
		const recent = this.#events.filter(
			(each) => each.at > since && each.mode === "active",
		);
		await this.#tell((listener) => listener.tripped?.(event, recent.length));
		const tied = flags.filter(
			(flag) =>
				recent.filter((each) => each.flags.includes(flag)).length >=
				TRIPS_TO_LOCK,
		);
		if (tied.length > 0) {
			await this.lock(tied, {
				reason: "trips",
				detail: `on for ${TRIPS_TO_LOCK} or more breaker trips in 24 h, the last ${trigger}: ${reason}`,
				ids: recent
					.filter((each) => tied.some((flag) => each.flags.includes(flag)))
					.map((each) => new Date(each.at).toISOString()),
			});
		}
		return event;
	}

	/** Tells the listener, never letting what it throws reach the tick. */
	async #tell(
		call: (listener: GovernorListener) => Promise<void> | void,
	): Promise<void> {
		const listener = this.#deps.listener;
		if (listener === undefined) {
			return;
		}
		try {
			await call(listener);
		} catch (error) {
			this.#deps.log.error(
				`governor: telling the health watch: ${String(error)}`,
			);
		}
	}
}

/** Where decisions and breaker events are kept in machine storage. */
export const GOVERNOR_DECISIONS = "governor/decisions.jsonl";
export const GOVERNOR_EVENTS = "governor/events.jsonl";

/** How often the governor ticks. */
export const TICK = Duration.secs(1);
/** Decisions kept in memory for the page. */
export const DECISIONS_KEPT = 500;
/** Days of decisions kept on disk. */
const KEEP_DAYS = 7;
/** Breaker events kept in memory for the page. */
const EVENTS_KEPT = 50;
/** Breaker trips under `active` with a capability on, within `TRIPS_WITHIN`, that lock it. */
export const TRIPS_TO_LOCK = 3;
export const TRIPS_WITHIN = Duration.days(1).ms;
/** Smoothed CPU under which a start held past its aging limit is starvation. */
const STARVATION_CPU = 0.7;
/** CPU per tree is averaged over this long to pick the largest. */
const LARGEST_OVER = 30_000;
/** While memory is Critical, new leftovers are reclaimed at most this often. */
const RECLAIM_EVERY = 30_000;
/** Workloads a memory-critical signal offers the user to stop. */
const OFFERED_KEPT = 5;

/** Memory tight enough that admission is cut off. */
function tight(state: MemoryState): boolean {
	return state === "constrained" || state === "critical";
}

/**
 * The actuators `active` acts through, one per capability; where one is not
 * wired, `active` records its decisions as `"not-connected"`. Each resolves
 * with whether it acted.
 */
export interface GovernorActuators {
	admission?: {
		admit(start: Workload): Promise<boolean>;
		hold(start: Workload): Promise<boolean>;
	};
	cpuPriority?: {
		lower(workload: Workload): Promise<boolean>;
		restore(workload: Workload): Promise<boolean>;
	};
	/**
	 * Memory is held back by the admission gate itself; this lever frees it
	 * by stopping leftovers whose owner has ended.
	 */
	memoryControl?: {
		/** Stops leftovers whose owner has ended; whether it signalled any. */
		reclaim(leftovers: Workload[]): Promise<boolean>;
		/** Stops one non-protected workload at the user's explicit request under Critical memory. */
		stop?(workload: Workload): Promise<boolean>;
		/** Cancels any stop still under way, as the flag going off does. */
		halt?(): void;
	};
}

export interface GovernorDeps {
	telemetry: Pick<HostTelemetry, "latest" | "samples" | "workloads" | "trends">;
	/** What lowered priorities are put back through; null where none can be. */
	priority: { restoreAll(): Promise<Restored> } | null;
	settings: Document<GovernorSettings>;
	/** Where decisions and breaker events are kept; null keeps them in memory only. */
	decisions: Log<Decision> | null;
	events: Log<BreakerEvent> | null;
	actuators?: GovernorActuators;
	/** Told of trips, locks, starvation and critical memory, as the health watch raises them. */
	listener?: GovernorListener;
	timer: Timer;
	now: () => number;
	/**
	 * The CPU in ms the server's thread has used, `threadCpu` by default,
	 * to time the governor's own work by: a tick awaiting a subprocess or a
	 * late event loop uses none, where its wall time would count both.
	 */
	cpu?: () => number;
	log: Logger;
}

/** What the governor tells the health watch, which raises its signals. */
export interface GovernorListener {
	/** A trip, with how many trips under `active` the last 24 h held, this one too. */
	tripped?(event: BreakerEvent, recent: number): Promise<void> | void;
	locked?(flag: Flag, lockout: Lockout): Promise<void> | void;
	memoryCritical?(critical: MemoryCritical): Promise<void> | void;
	/** An exclusive lease ending `inconclusive`, with the first rule it broke. */
	benchmarkInconclusive?(
		inconclusive: BenchmarkInconclusive,
	): Promise<void> | void;
}

/** Memory turning critical, as `governor.memory-critical` carries it. */
export interface MemoryCritical {
	at: number;
	available: number;
	total: number;
	/** The kernel's pressure level, where read. */
	pressure: string | null;
	/** Swap-ins and -outs a second at the time; null where unknown. */
	swapPerSecond: number | null;
	/** How much swap grew over the last 5 minutes, in MB. */
	swapDeltaMb: number;
	/** Ownerless leftovers it stopped, or would. */
	reclaimed: string[];
	/** The largest other workloads, for the user to stop; never stopped by the governor. */
	offered: { id: string; label: string; memory: number }[];
}

/** A start the governor holds, or would. */
interface Held {
	workload: Workload;
	since: number;
	reason: string;
}

/** Input for creating a temporary manual override. */
export type ManualOverrideInput =
	| { kind: "pause"; minutes: number }
	| {
			kind: "protect" | "drain";
			workloadId: string;
			label?: string;
			minutes: number;
	  };

/** What the page reads of the governor. */
export interface GovernorState {
	settings: GovernorSettings;
	/** Ticks run since the server started; none run in `off`. */
	ticks: number;
	at: number | null;
	cpu: {
		smoothed: number | null;
		band: Band;
		bandSince: number | null;
		/** How long smoothed CPU has stayed at the target, in ms. */
		overFor: number;
	};
	memory: {
		state: MemoryState;
		since: number | null;
		why: string | null;
		/** Whether memoryControl is actively cutting off admission and draining. */
		draining: boolean;
		/** Ownerless leftovers reclaimed during the current Critical stretch. */
		reclaimed: string[];
		/** Largest non-protected workloads offered for one-tap stop while Critical. */
		offered: { id: string; label: string; memory: number }[];
	};
	held: { id: string; label: string; since: number; reason: string }[];
	lowered: { id: string; label: string; since: number; reason: string }[];
	/** Active (unexpired) temporary manual overrides. */
	overrides: Overrides;
	lastStart: number | null;
	/** The mode it runs in now: `observe` while a legacy trial window or pause holds `active`. */
	mode: Mode;
	/** The legacy trial window holding it, by id; null otherwise. */
	holdout: string | null;
	breaker: {
		tripped: boolean;
		last: BreakerEvent | null;
		trips: number;
	};
	/** The governor's own CPU per tick, as a share of one core, over the last minute. */
	cost: number;
}

/** An error a tick throws to trip the breaker with `trigger`. */
function tripping(trigger: BreakerTrigger, reason: string): Error {
	return Object.assign(new Error(reason), { trigger });
}

function triggerOf(error: unknown): BreakerTrigger {
	return error instanceof Error && "trigger" in error
		? (error.trigger as BreakerTrigger)
		: "exception";
}
