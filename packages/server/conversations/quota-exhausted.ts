import {
	isAntigravity,
	limitsForModel,
	mostUsed,
	type RosterAgent,
} from "../models";
import type { ConversationState, Limit, Message } from "./state";

/**
 * Matches error messages that indicate an agent's plan quota or usage cap is
 * spent (not a transient 5xx, network fault, or plain per-minute rate limit).
 */
const QUOTA_ERROR =
	/\b(?:usage\s+limit|limit\s+reached|hit\s+(?:your|the|a)\s+limit|out\s+of\s+(?:quota|extra\s+usage)|quota\s+(?:exceeded|exhausted|reached|limit)|insufficient[_\s]quota|resource[_\s]exhausted|usage\s+cap|credit\s+balance(?:\s+is)?\s+too\s+low|plan\s+limit|spend\s+limit|spending\s+limit|(?:5[\s-]?hour|five[\s-]?hour|daily|weekly|monthly)\s+(?:usage\s+)?limit)\b/i;

/**
 * Broader quota mention, excluding unrelated OS/storage errors like disk quota.
 */
const QUOTA_MENTION = /\bquota\b/i;
const NON_PLAN_QUOTA =
	/\b(?:disk|storage|filesystem|file\s+system|inode|browser|indexeddb|localstorage)\s+quota\b/i;

/**
 * Matches short text-only agent replies where the CLI reports a spent plan
 * limit cleanly as assistant output rather than failing the RPC.
 */
const QUOTA_REFUSAL_REPLY =
	/\b(?:you['’]?ve\s+hit\s+(?:your|the)\s+limit|usage\s+limit\s+reached|out\s+of\s+(?:extra\s+usage|quota)|quota\s+(?:exceeded|exhausted)|credit\s+balance\s+is\s+too\s+low|limit\s+reached\b.*\bresets?\b)/i;

/** Max character length of an agent text reply treated as a bare quota refusal. */
const MAX_REFUSAL_CHARS = 400;

/**
 * Whether `message` says the agent's plan quota or usage cap is exhausted.
 * Plain transient rate limits and 5xx provider faults return false.
 */
export function isQuotaError(message: string): boolean {
	const trimmed = message.trim();
	if (trimmed === "" || NON_PLAN_QUOTA.test(trimmed)) {
		return false;
	}
	return QUOTA_ERROR.test(trimmed) || QUOTA_MENTION.test(trimmed);
}

/**
 * Whether `message` is a bare text refusal from an agent stating its usage
 * limit was hit rather than answering the turn.
 */
export function isQuotaRefusalReply(message: Message | undefined): boolean {
	if (message === undefined || message.role !== "agent") {
		return false;
	}
	if (message.parts.some((part) => part.type === "tool")) {
		return false;
	}
	const text = message.parts
		.flatMap((part) => (part.type === "text" ? [part.text.trim()] : []))
		.filter((part) => part !== "")
		.join("\n")
		.trim();
	if (text === "" || text.length > MAX_REFUSAL_CHARS) {
		return false;
	}
	return QUOTA_REFUSAL_REPLY.test(text);
}

/** The active model id of `state`, from its session settings or Autopick mark. */
export function currentModelOf(
	state: Pick<ConversationState, "settings" | "autoPick">,
): string | undefined {
	const fromSettings = state.settings.find(
		(each) => each.category === "model" || each.id === "model",
	)?.current;
	if (fromSettings !== undefined && fromSettings !== "") {
		return fromSettings;
	}
	const fromPick = state.autoPick?.model;
	return fromPick != null && fromPick !== "" ? fromPick : undefined;
}

/**
 * Whether any active (unreset) quota window bounding `agent` on `model` has
 * reached 100% (`used >= 1`) at `now`.
 */
export function activeQuotaExhausted(
	agent: string,
	model: string | undefined,
	limits: readonly Limit[],
	now: Date,
	rosterAgent?: RosterAgent,
): boolean {
	if (limits.length === 0) {
		return false;
	}
	const stub: RosterAgent = rosterAgent ?? {
		id: agent,
		name: agent,
		argv: agent === "antigravity" ? ["agy", "acp"] : [],
		models: [],
	};
	const relevant = limitsForModel(
		stub,
		limits,
		isAntigravity(stub) ? (model ?? "gemini") : model,
	);
	const most = mostUsed(relevant, now);
	return most !== undefined && most.used >= 1;
}

/** Why a conversation's last turn is judged to have run out of quota. */
export interface QuotaExhaustion {
	reason: string;
}

/**
 * Returns why `state` just stopped due to exhausted quota at `now`, or null
 * when the turn did not fail for lack of quota (including clean completions,
 * archived conversations, checkpoints, and transient non-quota errors).
 */
export function quotaExhaustedTurn(
	state: Pick<
		ConversationState,
		| "agent"
		| "status"
		| "archived"
		| "checkpoint"
		| "error"
		| "ask"
		| "settings"
		| "autoPick"
		| "usage"
		| "messages"
	>,
	allLimits: Record<string, Limit[]>,
	now: Date,
	rosterAgent?: RosterAgent,
): QuotaExhaustion | null {
	if (
		state.archived ||
		state.checkpoint !== null ||
		state.status === "running" ||
		state.status === "starting" ||
		state.ask !== null
	) {
		return null;
	}
	const model = currentModelOf(state);
	const limits =
		state.usage.limits.length > 0
			? state.usage.limits
			: (allLimits[state.agent] ?? []);
	const exhausted =
		activeQuotaExhausted(state.agent, model, limits, now, rosterAgent) ||
		activeQuotaExhausted(
			state.agent,
			model,
			allLimits[state.agent] ?? [],
			now,
			rosterAgent,
		);

	if (state.error !== null) {
		if (isQuotaError(state.error)) {
			return { reason: state.error };
		}
		if (exhausted) {
			return { reason: state.error };
		}
		return null;
	}

	if (state.status === "idle") {
		const last = state.messages.findLast((each) => !each.queued);
		if (isQuotaRefusalReply(last)) {
			const text = last?.parts
				.flatMap((part) => (part.type === "text" ? [part.text.trim()] : []))
				.join(" ")
				.trim();
			return { reason: text || "Agent hit its usage limit" };
		}
	}
	return null;
}
