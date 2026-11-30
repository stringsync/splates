import { z } from "zod";

/**
 * The bands around `target`, spaced as the design spaces them around 85%:
 * Near entering 10 points under it and leaving 15 under, Over leaving 7
 * under, Hot 10 over (at most 99%) and leaving 7 under that.
 */
export function bandsFor(target: number): Bands {
	const hot = Math.min(0.99, target + 0.1);
	return {
		near: {
			enter: { at: round(target - 0.1), for: 30 },
			leave: { at: round(target - 0.15), for: 60 },
		},
		over: {
			enter: { at: round(target), for: 30 },
			leave: { at: round(target - 0.07), for: 60 },
		},
		hot: {
			enter: { at: round(hot), for: 20 },
			leave: { at: round(hot - 0.07), for: 30 },
		},
	};
}

/**
 * `current` with `patch` laid over it. A new target moves the bands with it,
 * keeping their spacing; the cooldowns and starvation limits stay. A locked
 * flag stays off unless the same patch unlocks it. `resetDefaults` restores
 * the CPU target, bands, and memory guardrails to their defaults before any
 * other fields in the same patch apply.
 */
export function patched(
	current: GovernorSettings,
	patch: SettingsPatch,
): GovernorSettings {
	const lockouts = { ...current.lockouts };
	for (const flag of patch.unlock ?? []) {
		delete lockouts[flag];
	}
	const flags = { ...current.flags };
	for (const flag of FLAGS) {
		const value = patch.flags?.[flag];
		if (value !== undefined) {
			flags[flag] = value && lockouts[flag] === undefined;
		}
	}
	const baseTarget = patch.resetDefaults
		? DEFAULT_SETTINGS.target
		: current.target;
	const target = patch.target ?? baseTarget;
	const baseMemory = patch.resetDefaults
		? DEFAULT_MEMORY_GUARDRAILS
		: current.memory;
	const memory: MemoryGuardrails =
		patch.memory === undefined
			? baseMemory
			: {
					watchAvailable:
						patch.memory.watchAvailable ?? baseMemory.watchAvailable,
					constrainedAvailable:
						patch.memory.constrainedAvailable ??
						baseMemory.constrainedAvailable,
					criticalAvailable:
						patch.memory.criticalAvailable ?? baseMemory.criticalAvailable,
				};
	return {
		...current,
		mode: patch.mode ?? current.mode,
		flags,
		lockouts,
		target,
		bands:
			target === current.target && !patch.resetDefaults
				? current.bands
				: bandsFor(target),
		memory,
	};
}

/** What is stored, or the defaults where nothing or something unreadable is. */
export function settingsOf(stored: unknown): GovernorSettings {
	const parsed = GovernorSettings.safeParse(stored);
	return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

/**
 * Whether `flag` is actively governing right now: effective `mode` is `active`
 * (not paused, tripped, or in a legacy trial holdout), the flag is turned on,
 * and it is not locked out by the health watch.
 */
export function flagActive(
	state: {
		mode: Mode;
		settings: Pick<GovernorSettings, "flags" | "lockouts">;
	},
	flag: Flag,
): boolean {
	return (
		state.mode === "active" &&
		state.settings.flags[flag] === true &&
		state.settings.lockouts[flag] === undefined
	);
}

/** Where the governor's settings are kept in machine storage. */
export const GOVERNOR_SETTINGS = "governor.json";

/**
 * What the governor does: `off` runs no tick at all, `observe` reads and
 * never decides, `simulate` decides and only logs, and `active` acts
 * through the capabilities that are on.
 */
export const MODES = ["off", "observe", "simulate", "active"] as const;
export type Mode = (typeof MODES)[number];

/** The capabilities `active` acts through, each off until the user turns it on. */
export const FLAGS = [
	"admission",
	"cpuPriority",
	"memoryControl",
	"exclusiveBenchmarks",
	"skipBusyApprovals",
] as const;
export type Flag = (typeof FLAGS)[number];

/** The CPU target's range on the page's stepper. */
export const TARGET_RANGE = { min: 0.6, max: 0.95 } as const;

/** Safe bounds for the memory-pressure available-RAM guardrails. */
export const MEMORY_GUARDRAIL_BOUNDS = {
	watchAvailable: { min: 0.12, max: 0.4 },
	constrainedAvailable: { min: 0.06, max: 0.25 },
	criticalAvailable: { min: 0.02, max: 0.15 },
} as const;

/** Preset durations (minutes) for temporary manual overrides. */
export const OVERRIDE_MINUTES = [15, 60, 240] as const;

/** Available-memory share thresholds for Watch, Constrained, and Critical. */
export const MemoryGuardrails = z
	.object({
		watchAvailable: z
			.number()
			.min(MEMORY_GUARDRAIL_BOUNDS.watchAvailable.min)
			.max(MEMORY_GUARDRAIL_BOUNDS.watchAvailable.max),
		constrainedAvailable: z
			.number()
			.min(MEMORY_GUARDRAIL_BOUNDS.constrainedAvailable.min)
			.max(MEMORY_GUARDRAIL_BOUNDS.constrainedAvailable.max),
		criticalAvailable: z
			.number()
			.min(MEMORY_GUARDRAIL_BOUNDS.criticalAvailable.min)
			.max(MEMORY_GUARDRAIL_BOUNDS.criticalAvailable.max),
	})
	.refine(
		(value) =>
			value.criticalAvailable < value.constrainedAvailable &&
			value.constrainedAvailable < value.watchAvailable,
		{
			message:
				"memory guardrails must stay ordered: critical < constrained < watch",
		},
	);
export type MemoryGuardrails = z.infer<typeof MemoryGuardrails>;

export const DEFAULT_MEMORY_GUARDRAILS: MemoryGuardrails = {
	watchAvailable: 0.2,
	constrainedAvailable: 0.1,
	criticalAvailable: 0.05,
};

/** One temporary per-workload manual override, active until `until` (epoch ms). */
export const WorkloadOverride = z.object({
	kind: z.enum(["protect", "drain"]),
	label: z.string(),
	until: z.number(),
});
export type WorkloadOverride = z.infer<typeof WorkloadOverride>;

/** Active temporary manual overrides stored in `governor.json`. */
export const Overrides = z.object({
	/** Temporarily holds `active` to `observe` until this epoch ms; null when not paused. */
	pauseUntil: z.number().nullable().default(null),
	/** Per-workload protect or efficiency-core drain overrides, keyed by workload id. */
	workloads: z.record(z.string(), WorkloadOverride).default({}),
});
export type Overrides = z.infer<typeof Overrides>;

export const EMPTY_OVERRIDES: Overrides = {
	pauseUntil: null,
	workloads: {},
};

const Seconds = z.number().nonnegative().finite();

/** One band's way in and out: a share held for a time. */
const Edge = z.object({ at: z.number().min(0).max(1), for: Seconds });

/**
 * The CPU control law's thresholds, as the design sets them: shares of all
 * cores and seconds. `over.enter.at` is the target; the others keep their
 * distance from it when only the target changes.
 */
export const Bands = z.object({
	/**
	 * Green to Near and back. Settings saved before Near had hysteresis hold
	 * a bare share: it is read as that line entering and one 5 points under it
	 * leaving, so the rest of what was saved still loads.
	 */
	near: z.preprocess(
		(value) =>
			typeof value === "number"
				? {
						enter: { at: value, for: 30 },
						leave: { at: round(Math.max(0, value - 0.05)), for: 60 },
					}
				: value,
		z.object({ enter: Edge, leave: Edge }),
	),
	over: z.object({ enter: Edge, leave: Edge }),
	hot: z.object({ enter: Edge, leave: Edge }),
});
export type Bands = z.infer<typeof Bands>;

/** The pauses between actions, so each one's effect is seen before the next. */
export const Cooldowns = z.object({
	/** Between two priority actions. */
	priority: Seconds,
	/** After any start, before the next priority action. */
	start: Seconds,
	/** Between starts while Green. */
	green: Seconds,
	/** Between starts while Near. */
	near: Seconds,
	/** How long a memory state must stay clear before stepping down one. */
	memory: Seconds,
});
export type Cooldowns = z.infer<typeof Cooldowns>;

/** How long anything may wait or stay lowered before it is let go. */
export const Starvation = z.object({
	/** A held start is admitted after this whatever the band, unless memory is Critical. */
	admitAfter: Seconds,
	/** A tree stays lowered at most this long at a stretch, then rotates out. */
	lowerStretch: Seconds,
	/** And at most `lowerBudget` of any `lowerWindow`. */
	lowerBudget: Seconds,
	lowerWindow: Seconds,
});
export type Starvation = z.infer<typeof Starvation>;

/** Why a capability is locked off, and since when. */
export const Lockout = z.object({
	/** As epoch ms. */
	at: z.number(),
	/** It lost its trials, or it was on for 3 breaker trips in 24 h. */
	reason: z.enum(["regressed", "trips"]),
	/** The rule and its numbers, in plain words. */
	detail: z.string(),
	/** The trial windows or the breaker trips (by time) behind it. */
	ids: z.array(z.string()),
});
export type Lockout = z.infer<typeof Lockout>;

export const Lockouts = z.object(
	Object.fromEntries(FLAGS.map((flag) => [flag, Lockout.optional()])) as Record<
		Flag,
		z.ZodOptional<typeof Lockout>
	>,
);
export type Lockouts = z.infer<typeof Lockouts>;

export const GovernorSettings = z.object({
	mode: z.enum(MODES),
	flags: z.object(
		Object.fromEntries(FLAGS.map((flag) => [flag, z.boolean()])) as Record<
			Flag,
			z.ZodBoolean
		>,
	),
	/** The sustained CPU share to keep under, 0.85 by default. */
	target: z.number().min(TARGET_RANGE.min).max(TARGET_RANGE.max),
	bands: Bands,
	cooldowns: Cooldowns,
	starvation: Starvation,
	/**
	 * The capabilities the health watch switched off and locked, by flag. A
	 * locked flag stays off, whatever is asked, until the user unlocks it.
	 */
	lockouts: Lockouts.default({}),
	/** Available-memory guardrails for Watch, Constrained, and Critical. */
	memory: MemoryGuardrails.default(DEFAULT_MEMORY_GUARDRAILS),
	/** Temporary manual overrides (pause governance, protect/drain workloads). */
	overrides: Overrides.default(EMPTY_OVERRIDES),
});
export type GovernorSettings = z.infer<typeof GovernorSettings>;

/** The design's numbers (`designs/resource-governor.md`, CPU control law). */
export const DEFAULT_SETTINGS: GovernorSettings = {
	mode: "observe",
	flags: {
		admission: false,
		cpuPriority: false,
		memoryControl: false,
		exclusiveBenchmarks: false,
		skipBusyApprovals: false,
	},
	target: 0.85,
	bands: bandsFor(0.85),
	cooldowns: {
		priority: 20,
		start: 30,
		green: 10,
		near: 30,
		memory: 120,
	},
	starvation: {
		admitAfter: 20 * 60,
		lowerStretch: 10 * 60,
		lowerBudget: 15 * 60,
		lowerWindow: 30 * 60,
	},
	lockouts: {},
	memory: DEFAULT_MEMORY_GUARDRAILS,
	overrides: EMPTY_OVERRIDES,
};

/** What a settings update may change: a mode, any flags, a target, memory guardrails, reset, or locks to clear. */
export const SettingsPatch = z
	.object({
		mode: z.enum(MODES),
		flags: z.object(
			Object.fromEntries(
				FLAGS.map((flag) => [flag, z.boolean().optional()]),
			) as Record<Flag, z.ZodOptional<z.ZodBoolean>>,
		),
		target: z.number().min(TARGET_RANGE.min).max(TARGET_RANGE.max),
		memory: z
			.object({
				watchAvailable: z
					.number()
					.min(MEMORY_GUARDRAIL_BOUNDS.watchAvailable.min)
					.max(MEMORY_GUARDRAIL_BOUNDS.watchAvailable.max),
				constrainedAvailable: z
					.number()
					.min(MEMORY_GUARDRAIL_BOUNDS.constrainedAvailable.min)
					.max(MEMORY_GUARDRAIL_BOUNDS.constrainedAvailable.max),
				criticalAvailable: z
					.number()
					.min(MEMORY_GUARDRAIL_BOUNDS.criticalAvailable.min)
					.max(MEMORY_GUARDRAIL_BOUNDS.criticalAvailable.max),
			})
			.partial(),
		/** Resets CPU target, bands, and memory guardrails to defaults. */
		resetDefaults: z.boolean(),
		/** Locked capabilities to unlock; each stays off until turned on. */
		unlock: z.array(z.enum(FLAGS)),
	})
	.partial()
	.strict();
export type SettingsPatch = z.infer<typeof SettingsPatch>;

function round(share: number): number {
	return Math.round(share * 1000) / 1000;
}
