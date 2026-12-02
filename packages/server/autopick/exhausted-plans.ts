import type { Limit } from "../conversations";
import {
	isAntigravity,
	limitsForModel,
	mostUsed,
	type RosterAgent,
} from "../models";
import { DEFAULT_PACE } from "./cells";

/** How long a plan that failed on quota is held out when no sooner reset is known, in ms. */
export const EXHAUSTED_HOLD_MS = 15 * 60_000;

interface HeldPlan {
	recordedAt: string;
	until: number;
}

/**
 * Tracks agent plans that recently failed with a quota error, so Autopick
 * avoids re-picking a plan whose cached limits are stale or absent. A hold
 * clears automatically once it expires or fresh limits report room again.
 */
export class ExhaustedPlans {
	private readonly held = new Map<string, HeldPlan>();

	/** Holds `plan` (as `planOf` names it) out until `resetsAt` (if sooner) or `EXHAUSTED_HOLD_MS`. */
	mark(plan: string, now: Date, resetsAt?: Date | null): void {
		const fallbackUntil = now.getTime() + EXHAUSTED_HOLD_MS;
		const resetMs = resetsAt?.getTime();
		const until =
			resetMs !== undefined &&
			Number.isFinite(resetMs) &&
			resetMs > now.getTime()
				? Math.min(resetMs, fallbackUntil)
				: fallbackUntil;
		this.held.set(plan, { recordedAt: now.toISOString(), until });
	}

	/** Plans still held out at `now`, dropping expired holds and any whose newer limits show room. */
	active(
		now: Date,
		limits: Record<string, Limit[]> = {},
		agents: readonly RosterAgent[] = [],
		spent: number = DEFAULT_PACE.spent,
	): Set<string> {
		const active = new Set<string>();
		const nowMs = now.getTime();
		for (const [plan, entry] of this.held) {
			if (entry.until <= nowMs) {
				this.held.delete(plan);
				continue;
			}
			if (recovered(plan, entry.recordedAt, limits, agents, now, spent)) {
				this.held.delete(plan);
				continue;
			}
			active.add(plan);
		}
		return active;
	}
}

function recovered(
	plan: string,
	recordedAt: string,
	limits: Record<string, Limit[]>,
	agents: readonly RosterAgent[],
	now: Date,
	spent: number,
): boolean {
	const [agentId, group] = plan.split(":");
	if (agentId === undefined) {
		return false;
	}
	const raw = limits[agentId];
	if (raw === undefined || raw.length === 0) {
		return false;
	}
	const agent: RosterAgent = agents.find((each) => each.id === agentId) ?? {
		id: agentId,
		name: agentId,
		argv: agentId === "antigravity" ? ["agy", "acp"] : [],
		models: [],
	};
	const model =
		group === "gemini"
			? "gemini"
			: group === "claude-gpt"
				? "claude"
				: undefined;
	const relevant = limitsForModel(
		agent,
		raw,
		isAntigravity(agent) ? (model ?? "gemini") : model,
	);
	const newest = relevant.reduce(
		(best, each) => ((each.at ?? "") > best ? (each.at ?? "") : best),
		"",
	);
	if (newest === "" || newest <= recordedAt) {
		return false;
	}
	const most = mostUsed(relevant, now);
	return most === undefined || most.used < spent;
}
