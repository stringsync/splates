import type { AutopickSet } from "../conversations";
import { CLARITIES, type ClarityId, DEPTHS, KINDS } from "./classes";
import { type Classification, classify } from "./classify";
import {
	type AutopickDecision,
	type DecideContext,
	decideAvailable,
} from "./decide";
import type { Attribution } from "./jev";
import type { JudgeFor } from "./judge";

/** Maximum chained automatic quota handoffs allowed before letting a conversation fail. */
export const MAX_HANDOFF_CHAIN = 4;

/** Inputs to `pickHandoff`. */
export interface PickHandoffInput {
	context: DecideContext;
	/** What Autopick already picked for the conversation, when it started on Autopick. */
	autoPick: AutopickSet | null;
	/** Plans already exhausted in this handoff chain or held out for quota. */
	excludePlans: ReadonlySet<string>;
	/** Words describing the work, used to classify a manually started conversation. */
	words?: { subject: string; detail: string } | null;
	/** Cached task classification, reused without calling the judge. */
	cached?: Classification | null;
	/** Optional judge to classify a manually started conversation. */
	judge?: JudgeFor;
	who?: Partial<Attribution>;
}

/** Result of `pickHandoff`: the decision and any classification used. */
export interface HandoffPick {
	decision: AutopickDecision;
	classification: Classification | null;
	judged: boolean;
}

/**
 * Asks Autopick for an untried, healthy replacement with quota left below the
 * stopping cap. Reuses the conversation's existing Autopick lineup/classification
 * when present; otherwise classifies via `cached`/`judge` or routes through the
 * unsure lineup. Returns null when no eligible replacement has quota left.
 */
export async function pickHandoff({
	context,
	autoPick,
	excludePlans,
	words = null,
	cached = null,
	judge,
	who,
}: PickHandoffInput): Promise<HandoffPick | null> {
	const withExclusions: DecideContext = { ...context, excludePlans };

	if (autoPick !== null) {
		const lineup =
			autoPick.lineup != null
				? context.rules.lineups.find((each) => each.id === autoPick.lineup)
				: undefined;
		const kind = KINDS.find((each) => each.id === autoPick.kind)?.id ?? null;
		const depth = DEPTHS.find((each) => each.id === autoPick.depth)?.id ?? null;
		const clarity =
			autoPick.clarity === undefined
				? undefined
				: (CLARITIES.find((each) => each.id === autoPick.clarity)?.id ?? null);
		const decision = decideAvailable(withExclusions, {
			kind,
			depth,
			clarity,
			lineup,
			judged: "quota handoff on existing Autopick lineup",
		});
		return decision === null
			? null
			: { decision, classification: null, judged: true };
	}

	if (cached !== null) {
		const decision = decideFromClassification(withExclusions, cached);
		return decision === null
			? null
			: { decision, classification: cached, judged: true };
	}

	if (words !== null && judge !== undefined) {
		const asked = await judge(who ?? {});
		const classified = await classify({ ...words, judge: asked });
		if (classified.ok) {
			const decision = decideFromClassification(
				withExclusions,
				classified.classification,
			);
			return decision === null
				? null
				: {
						decision,
						classification: classified.classification,
						judged: true,
					};
		}
		const decision = decideAvailable(withExclusions, {
			kind: null,
			depth: null,
			judged: `quota handoff (${classified.reason})`,
		});
		return decision === null
			? null
			: { decision, classification: null, judged: asked !== null };
	}

	const decision = decideAvailable(withExclusions, {
		kind: null,
		depth: null,
		judged: "quota handoff on default lineup",
	});
	return decision === null
		? null
		: { decision, classification: null, judged: false };
}

function decideFromClassification(
	context: DecideContext,
	classification: Classification,
): AutopickDecision | null {
	const { threshold } = context.rules;
	const kind = likeliest(KINDS, classification.kinds, threshold);
	const depth = likeliest(DEPTHS, classification.depth, threshold);
	const answers = classification.clarity;
	const clarity: ClarityId | null | undefined =
		answers === undefined
			? undefined
			: answers.settled === answers.unresolved ||
					Math.max(answers.settled, answers.unresolved) <= 0.5
				? null
				: likeliest(CLARITIES, answers, threshold).id;
	return decideAvailable(context, {
		kind: kind.id,
		depth: depth.id,
		clarity,
		judged: `quota handoff: ${kind.said}, ${depth.said}`,
	});
}

function likeliest<Id extends string>(
	classes: readonly { id: Id; label: string }[],
	answers: Record<Id, number>,
	threshold: number,
): { id: Id | null; said: string } {
	const best = classes.reduce<{ id: Id; label: string } | undefined>(
		(most, each) =>
			most === undefined || answers[each.id] > answers[most.id] ? each : most,
		undefined,
	);
	if (best === undefined) {
		return { id: null, said: "none" };
	}
	const said = `${best.label} ${Math.round(answers[best.id] * 100)}%`;
	return answers[best.id] >= threshold
		? { id: best.id, said }
		: { id: null, said: `unsure (${said})` };
}
