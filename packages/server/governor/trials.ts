import type { Resource } from "core/disposable";
import type { Logger } from "core/log";
import { Duration, type Timer } from "core/time";
import { z } from "zod";
import type { Document } from "../storage";
import type { MergeFact } from "./merges";
import {
	FLAGS,
	type Flag,
	type GovernorSettings,
	type Lockout,
} from "./settings";
import { type Pair, type Verdict, verdictOf } from "./verdict";
import { type Arm, type BottleneckWindow, median } from "./windows";

/**
 * The rollout health watch: while the governor is `active` with a
 * capability on, it alternates 30 min governor and legacy windows in ABBA
 * blocks (a legacy window holds the governor to `observe`), scores each
 * matched pair, and locks the capabilities under trial on a regression.
 * Its state is in machine storage, so a restart picks the window up again.
 */
export class HealthWatch implements Resource {
	readonly #deps: HealthWatchDeps;
	#state: TrialState = EMPTY_TRIALS;
	#loaded: Promise<void> | null = null;
	#interval: Resource | null = null;
	#checking: Promise<void> = Promise.resolve();

	constructor(deps: HealthWatchDeps) {
		this.#deps = deps;
	}

	async start(): Promise<this> {
		await this.check();
		this.#interval = this.#deps.timer.setInterval(
			() => void this.check(),
			TRIAL_CHECK,
		);
		return this;
	}

	dispose(): void {
		this.#interval?.dispose();
		this.#interval = null;
	}

	/** Pauses or resumes the trials; pausing drops the window under way. */
	async pause(paused: boolean): Promise<HealthState> {
		await this.#load();
		this.#state = { ...this.#state, paused };
		await this.#store();
		await this.check();
		return this.state();
	}

	/** Opens, closes and scores windows as they fall due; one check at a time. */
	check(): Promise<void> {
		this.#checking = this.#checking
			.then(() => this.#check())
			.catch((error: unknown) =>
				this.#deps.log.error(`governor: health watch: ${String(error)}`),
			);
		return this.#checking;
	}

	state(): HealthState {
		const state = this.#state;
		const now = this.#deps.now();
		const idle = this.#idle();
		const paired = state.windows.filter((each) => each.pairedWith !== null);
		const unmatched = state.windows.filter((each) => each.unmatched !== null);
		const verdict =
			[...state.verdicts]
				.reverse()
				.find((each) => same(each.flags, state.flags)) ?? null;
		return {
			running: idle === null,
			idle,
			paused: state.paused,
			flags: state.flags,
			pattern: state.ahead ? "thinned" : "abba",
			current:
				state.current === null
					? null
					: { ...state.current, msLeft: Math.max(0, state.current.end - now) },
			windows: state.windows,
			pairs: { matched: paired.length / 2, unmatched: unmatched.length },
			dropped: state.dropped,
			verdict: verdict?.pairs === 0 ? null : verdict,
			verdicts: state.verdicts,
			lockouts: this.#deps.governor.settings.lockouts,
		};
	}

	/** Why no windows run now, or null when they do. */
	#idle(): string | null {
		const { governor } = this.#deps;
		if (this.#state.paused) {
			return "trials are paused";
		}
		if (governor.hasActiveOverride?.()) {
			return "a manual override is active";
		}
		if (governor.settings.mode !== "active") {
			return `the governor is in ${governor.settings.mode}`;
		}
		if (governor.flagsOn.length === 0) {
			return "no capability is on";
		}
		return null;
	}

	async #check(): Promise<void> {
		await this.#load();
		const now = this.#deps.now();
		const { governor } = this.#deps;
		const flags = governor.flagsOn;
		if (this.#idle() !== null) {
			await this.#drop();
			return;
		}
		if (!same(flags, this.#state.flags)) {
			// A new set of capabilities is a new experiment.
			await this.#drop();
			this.#state = {
				...this.#state,
				flags,
				slot: 0,
				ahead: false,
				windows: [],
			};
		}
		const current = this.#state.current;
		if (current !== null && now >= current.end) {
			if (now - current.end > LATE_CLOSE.ms) {
				await this.#drop();
			} else {
				await this.#close(current);
				if (this.#idle() !== null) {
					await this.#store();
					return;
				}
			}
		}
		if (this.#state.current === null) {
			this.#open(now);
		}
		await governor.holdout(
			this.#state.current?.arm === "legacy" ? this.#state.current.id : null,
		);
		await this.#store();
	}

	#open(now: number): void {
		const state = this.#state;
		const pattern = state.ahead ? THINNED : ABBA;
		const arm = pattern[state.slot % pattern.length] ?? "governor";
		this.#state = {
			...state,
			current: {
				id: `${new Date(now).toISOString()}-${arm}`,
				arm,
				start: now,
				end: now + TRIAL_WINDOW.ms,
			},
		};
	}

	/** Drops the window under way, unscored, and lets the governor go. */
	async #drop(): Promise<void> {
		if (this.#state.current !== null) {
			this.#state = {
				...this.#state,
				current: null,
				dropped: this.#state.dropped + 1,
			};
			await this.#store();
		}
		await this.#deps.governor.holdout(null);
	}

	async #close(window: OpenWindow): Promise<void> {
		const numbers = await this.#deps.numbers(window.start, window.end);
		const state = this.#state;
		const before = state.windows.at(-1);
		const closed: ClosedWindow = {
			...window,
			flags: state.flags,
			numbers,
			pairedWith: null,
			unmatched: null,
		};
		const windows = [...state.windows];
		if (
			before !== undefined &&
			before.pairedWith === null &&
			before.arm !== window.arm &&
			before.end === window.start
		) {
			const why = unmatchedWhy(before.numbers, numbers);
			if (why === null) {
				closed.pairedWith = before.id;
				windows[windows.length - 1] = { ...before, pairedWith: window.id };
			} else {
				closed.unmatched = why;
			}
		}
		windows.push(closed);
		const pattern = state.ahead ? THINNED : ABBA;
		this.#state = {
			...state,
			current: null,
			slot: (state.slot + 1) % pattern.length,
			windows: windows.slice(-WINDOWS_KEPT),
		};
		if (closed.pairedWith !== null) {
			await this.#judge(windows);
		}
	}

	async #judge(windows: readonly ClosedWindow[]): Promise<void> {
		const pairs = pairsOf(windows);
		const verdict = verdictOf(pairs);
		const previous = this.#state.verdicts.at(-1);
		const record = recordOf(
			verdict,
			this.#deps.now(),
			this.#state.flags,
			pairs.flatMap((pair) => pair.windowIds),
		);
		this.#state = {
			...this.#state,
			verdicts: [...this.#state.verdicts, record].slice(-VERDICTS_KEPT),
		};
		if (verdict.call === "not-worse" && !this.#state.ahead) {
			// Thin from the next block on.
			this.#state = { ...this.#state, ahead: true, slot: 0 };
		}
		const changed =
			verdict.call !== "too-early" &&
			(previous === undefined ||
				previous.call !== verdict.call ||
				!same(previous.flags, record.flags));
		if (changed) {
			await this.#store();
			try {
				await this.#deps.judged?.(record);
			} catch (error) {
				this.#deps.log.error(`governor: raising a verdict: ${String(error)}`);
			}
		}
		if (verdict.call !== "regressed") {
			return;
		}
		await this.#store();
		try {
			await this.#deps.regressed?.(record);
		} catch (error) {
			this.#deps.log.error(`governor: raising a regression: ${String(error)}`);
		}
		await this.#deps.governor.holdout(null);
		await this.#deps.governor.lock(this.#state.flags, {
			reason: "regressed",
			detail: verdict.reason,
			ids: record.windowIds,
		});
		// The locked flags are off: the next check finds nothing on trial.
		this.#state = { ...this.#state, windows: [], slot: 0, ahead: false };
	}

	async #load(): Promise<void> {
		this.#loaded ??= this.#deps.trials
			.read()
			.then((stored) => {
				const parsed = TrialState.safeParse(stored);
				this.#state = parsed.success ? parsed.data : EMPTY_TRIALS;
			})
			.catch((error: unknown) => {
				this.#deps.log.error(`governor: reading trials: ${String(error)}`);
			});
		await this.#loaded;
	}

	async #store(): Promise<void> {
		await this.#deps.trials
			.write(this.#state)
			.catch((error: unknown) =>
				this.#deps.log.error(`governor: storing trials: ${String(error)}`),
			);
	}
}

/** How long each trial window runs. */
export const TRIAL_WINDOW = Duration.mins(30);
/** How often the watch checks whether a window is due. */
export const TRIAL_CHECK = Duration.mins(1);
/** ABBA blocks, so neither arm always gets the same hours. */
export const ABBA: readonly Arm[] = [
	"governor",
	"legacy",
	"legacy",
	"governor",
];
/** Once ahead, one legacy window in four, to keep catching drift. */
export const THINNED: readonly Arm[] = [
	"governor",
	"governor",
	"governor",
	"legacy",
];
/** A pair counts only when both windows had a busy machine at least this share of their length. */
export const BUSY_SHARE = 0.5;
/** And their demand was within this share of each other. */
export const DEMAND_WITHIN = 0.25;
/** A window the server was down at the end of, by more than this, is dropped rather than scored. */
export const LATE_CLOSE = Duration.mins(5);
/** Closed windows and verdicts kept. */
export const WINDOWS_KEPT = 48;
export const VERDICTS_KEPT = 100;

/** Where the health watch keeps its trials, in machine storage. */
export const GOVERNOR_TRIALS = "governor/trials.json";

const Numbers = z.object({
	merges: z.number(),
	hours: z.number(),
	lagP99Ms: z.number().nullable(),
	checkMedianMs: z.number().nullable(),
	cpuWaitPerMerge: z.number().nullable(),
	/** Wall seconds sampled, and of those with a busy machine. */
	seconds: z.number(),
	busySeconds: z.number(),
	/** Mean work that wanted to run. */
	demand: z.number(),
});
export type WindowNumbers = z.infer<typeof Numbers>;

const Arms = z.enum(["governor", "legacy"]);

const OpenWindow = z.object({
	id: z.string(),
	arm: Arms,
	/** As epoch ms. */
	start: z.number(),
	end: z.number(),
});
export type OpenWindow = z.infer<typeof OpenWindow>;

const ClosedWindow = OpenWindow.extend({
	flags: z.array(z.enum(FLAGS)),
	numbers: Numbers,
	/** The window it was paired with, if any. */
	pairedWith: z.string().nullable(),
	/** Why it was not matched with the window before, when it was not. */
	unmatched: z.string().nullable(),
});
export type ClosedWindow = z.infer<typeof ClosedWindow>;

const VerdictRecord = z.object({
	at: z.number(),
	flags: z.array(z.enum(FLAGS)),
	call: z.enum(["too-early", "not-worse", "regressed"]),
	rule: z.enum(["merges", "lag"]).nullable(),
	pairs: z.number(),
	merges: z.object({ governor: z.number(), legacy: z.number() }),
	medianDiff: z.number().nullable(),
	p: z.number().nullable(),
	lagWorse: z.number(),
	lagP99: z.object({
		governor: z.number().nullable(),
		legacy: z.number().nullable(),
	}),
	reason: z.string(),
	windowIds: z.array(z.string()),
});
export type VerdictRecord = z.infer<typeof VerdictRecord>;

export const TrialState = z.object({
	version: z.literal(1),
	/** The user paused trials: no windows run. */
	paused: z.boolean(),
	/** The capabilities under trial; a change starts the trials over. */
	flags: z.array(z.enum(FLAGS)),
	/** The slot in the pattern the next window takes. */
	slot: z.number(),
	/** After a not-worse verdict, one legacy window in four. */
	ahead: z.boolean(),
	current: OpenWindow.nullable(),
	/** Closed windows of this flag set, oldest first. */
	windows: z.array(ClosedWindow),
	/** Windows dropped half-run: a pause, a trip, a mode or flag change. */
	dropped: z.number(),
	verdicts: z.array(VerdictRecord),
});
export type TrialState = z.infer<typeof TrialState>;

export const EMPTY_TRIALS: TrialState = {
	version: 1,
	paused: false,
	flags: [],
	slot: 0,
	ahead: false,
	current: null,
	windows: [],
	dropped: 0,
	verdicts: [],
};

/** What the trials need of the governor. */
export interface TrialGovernor {
	readonly settings: GovernorSettings;
	readonly flagsOn: Flag[];
	hasActiveOverride?(): boolean;
	holdout(window: string | null): Promise<void>;
	lock(flags: readonly Flag[], lock: Omit<Lockout, "at">): Promise<void>;
}

export interface HealthWatchDeps {
	governor: TrialGovernor;
	/** The scored numbers of `[start, end)`. */
	numbers: (start: number, end: number) => Promise<WindowNumbers>;
	trials: Document<TrialState>;
	/** Told of a regression verdict before the flags lock. */
	regressed?: (verdict: VerdictRecord) => Promise<void> | void;
	/**
	 * Told when the call for the capabilities on trial changes from what it
	 * was (first "not worse" or "regressed" after "too early"), before a
	 * regression locks them.
	 */
	judged?: (verdict: VerdictRecord) => Promise<void> | void;
	timer: Timer;
	now: () => number;
	log: Logger;
}

/** What the page reads of the trials. */
export interface HealthState {
	/** Windows are running now. */
	running: boolean;
	/** Why they are not, in plain words; null while running. */
	idle: string | null;
	paused: boolean;
	flags: Flag[];
	pattern: "abba" | "thinned";
	current: (OpenWindow & { msLeft: number }) | null;
	windows: ClosedWindow[];
	pairs: { matched: number; unmatched: number };
	dropped: number;
	/** The newest verdict for this flag set; null before any pair. */
	verdict: VerdictRecord | null;
	verdicts: VerdictRecord[];
	lockouts: GovernorSettings["lockouts"];
}

/** Each governor window and the legacy one matched with it, oldest first. */
export function pairsOf(windows: readonly ClosedWindow[]): Pair[] {
	const byId = new Map(windows.map((each) => [each.id, each]));
	const pairs: Pair[] = [];
	for (const window of windows) {
		const other =
			window.pairedWith === null ? undefined : byId.get(window.pairedWith);
		// Each pair once, at its later window.
		if (other === undefined || other.start > window.start) {
			continue;
		}
		const [governor, legacy] =
			window.arm === "governor" ? [window, other] : [other, window];
		pairs.push({
			governor: governor.numbers,
			legacy: legacy.numbers,
			windowIds: [governor.id, legacy.id],
		});
	}
	return pairs;
}

/** Why two adjacent windows are no pair, or null when they match. */
export function unmatchedWhy(
	one: WindowNumbers,
	other: WindowNumbers,
): string | null {
	for (const [name, numbers] of [
		["the first", one],
		["the second", other],
	] as const) {
		if (
			numbers.seconds === 0 ||
			numbers.busySeconds < BUSY_SHARE * numbers.seconds
		) {
			return `${name} window had 2 or more tasks running for under half its length`;
		}
	}
	const high = Math.max(one.demand, other.demand);
	if (high > 0 && Math.abs(one.demand - other.demand) > DEMAND_WITHIN * high) {
		return `demand differed by more than ${Math.round(DEMAND_WITHIN * 100)}% (${one.demand.toFixed(1)} against ${other.demand.toFixed(1)})`;
	}
	return null;
}

/**
 * `[start, end)` scored from the bottleneck windows whose middle falls in
 * it and the merges that landed in it.
 */
export function numbersOf(
	windows: readonly BottleneckWindow[],
	merges: readonly MergeFact[],
	start: number,
	end: number,
): WindowNumbers {
	const inside = windows.filter((window) => {
		const middle = (Date.parse(window.start) + Date.parse(window.end)) / 2;
		return middle >= start && middle < end;
	});
	const seconds = sum(inside.map((each) => each.seconds));
	const weighted = (of: (window: BottleneckWindow) => number) =>
		seconds === 0
			? 0
			: sum(inside.map((each) => of(each) * each.seconds)) / seconds;
	const landed = merges.filter(
		(merge) => merge.landed && merge.at >= start && merge.at < end,
	);
	const cpuSeconds = sum(inside.map((each) => each.attributed.cpu ?? 0));
	return {
		merges: landed.length,
		hours: (end - start) / Duration.hrs(1).ms,
		lagP99Ms: seconds === 0 ? null : weighted((each) => each.lag.p99Ms),
		checkMedianMs: median(
			landed.flatMap((merge) =>
				merge.checkMs === null ? [] : [merge.checkMs],
			),
		),
		cpuWaitPerMerge: landed.length === 0 ? null : cpuSeconds / landed.length,
		seconds,
		busySeconds: sum(inside.map((each) => each.busySeconds)),
		demand: weighted((each) => each.queue.wanted.mean),
	};
}

function recordOf(
	verdict: Verdict,
	at: number,
	flags: Flag[],
	windowIds: string[],
): VerdictRecord {
	return {
		at,
		flags,
		call: verdict.call,
		rule: verdict.rule,
		pairs: verdict.pairs,
		merges: verdict.merges,
		medianDiff: verdict.medianDiff,
		p: verdict.p,
		lagWorse: verdict.lagWorse,
		lagP99: verdict.lagP99,
		reason: verdict.reason,
		windowIds,
	};
}

function same(one: readonly string[], other: readonly string[]): boolean {
	return (
		one.length === other.length && one.every((each, at) => each === other[at])
	);
}

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}
