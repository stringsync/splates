import type { Logger } from "core/log";
import { Duration } from "core/time";
import { z } from "zod";
import type { Document } from "../storage";
import type { BreakerEvent } from "./decisions";
import type { GovernorListener, MemoryCritical } from "./engine";
import type { BenchmarkInconclusive } from "./leases";
import type { Flag, Lockout } from "./settings";
import type { VerdictRecord } from "./trials";

/** One raise per signal and capability set in this long; later ones are counted into the next. */
export const SIGNAL_COOLDOWN = Duration.hrs(6);
/** The triage agent is woken at most `TRIAGE_PER_DAY` times in any 24 h. */
export const TRIAGE_PER_DAY = 2;
/** Trips under `active` in 24 h, this one too, that count as repeated and wake triage. */
export const REPEATED_TRIPS = 2;
/** Decisions a `governor.tripped` payload carries. */
export const DECISIONS_TAIL = 20;

/**
 * The subscription that wakes the triage agent, set once in each project
 * that carries the `governor-triage` skill (at `skill`, from its root), so
 * one incident wakes one agent. The person may pause, edit or remove it.
 */
export const TRIAGE_SUBSCRIPTION = {
	key: "governor-triage",
	name: "Governor triage",
	signal: "governor.triage",
	skills: [
		".claude/skills/governor-triage/SKILL.md",
		".agents/skills/governor-triage/SKILL.md",
	],
	prompt:
		"Triage the governor incident in this signal's payload with the governor-triage skill: read the evidence, change no mode, flag, lock or code, and end with its report and the queue permission card.",
} as const;

/** Where the governor's raises are remembered, in machine storage. */
export const GOVERNOR_SIGNALS = "governor/signals.json";

export const SignalsKept = z.object({
	/** When each `(signal, flags)` key last went out, as epoch ms. */
	last: z.record(z.string(), z.number()),
	/** Raises held back by the cooldown since each key last went out. */
	suppressed: z.record(z.string(), z.number()),
	/** When `governor.triage` went out, as epoch ms, the last day's. */
	triage: z.array(z.number()),
});
export type SignalsKept = z.infer<typeof SignalsKept>;

export interface HealthSignalsDeps {
	/** Raises `name` with `payload`, waking its waits and subscriptions. */
	raise: (name: string, payload: unknown) => Promise<void>;
	kept: Document<SignalsKept>;
	now: () => number;
	log: Logger;
}

/**
 * Turns what the governor and its health watch report into `governor.*`
 * signals: one raise per signal and capability set every 6 h, later ones
 * counted into the next as `suppressed`, and `governor.triage`, which the
 * triage agent subscribes to, raised for a regression, a lock or repeated
 * trips at most twice a day.
 */
export class HealthSignals implements GovernorListener {
	readonly #deps: HealthSignalsDeps;
	#kept: SignalsKept | null = null;
	#raising: Promise<unknown> = Promise.resolve();

	constructor(deps: HealthSignalsDeps) {
		this.#deps = deps;
	}

	tripped(event: BreakerEvent, recent: number): Promise<void> {
		return this.#serial(async () => {
			const payload = {
				trigger: event.trigger,
				reason: event.reason,
				mode: event.mode,
				flags: event.flags,
				at: event.at,
				restored: event.restored,
				verifyFailures: event.verifyFailures,
				released: event.released,
				decisionsTail: event.decisionsTail.slice(-DECISIONS_TAIL),
				tripsIn24h: recent,
			};
			const sent = await this.#raise("governor.tripped", event.flags, payload);
			if (event.starved !== undefined) {
				await this.#raise("governor.starved", event.flags, {
					...event.starved,
					at: event.at,
					flags: event.flags,
				});
			}
			if (
				sent !== null &&
				event.mode === "active" &&
				recent >= REPEATED_TRIPS
			) {
				await this.#triage("governor.tripped", sent);
			}
		});
	}

	locked(flag: Flag, lockout: Lockout): Promise<void> {
		return this.#serial(async () => {
			const payload = {
				flag,
				reason: lockout.reason,
				detail: lockout.detail,
				at: lockout.at,
				until: null,
				...(lockout.reason === "trips"
					? { tripIds: lockout.ids }
					: { windowIds: lockout.ids }),
			};
			const sent = await this.#raise("governor.locked", [flag], payload);
			if (sent !== null) {
				await this.#triage("governor.locked", sent);
			}
		});
	}

	/**
	 * Raises `governor.verdict` when the trials' call changes, with no
	 * cooldown: the call changes rarely, and a wait on the evidence must
	 * not miss a "regressed" that follows a "not worse".
	 */
	judged(verdict: VerdictRecord): Promise<void> {
		return this.#serial(async () => {
			await this.#deps.raise("governor.verdict", {
				call: verdict.call,
				flags: verdict.flags,
				rule: verdict.rule,
				reason: verdict.reason,
				pairs: verdict.pairs,
				merges: verdict.merges,
				medianDiff: verdict.medianDiff,
				p: verdict.p,
				lagWorse: verdict.lagWorse,
				lagP99: verdict.lagP99,
				windowIds: verdict.windowIds,
				at: verdict.at,
			});
		});
	}

	regressed(verdict: VerdictRecord): Promise<void> {
		return this.#serial(async () => {
			const payload = {
				flags: verdict.flags,
				rule: verdict.rule,
				reason: verdict.reason,
				pairs: verdict.pairs,
				merges: verdict.merges,
				medianDiff: verdict.medianDiff,
				p: verdict.p,
				lagWorse: verdict.lagWorse,
				lagP99: verdict.lagP99,
				windowIds: verdict.windowIds,
				at: verdict.at,
			};
			const sent = await this.#raise(
				"governor.regressed",
				verdict.flags,
				payload,
			);
			if (sent !== null) {
				await this.#triage("governor.regressed", sent);
			}
		});
	}

	memoryCritical(critical: MemoryCritical): Promise<void> {
		return this.#serial(async () => {
			await this.#raise("governor.memory-critical", [], critical);
		});
	}

	benchmarkInconclusive(inconclusive: BenchmarkInconclusive): Promise<void> {
		return this.#serial(async () => {
			await this.#raise("governor.benchmark-inconclusive", [], {
				lease: inconclusive.lease,
				rule: inconclusive.rule,
				at: inconclusive.at,
				sample: inconclusive.sample,
			});
		});
	}

	/** Waits for raises under way. */
	async settled(): Promise<void> {
		await this.#raising;
	}

	#serial(run: () => Promise<void>): Promise<void> {
		const next = this.#raising
			.then(run)
			.catch((error: unknown) =>
				this.#deps.log.error(`governor: raising a signal: ${String(error)}`),
			);
		this.#raising = next;
		return next;
	}

	/**
	 * Raises `name` unless its key went out in the cooldown, counting it
	 * then; resolves with the payload sent, or null when held back.
	 */
	async #raise(
		name: string,
		flags: readonly Flag[],
		payload: Record<string, unknown> | MemoryCritical,
	): Promise<Record<string, unknown> | null> {
		const kept = await this.#read();
		const now = this.#deps.now();
		const key = `${name}|${[...flags].sort().join(",")}`;
		const last = kept.last[key];
		if (last !== undefined && now - last < SIGNAL_COOLDOWN.ms) {
			kept.suppressed[key] = (kept.suppressed[key] ?? 0) + 1;
			await this.#write(kept);
			return null;
		}
		const sent = { ...payload, suppressed: kept.suppressed[key] ?? 0 };
		kept.last[key] = now;
		delete kept.suppressed[key];
		// Kept first, so a crash mid-raise skips a raise rather than repeating it.
		await this.#write(kept);
		await this.#deps.raise(name, sent);
		return sent;
	}

	async #triage(
		cause: string,
		payload: Record<string, unknown>,
	): Promise<void> {
		const kept = await this.#read();
		const now = this.#deps.now();
		kept.triage = kept.triage.filter((at) => now - at < Duration.days(1).ms);
		if (kept.triage.length >= TRIAGE_PER_DAY) {
			await this.#write(kept);
			this.#deps.log.info(
				`governor: ${cause} not sent to triage: already woken ${TRIAGE_PER_DAY} times today`,
			);
			return;
		}
		kept.triage.push(now);
		await this.#write(kept);
		await this.#deps.raise("governor.triage", { cause, ...payload });
	}

	async #read(): Promise<SignalsKept> {
		if (this.#kept === null) {
			const stored = await this.#deps.kept.read().catch(() => null);
			const parsed = SignalsKept.safeParse(stored);
			this.#kept = parsed.success
				? parsed.data
				: { last: {}, suppressed: {}, triage: [] };
		}
		return this.#kept;
	}

	async #write(kept: SignalsKept): Promise<void> {
		this.#kept = kept;
		await this.#deps.kept
			.write(kept)
			.catch((error: unknown) =>
				this.#deps.log.error(`governor: storing signals: ${String(error)}`),
			);
	}
}
