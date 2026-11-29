import type { Limit, Setting } from "../conversations";
import {
	type AgentPick,
	isAntigravity,
	limitsForModel,
	modelOption,
	mostUsed,
	type RosterAgent,
} from "../models";
import { type Catalog, inputKey } from "../prices";
import { cellLabel, DEFAULT_EXPIRING, DEFAULT_PACE } from "./cells";
import {
	CLARITIES,
	type ClarityId,
	CONTEXT_CLASSES,
	DEPTHS,
	type DepthId,
	KINDS,
	type KindId,
	type TaskClass,
} from "./classes";
import type { Classification } from "./classify";
import {
	type ExpiringWindow,
	expiringWindow,
	isExpiringWindow,
	lengthOf,
} from "./expiring";
import { type Avoided, avoidedBy } from "./health";
import type { HeldOut } from "./holdout";
import {
	type AutopickRules,
	type Expiring,
	type Lineup,
	lineupFor,
	planOf,
} from "./rules";

/**
 * Picks the agent for a task from how the judge classified it: the first
 * pick with plan left, not ahead of its pace and not failing, of the lineup
 * its kind and depth route to, each unsure unless the judge is sure enough.
 */
export function decide(input: DecideInput): AutopickDecision {
	const { threshold } = input.rules;
	const kind = likeliest(KINDS, input.classification.kinds, threshold);
	const depth = likeliest(DEPTHS, input.classification.depth, threshold);
	const answers = input.classification.clarity;
	const clarity =
		answers === undefined ||
		answers.settled === answers.unresolved ||
		Math.max(answers.settled, answers.unresolved) <= 0.5
			? null
			: likeliest(CLARITIES, answers, threshold).id;
	const decision = choose(
		input,
		kind.id,
		depth.id,
		`judged: ${kind.said}, ${depth.said}`,
		answers === undefined ? undefined : clarity,
	);
	for (const [group, classes] of Object.entries(CONTEXT_CLASSES)) {
		const answers = input.classification[group as keyof typeof CONTEXT_CLASSES];
		if (answers !== undefined) {
			decision.reasons.push(
				`${group}: ${classes.map((each) => `${each.label} ${Math.round(((answers as Record<string, number>)[each.id] ?? 0.5) * 100)}%`).join(", ")}`,
			);
		}
	}
	return decision;
}

/** Whom Autopick starts on a task, and why. */
export interface AutopickDecision {
	pick: AgentPick;
	/** The id of the lineup the task was routed to; absent on older decisions. */
	lineup?: string;
	/** The rule that matched, by its place from 0, on decisions made before lineups. */
	rule?: number;
	/** The kind the task was taken for; null when the judge was not sure of any. */
	kind: KindId | null;
	/** The depth the task was taken for; null when the judge was not sure of any. */
	depth: DepthId | null;
	/** How settled the behavior was; absent on older decisions, null when unclear. */
	clarity?: ClarityId | null;
	/** Why, in short lines the page can show, the pick first. */
	reasons: string[];
	/** Set when the holdout started it one difficulty easier than judged, as an experiment. */
	holdout?: HeldOut;
}

/** What a decision reads besides the task's classification. */
export interface DecideContext {
	/** The person's mapping, `AutopickStore.rules()`. */
	rules: AutopickRules;
	/** The roster, `Roster.agents()`. */
	agents: RosterAgent[];
	/**
	 * The ids of the agents splates can start here, `Conversations.agents`: a
	 * pick of any other is passed over, so the decision names one that runs.
	 */
	runnable: readonly string[];
	/** Each agent's plan limits, `Limits.all()`. */
	limits: Record<string, Limit[]>;
	/** What each agent that ran on this machine offers, `Offered.all()`. */
	offered: Record<string, Setting[]>;
	now: Date;
	/** Whether the task's first prompt has an image attached, so a pick that cannot see one is passed over. */
	images?: boolean;
	/** What models.dev says each model takes in; null when never heard. */
	catalog?: Catalog | null;
	/** Whether each agent last said it takes images, `Offered.sights()`. */
	sights?: Record<string, boolean>;
	/** The models failing for now, `Health.avoided()`: a pick of one is passed over. */
	avoided?: readonly Avoided[];
	/** Plans to skip (already exhausted in this handoff chain or held out). */
	excludePlans?: ReadonlySet<string>;
}

/** What `decide` reads. */
export interface DecideInput extends DecideContext {
	/** What the judge said of the task. */
	classification: Classification;
}

/** What `decideWithout` reads. */
export interface DecideWithoutInput extends DecideContext {
	/** Why there is no classification, as `classify` said. */
	reason: string;
}

/**
 * A pick for a task the judge could not classify: the lineup of an unsure
 * kind at an unsure depth, saying why the judge was not asked.
 */
export function decideWithout(input: DecideWithoutInput): AutopickDecision {
	return choose(input, null, null, input.reason);
}

/**
 * A pick for the work of `set` taken one depth deeper, as when its first
 * answer showed it was more than judged: the lineup of its kind at that
 * depth, saying `why`. A depth the judge was unsure of counts as
 * shallow; null when it is deep already.
 */
export function decideDeeper(
	input: DecideContext,
	set: { kind: string | null; depth: string | null; clarity?: string | null },
	why: string,
): AutopickDecision | null {
	const at = DEPTHS.findIndex((each) => each.id === set.depth);
	const deeper = DEPTHS[Math.max(at, 0) + 1];
	if (deeper === undefined) {
		return null;
	}
	const kind = KINDS.find((each) => each.id === set.kind)?.id ?? null;
	return choose(
		input,
		kind,
		deeper.id,
		`${why}, so ${deeper.label.toLowerCase()}`,
		set.clarity === undefined
			? undefined
			: (CLARITIES.find((each) => each.id === set.clarity)?.id ?? null),
	);
}

/**
 * A pick for the work of `set` taken one depth easier, as a holdout starts
 * it: the lineup of its kind at that depth, saying `why`. Null when the
 * depth is unsure or shallow already, so there is none easier.
 */
export function decideEasier(
	input: DecideContext,
	set: {
		kind: KindId | null;
		depth: DepthId | null;
		clarity?: ClarityId | null;
	},
	why: string,
): AutopickDecision | null {
	const at = DEPTHS.findIndex((each) => each.id === set.depth);
	const easier = at > 0 ? DEPTHS[at - 1] : undefined;
	if (easier === undefined) {
		return null;
	}
	return choose(
		input,
		set.kind,
		easier.id,
		`${why}, so ${easier.label.toLowerCase()}`,
		set.clarity,
	);
}

/**
 * Picks an untried, healthy replacement with quota left below Autopick's
 * stopping cap from the routed (or explicitly named) lineup; returns null
 * when every candidate is excluded, failing, or spent.
 */
export function decideAvailable(
	input: DecideContext,
	{
		kind,
		depth,
		clarity,
		lineup,
		judged,
	}: {
		kind: KindId | null;
		depth: DepthId | null;
		clarity?: ClarityId | null;
		lineup?: Lineup;
		judged: string;
	},
): AutopickDecision | null {
	return choose(input, kind, depth, judged, clarity, lineup, [], true);
}

/**
 * The lineup of `kind` at `depth`, or `lineup` when given, and the first of
 * its picks with plan left. When `requireQuota` is true, returns null rather
 * than falling back to excluded, failing, or spent picks.
 */
function choose(
	input: DecideContext,
	kind: KindId | null,
	depth: DepthId | null,
	judged: string,
	clarity?: ClarityId | null,
	lineup?: Lineup,
	carried?: string[],
	requireQuota?: false,
): AutopickDecision;
function choose(
	input: DecideContext,
	kind: KindId | null,
	depth: DepthId | null,
	judged: string,
	clarity: ClarityId | null | undefined,
	lineup: Lineup | undefined,
	carried: string[],
	requireQuota: true,
): AutopickDecision | null;
function choose(
	input: DecideContext,
	kind: KindId | null,
	depth: DepthId | null,
	judged: string,
	clarity?: ClarityId | null,
	lineup?: Lineup,
	carried: string[] = [],
	requireQuota = false,
): AutopickDecision | null {
	const matched = lineup ?? lineupFor(input.rules, kind, depth);
	if (matched === undefined) {
		// Checked rules route every cell to a lineup, so only rules no check saw land here.
		throw new Error(
			`no Autopick lineup for ${cellLabel(kind, depth)}: every cell names one`,
		);
	}
	const reasons = [
		judged,
		...carried,
		`route: ${cellLabel(kind, depth)} → ${matched.name}`,
	];

	const pace = input.rules.pace ?? DEFAULT_PACE;
	const expiring = input.rules.expiring ?? DEFAULT_EXPIRING;
	// Picks that cannot see the task's images, kept for when no other pick is left.
	const blind: Candidate[] = [];
	// Picks of a model failing for now, kept for when no other pick is left.
	const failing: Candidate[] = [];
	const picks = matched.picks.flatMap((pick): Candidate[] => {
		const agent = input.agents.find((each) => each.id === pick.agent);
		if (agent === undefined) {
			reasons.push(`passed over ${pick.agent}: not on the roster`);
			return [];
		}
		if (!input.runnable.includes(agent.id)) {
			reasons.push(`passed over ${agent.name}: can't run here`);
			return [];
		}
		const model = modelOf(agent, pick.model);
		if (model === null) {
			reasons.push(
				`passed over ${agent.name}: no model '${pick.model}' on the roster`,
			);
			return [];
		}
		const offered = input.offered[agent.id];
		// Without a model selector, the account has not told us its model list.
		if (
			model !== undefined &&
			offered?.some(
				(each) => each.category === "model" || each.id === "model",
			) &&
			modelOption(offered, model) === null
		) {
			reasons.push(
				`passed over ${agent.name}: model '${model}' is not offered by this account`,
			);
			return [];
		}
		const { model: _, ...rest } = pick;
		const resolvedPick = model === undefined ? rest : { ...rest, model };
		if (input.excludePlans?.has(planOf(resolvedPick))) {
			reasons.push(
				`passed over ${agent.name}: quota exhausted in this handoff chain`,
			);
			return [];
		}
		const limits = limitsForModel(
			agent,
			input.limits[agent.id] ?? [],
			isAntigravity(agent) ? (model ?? "gemini") : model,
		);
		const expiringLimit = expiringWindow(limits, input.now, expiring);
		const candidate: Candidate = {
			pick: resolvedPick,
			agent,
			pressure: pressed(limits, input.now),
			capped: cappedBy(limits, input.now, pace.spent, expiring),
			fast:
				expiringLimit === undefined && pace.on
					? fastest(limits, input.now, pace.slack)
					: undefined,
			expiring: expiringLimit,
		};
		const failed = avoidedBy(input.avoided ?? [], agent.id, model);
		if (failed !== undefined) {
			reasons.push(
				`passed over ${agent.name}: failing, ${failed.errors} provider ${failed.errors === 1 ? "error" : "errors"}${failed.incident === null ? "" : ` and a status page incident`}, avoided until ${failed.until}`,
			);
			failing.push(candidate);
			return [];
		}
		if (input.images === true) {
			const sees = seesImages(input, agent, model);
			if (sees === false) {
				reasons.push(`passed over ${agent.name}: can't see images`);
				blind.push(candidate);
				return [];
			}
			if (sees === null) {
				reasons.push(`${agent.name} stays a pick: image support unknown`);
			}
		}
		return [candidate];
	});
	let usable = picks;
	if (picks.length === 0 && blind[0] === undefined && failing.length > 0) {
		if (requireQuota) {
			return null;
		}
		const fallback = lineupFor(input.rules, null, null);
		if (
			lineup === undefined &&
			fallback !== undefined &&
			fallback.id !== matched.id
		) {
			return choose(input, kind, depth, judged, clarity, fallback, [
				...carried,
				...reasons.slice(carried.length + 2),
				`every pick of ${matched.name} is failing, so ${fallback.name}, the unsure lineup`,
			]);
		}
		reasons.push(
			`every pick of ${matched.name} is failing, so the first: ${failing[0]?.agent.name ?? ""}`,
		);
		usable = failing.slice(0, 1);
	}
	if (picks.length === 0 && blind[0] !== undefined) {
		reasons.push(
			`none of ${matched.name}'s picks can see images, so the first: ${blind[0].agent.name}`,
		);
		usable = [blind[0]];
	}

	const left = usable.filter((each) => each.capped === undefined);
	const paced = left.find((each) => each.fast === undefined);
	let chosen = paced ?? left[0];
	for (const each of usable.slice(
		0,
		chosen === undefined ? 0 : usable.indexOf(chosen),
	)) {
		reasons.push(
			`passed over ${each.agent.name}: ${
				each.capped === undefined ? ahead(each.fast) : plan(each.capped)
			}`,
		);
	}
	if (chosen !== undefined && paced === undefined) {
		reasons.push(
			`every pick with plan left is ahead of pace, so the first: ${chosen.agent.name}, ${ahead(chosen.fast)}`,
		);
	}
	if (chosen === undefined) {
		if (requireQuota) {
			return null;
		}
		chosen = [...usable].sort(
			(left, right) => (left.pressure?.used ?? 0) - (right.pressure?.used ?? 0),
		)[0];
		if (chosen !== undefined) {
			const allSameCap = usable.every(
				(each) => each.capped?.cap === pace.spent,
			);
			reasons.push(
				allSameCap
					? `every pick is past ${Math.round(pace.spent * 100)}% of a plan, so the least used: ${chosen.agent.name}, ${plan(chosen.pressure)}`
					: `every pick is past its stopping cap, so the least used: ${chosen.agent.name}, ${plan(chosen.pressure)}`,
			);
		}
	}
	if (chosen === undefined) {
		if (requireQuota) {
			return null;
		}
		const first = input.agents.find((each) => input.runnable.includes(each.id));
		if (first === undefined) {
			throw new Error("the roster lists no agent splates can run here");
		}
		reasons.push(
			`no pick of ${matched.name} can run here, so ${first.name} on its default`,
		);
		chosen = {
			pick: { agent: first.id },
			agent: first,
			pressure: undefined,
			capped: undefined,
			fast: undefined,
			expiring: undefined,
		};
	}
	if (chosen.expiring !== undefined && chosen.capped === undefined) {
		reasons.push(
			`expiring quota: ${chosen.expiring.window} at ${Math.round(chosen.expiring.used * 100)}% before reset (pace bypassed, cap ${Math.round(expiring.spent * 100)}%)`,
		);
	}

	const pick = withEffort(
		chosen.pick,
		chosen.agent,
		input.offered[chosen.agent.id],
		reasons,
	);
	reasons.unshift(headline(pick, chosen.agent));
	return {
		pick,
		lineup: matched.id,
		kind,
		depth,
		...(clarity === undefined ? {} : { clarity }),
		reasons,
	};
}

/** A pick of a lineup with the agent it names and how far into its plan that is. */
interface Candidate {
	pick: AgentPick;
	agent: RosterAgent;
	pressure: { used: number; window: string } | undefined;
	capped: { used: number; window: string; cap: number } | undefined;
	fast: Overrun | undefined;
	expiring: ExpiringWindow | undefined;
}

/**
 * Whether `agent` running `model` takes images: false when the agent said it
 * does not or models.dev lists no image among the model's inputs, true when
 * both are known to, null when either is unknown.
 */
function seesImages(
	input: DecideContext,
	agent: RosterAgent,
	model: string | undefined,
): boolean | null {
	const said = input.sights?.[agent.id];
	const name = agent.models.find((each) => each.id === model)?.name ?? null;
	const key = inputKey(agent.id, model ?? null, name);
	const inputs = key === null ? undefined : input.catalog?.[key]?.inputs;
	const listed = inputs?.includes("image");
	if (said === false || listed === false) {
		return false;
	}
	return said === true && listed === true ? true : null;
}

/** The likeliest class, when the judge is at least `threshold` sure of it, and how it reads. */
function likeliest<Id extends string>(
	classes: readonly TaskClass<Id>[],
	answers: Record<Id, number>,
	threshold: number,
): { id: Id | null; said: string } {
	const best = classes.reduce<TaskClass<Id> | undefined>(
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

/**
 * `wanted` as the roster's id among `agent`'s models, by its id or name in any
 * case; undefined for the agent's default, and null for one it does not list.
 * An agent whose models the roster leaves out takes the model as given.
 */
function modelOf(
	agent: RosterAgent,
	wanted: string | undefined,
): string | undefined | null {
	if (wanted === undefined || agent.models.length === 0) {
		return wanted;
	}
	const lower = wanted.toLowerCase();
	return (
		agent.models.find(
			(each) =>
				each.id === wanted ||
				each.id.toLowerCase() === lower ||
				each.name.toLowerCase() === lower,
		)?.id ?? null
	);
}

/**
 * `pick` with its effort as the agent's `thought_level` setting takes it; with
 * none, and a reason, when the agent offers no such level. An agent never
 * started here has offered nothing yet, so it keeps the effort as given.
 */
function withEffort(
	pick: AgentPick,
	agent: RosterAgent,
	offered: Setting[] | undefined,
	reasons: string[],
): AgentPick {
	if (pick.effort === undefined || offered === undefined) {
		return pick;
	}
	const { effort, ...rest } = pick;
	const setting = offered.find((each) => each.category === "thought_level");
	if (setting === undefined) {
		reasons.push(`${agent.name} offers no thinking level, so its own`);
		return rest;
	}
	const lower = effort.toLowerCase();
	const level = setting.options.find(
		(each) =>
			each.value.toLowerCase() === lower || each.name.toLowerCase() === lower,
	);
	if (level === undefined) {
		reasons.push(`${agent.name} offers no ${effort} thinking, so its own`);
		return rest;
	}
	return { ...rest, effort: level.value };
}

/** The pick in words: `Sonnet 5.5, low effort`. */
export function headline(pick: AgentPick, agent: RosterAgent): string {
	const model =
		pick.model === undefined
			? `${agent.name} on its default model`
			: (agent.models.find((each) => each.id === pick.model)?.name ??
				`${agent.name} ${pick.model}`);
	return pick.effort === undefined ? model : `${model}, ${pick.effort} effort`;
}

/** The most used of an agent's plan windows that have not reset yet. */
function pressed(
	limits: Limit[],
	now: Date,
): { used: number; window: string } | undefined {
	const most = mostUsed(limits, now);
	return most === undefined
		? undefined
		: { used: most.used, window: most.window };
}

/**
 * The most-used active window that has reached its stopping cap: `expiring.spent`
 * for an expiring weekly or monthly window, `normalCap` for every other window.
 */
function cappedBy(
	limits: readonly Limit[],
	now: Date,
	normalCap: number,
	expiring: Expiring,
): { used: number; window: string; cap: number } | undefined {
	let worst: { used: number; window: string; cap: number } | undefined;
	for (const limit of limits) {
		if (limit.resets !== null && Date.parse(limit.resets) <= now.getTime()) {
			continue;
		}
		const cap = isExpiringWindow(limit, now, expiring)
			? expiring.spent
			: normalCap;
		if (limit.used < cap) {
			continue;
		}
		if (worst === undefined || limit.used > worst.used) {
			worst = { used: limit.used, window: limit.window, cap };
		}
	}
	return worst;
}

/** How far into a window its use is, and how far into its time. */
interface Overrun {
	window: string;
	used: number;
	/** The share of the window's time gone by when `used` was read. */
	elapsed: number;
}

/**
 * The window an agent uses furthest ahead of its time, more than `slack` of
 * it ahead; undefined when none is. A window whose length its name does not
 * give, or that has reset, is not judged.
 */
function fastest(
	limits: Limit[],
	now: Date,
	slack: number,
): Overrun | undefined {
	return limits
		.flatMap((each) => {
			const length = lengthOf(each.window);
			const resets =
				each.resets === null ? Number.NaN : Date.parse(each.resets);
			if (length === null || !(resets > now.getTime())) {
				return [];
			}
			// `used` was read at `at`, so its pace is the window's time gone by then.
			const read = each.at === null ? now.getTime() : Date.parse(each.at);
			const elapsed = Math.min(1, Math.max(0, 1 - (resets - read) / length));
			return each.used > elapsed + slack
				? [{ window: each.window, used: each.used, elapsed }]
				: [];
		})
		.reduce<Overrun | undefined>(
			(most, each) =>
				most === undefined ||
				each.used - each.elapsed > most.used - most.elapsed
					? each
					: most,
			undefined,
		);
}

/** An agent's pace in words: `60% of five_hour used, 20% of it gone`. */
function ahead(pace: Overrun | undefined): string {
	return pace === undefined
		? "within its pace"
		: `${Math.round(pace.used * 100)}% of ${pace.window} used, ${Math.round(pace.elapsed * 100)}% of it gone`;
}

/** An agent's plan pressure in words: `85% of five_hour used`. */
function plan(most: { used: number; window: string } | undefined): string {
	return most === undefined
		? "no plan limits"
		: `${Math.round(most.used * 100)}% of ${most.window} used`;
}
