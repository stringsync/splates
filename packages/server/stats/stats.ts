import { SystemWallClock } from "core/time";
import {
	type MergeFailure,
	REMOVE_REASONS,
	type RemoveReason,
} from "../tasks/browser";
import type { Judged } from "./adherence";
import { type Baseline, baselines } from "./baselines";
import type { Outcome } from "./outcomes";
import { CHECKS } from "./skill-checks";

const wallClock = new SystemWallClock();

/** What the Stats page shows: how tasks ended, bar by bar and by who did them. */
export interface Stats {
	/**
	 * Each bar of the period, oldest first, those with nothing ended among
	 * them: `start` is when it starts, as an ISO time.
	 */
	buckets: ({ start: string } & Tally)[];
	/**
	 * The as long a span before the period, summed, to compare it with; null
	 * for all time, which has nothing before it.
	 */
	previous: Tally | null;
	/** By the model that ended each task in the period, the most first; null for unknown. */
	models: ({ model: string | null } & Tally)[];
	/**
	 * By where the person worked each task in the period from, the most
	 * first: null for none, as for an external agent, or one that ended
	 * before it was kept.
	 */
	devices: ({ device: WorkedFrom | null } & Tally)[];
	/** By the main tree each task in the period was in, the most first. */
	projects: ({ project: string } & Tally)[];
	/** Tasks ended in each bar of the period by the board they were queued on, the most first. */
	boards: BoardSeries[];
	/** When the first outcome was written, the start of what there is to show. */
	since: string | null;
	/**
	 * How conversations followed the splates skill, by the version each started
	 * on, newest first: over all time, since a version is its own span.
	 */
	skill: SkillVersion[];
	/** Each project's recent merged tasks, to hold one against: over the week before now, whatever the period. */
	baselines: Baseline[];
}

/**
 * One board's tasks ended over the period: `board` is its id, `none` for
 * tasks never queued in a lane, or `unknown` for those that ended before
 * boards were kept; `name` is what the board was last called, null for the
 * other two.
 */
export interface BoardSeries {
	board: number | "none" | "unknown";
	name: string | null;
	/** How many ended in each bar, as `Stats.buckets` lays them out. */
	ended: number[];
}

/** How a group of ended tasks went, summed. */
export interface Tally {
	/** Merged tasks sharing a landing gate with at least one other task. */
	batchedMerges: number;
	/** Shared landing gates, counted when their leading task lands. Failed attempts are excluded. */
	batchGates: number;
	merged: number;
	removed: number;
	/** Of `merged`, those that landed without a person answering a question. */
	clean: number;
	/** Over every task in the group, merged and removed alike. */
	questionRounds: number;
	reviewRounds: number;
	failedMerges: number;
	/** Questions asked in conversation cards across tasks in the group. */
	questionsAsked: number;
	/** Questions skipped via non-blocking Decided cards across tasks in the group. */
	decisionsSkipped: number;
	/** Of `decisionsSkipped`, those overruled by the user. */
	decisionsOverruled: number;
	/** Questions that offered the agent's pick and were answered. */
	picksAsked: number;
	/** Of `picksAsked`, those answered with another choice or custom text. */
	picksOverturned: number;
	/** Of `picksAsked`, those answered with the agent's choice and words added. */
	picksAmended: number;
	/** Tasks whose first Plan card was answered. */
	plansAsked: number;
	/** Of `plansAsked`, those approved cleanly on the first try. */
	plansFirstTry: number;
	/** Tasks whose first Ready to merge card was answered. */
	reviewsAsked: number;
	/** Of `reviewsAsked`, those approved cleanly on the first try. */
	reviewsFirstTry: number;
	/** Tasks whose time waiting on a person was kept; older ones were not. */
	timed: number;
	/** Of the `timed` tasks, how long they waited on a person, in milliseconds. */
	waitedMs: number;
	/** Of the `timed` tasks, how long they took from add to end, in milliseconds. */
	spentMs: number;
	/** Merged tasks whose landing merge was timed; older ones were not. */
	mergeTimed: number;
	/** Of the `mergeTimed` tasks, how long their merges waited for the premerge lock. */
	mergeQueuedMs: number;
	/** Of the `mergeTimed` tasks, how long their merges ran once it was theirs. */
	mergeRanMs: number;
	/** Tasks whose own usage was kept; older ones and external agents' were not. */
	used: number;
	/** Of the `used` tasks, tokens read, those from cache among them, and written. */
	inputTokens: number;
	outputTokens: number;
	/** Of the `used` tasks, those with a said or list-priced cost. */
	costed: number;
	/** Of the `costed` tasks, what they cost, summed. */
	cost: number;
	/** Of the `used` tasks, how long their agents worked, in milliseconds. */
	workedMs: number;
	/** Tasks that held slots on made workers, as far as it was kept. */
	workerCosted: number;
	/** Of the `workerCosted` tasks, those whose figure is the bill rather than list price. */
	workerBilled: number;
	/** Of the `workerCosted` tasks, what made workers cost them, summed. */
	workerCost: number;
	/** Of the `workerCosted` tasks, the slot-hours they held on made workers. */
	workerSlotHours: number;
	/** Tasks whose diff size was kept. */
	sized: number;
	/** Of the `sized` tasks, the files and lines they changed. */
	filesChanged: number;
	linesAdded: number;
	linesRemoved: number;
	/** Failed merges by why, where it was kept. */
	failedBy: Record<MergeFailure, number>;
	/** Each file merges conflicted in: how many conflicts, and in how many tasks. */
	conflictedIn: Record<string, ConflictedFile>;
	/** Removed tasks by why; `unsaid` for one removed without `--reason`, or before it was kept. */
	removedFor: Record<RemoveReason | "unsaid", number>;
}

interface ConflictedFile {
	conflicts: number;
	tasks: number;
}

/** Where the person spoke to a task's conversation from: a phone, a desktop, or both. */
export type WorkedFrom = "phone" | "desktop" | "both";

/** Where `outcome`'s prompts came from, or null when none was said from the page. */
function workedFrom(outcome: Outcome): WorkedFrom | null {
	const phone = (outcome.promptsFrom?.phone ?? 0) > 0;
	const desktop = (outcome.promptsFrom?.desktop ?? 0) > 0;
	return phone && desktop
		? "both"
		: phone
			? "phone"
			: desktop
				? "desktop"
				: null;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A week in milliseconds: weeks start on a UTC Monday, so none is short. */
const WEEK = 7 * DAY;

/**
 * The spans the page can look at, as `?period=` names them: how long each
 * runs back from now, and how long each of its bars is.
 */
export const PERIODS = {
	"6h": { span: 6 * HOUR, bucket: 30 * MINUTE },
	"1d": { span: DAY, bucket: HOUR },
	"3d": { span: 3 * DAY, bucket: 3 * HOUR },
	"7d": { span: 7 * DAY, bucket: 6 * HOUR },
} as const;

/** A span in `PERIODS`, or `all` for all time, a bar a week. */
export type PeriodId = keyof typeof PERIODS | "all";

export function isPeriodId(value: string): value is PeriodId {
	return value === "all" || Object.hasOwn(PERIODS, value);
}

/** How long each bar of `period` is, in milliseconds: a week for all time. */
export function bucketOf(period: PeriodId): number {
	return period === "all" ? WEEK : PERIODS[period].bucket;
}

interface SummarizeOptions {
	period?: PeriodId;
	now?: Date;
	/** Each conversation's skill checks as last judged. */
	judged?: Judged[];
	/** Narrows every figure but `Stats.projects` to the tasks of this main tree. */
	project?: string;
}

/**
 * Sums the outcomes written so far for the Stats page, over `period`. Parts
 * are left out, since each is counted with the task that called it.
 */
export function summarize(
	outcomes: Outcome[],
	{
		period = "7d",
		now = new Date(wallClock.now()),
		judged = [],
		project,
	}: SummarizeOptions = {},
): Stats {
	const tasks = outcomes.filter((each) => !each.base.startsWith("task/"));
	const since = tasks[0]?.endedAt ?? null;
	// All time runs a week a bar from the week the first task ended, or this
	// week alone; the rest a bar each `bucket`, cut on the clock.
	const bucket = bucketOf(period);
	const floor =
		period === "all"
			? (at: number) => weekOf(new Date(at)).getTime()
			: (at: number) => Math.floor(at / bucket) * bucket;
	const last = floor(now.getTime());
	const length =
		period === "all"
			? since === null
				? 1
				: Math.round((last - floor(Date.parse(since))) / WEEK) + 1
			: PERIODS[period].span / bucket;
	const first = last - (length - 1) * bucket;
	const everyInPeriod = tasks.filter(
		(each) => floor(Date.parse(each.endedAt)) >= first,
	);
	const inPeriod =
		project === undefined
			? everyInPeriod
			: everyInPeriod.filter((each) => each.project === project);
	const before = first - length * bucket;
	const earlier =
		period === "all"
			? null
			: tasks.filter((each) => {
					const at = floor(Date.parse(each.endedAt));
					return (
						at >= before &&
						at < first &&
						(project === undefined || each.project === project)
					);
				});
	return {
		boards: boardSeries(
			inPeriod,
			(each) => (floor(Date.parse(each.endedAt)) - first) / bucket,
			length,
		),
		buckets: Array.from({ length }, (_, index) => {
			const start = first + index * bucket;
			return {
				start: new Date(start).toISOString(),
				...tally(
					inPeriod.filter((each) => floor(Date.parse(each.endedAt)) === start),
				),
			};
		}),
		previous: earlier === null ? null : tally(earlier),
		models: grouped(inPeriod, (each) => each.model).map(([model, tally]) => ({
			model,
			...tally,
		})),
		devices: grouped(inPeriod, workedFrom).map(([device, tally]) => ({
			device,
			...tally,
		})),
		projects: grouped(everyInPeriod, (each) => each.project).map(
			([project, tally]) => ({ project, ...tally }),
		),
		since,
		skill: rates(judged),
		baselines: baselines(outcomes, now),
	};
}

/** Each board's tasks per bar, `bar` placing each outcome; the board with the most first. */
function boardSeries(
	outcomes: Outcome[],
	bar: (outcome: Outcome) => number,
	length: number,
): BoardSeries[] {
	const series = new Map<BoardSeries["board"], BoardSeries>();
	for (const each of outcomes) {
		const board =
			each.board === undefined
				? "unknown"
				: each.board === null
					? "none"
					: each.board.id;
		const found = series.get(board) ?? {
			board,
			name: null,
			ended: Array.from({ length }, () => 0),
		};
		// Oldest first, so the name kept is the latest.
		found.name = each.board?.name ?? null;
		found.ended[bar(each)] = (found.ended[bar(each)] ?? 0) + 1;
		series.set(board, found);
	}
	const total = (each: BoardSeries) =>
		each.ended.reduce((sum, count) => sum + count, 0);
	return [...series.values()].sort((one, other) => total(other) - total(one));
}

function tally(outcomes: Outcome[]): Tally {
	const merged = outcomes.filter((each) => each.ended === "merged");
	const timed = outcomes.filter((each) => each.waitedMs !== undefined);
	const mergeTimed = merged.filter((each) => each.merge !== undefined);
	const used = outcomes.filter((each) => each.usage !== undefined);
	const costed = used.filter((each) => each.usage?.cost != null);
	const sized = outcomes.filter((each) => each.size !== undefined);
	const workerCosted = outcomes.filter(
		(each) => each.workerSpend !== undefined,
	);
	const planned = outcomes.filter(
		(each) => each.planApprovedFirstTry !== undefined,
	);
	const reviewed = outcomes.filter(
		(each) => each.reviewApprovedFirstTry !== undefined,
	);
	const removedFor = blank(["unsaid", ...REMOVE_REASONS]);
	for (const each of outcomes) {
		if (each.ended === "removed") {
			removedFor[each.removedFor ?? "unsaid"]++;
		}
	}
	const failedBy = blank(MERGE_FAILURES);
	for (const each of outcomes) {
		for (const reason of MERGE_FAILURES) {
			failedBy[reason] += each.failedMergesBy?.[reason] ?? 0;
		}
	}
	const conflictedIn: Record<string, ConflictedFile> = {};
	for (const each of outcomes) {
		for (const [file, conflicts] of Object.entries(
			each.conflictedFiles ?? {},
		)) {
			addConflicts(conflictedIn, file, { conflicts, tasks: 1 });
		}
	}
	return {
		merged: merged.length,
		batchedMerges: merged.filter((each) => (each.batch?.length ?? 0) > 1)
			.length,
		batchGates: merged.filter(
			(each) => (each.batch?.length ?? 0) > 1 && each.batch?.[0] === each.task,
		).length,
		removed: outcomes.length - merged.length,
		clean: merged.filter((each) => each.questionRounds === 0).length,
		questionRounds: sum(outcomes, (each) => each.questionRounds),
		reviewRounds: sum(outcomes, (each) => each.reviewRounds),
		failedMerges: sum(outcomes, (each) => each.failedMerges),
		questionsAsked: sum(outcomes, (each) => each.questionsAsked ?? 0),
		decisionsSkipped: sum(outcomes, (each) => each.decisionsSkipped ?? 0),
		decisionsOverruled: sum(outcomes, (each) => each.decisionsOverruled ?? 0),
		picksAsked: sum(outcomes, (each) => each.picksAsked ?? 0),
		picksOverturned: sum(outcomes, (each) => each.picksOverturned ?? 0),
		picksAmended: sum(outcomes, (each) => each.picksAmended ?? 0),
		plansAsked: planned.length,
		plansFirstTry: planned.filter((each) => each.planApprovedFirstTry).length,
		reviewsAsked: reviewed.length,
		reviewsFirstTry: reviewed.filter((each) => each.reviewApprovedFirstTry)
			.length,
		timed: timed.length,
		waitedMs: sum(timed, (each) => each.waitedMs ?? 0),
		spentMs: sum(
			timed,
			(each) => Date.parse(each.endedAt) - Date.parse(each.startedAt),
		),
		mergeTimed: mergeTimed.length,
		mergeQueuedMs: sum(mergeTimed, (each) => each.merge?.queuedMs ?? 0),
		mergeRanMs: sum(mergeTimed, (each) => each.merge?.ranMs ?? 0),
		used: used.length,
		inputTokens: sum(used, (each) => each.usage?.input ?? 0),
		outputTokens: sum(used, (each) => each.usage?.output ?? 0),
		costed: costed.length,
		cost: sum(costed, (each) => each.usage?.cost?.amount ?? 0),
		workedMs: sum(used, (each) => each.workedMs ?? 0),
		workerCosted: workerCosted.length,
		workerBilled: workerCosted.filter(
			(each) => each.workerSpend?.estimate === false,
		).length,
		workerCost: sum(workerCosted, (each) => each.workerSpend?.dollars ?? 0),
		workerSlotHours: sum(
			workerCosted,
			(each) => each.workerSpend?.slotHours ?? 0,
		),
		sized: sized.length,
		filesChanged: sum(sized, (each) => each.size?.files ?? 0),
		linesAdded: sum(sized, (each) => each.size?.added ?? 0),
		linesRemoved: sum(sized, (each) => each.size?.removed ?? 0),
		failedBy,
		conflictedIn,
		removedFor,
	};
}

function addConflicts(
	into: Record<string, ConflictedFile>,
	file: string,
	more: ConflictedFile,
): void {
	const had = into[file] ?? { conflicts: 0, tasks: 0 };
	into[file] = {
		conflicts: had.conflicts + more.conflicts,
		tasks: had.tasks + more.tasks,
	};
}

/** Tallies added up, as for the bars of a period. */
export function combine(tallies: Tally[]): Tally {
	const total = tally([]);
	for (const each of tallies) {
		for (const key of SUMMED) {
			total[key] += each[key];
		}
		for (const reason of MERGE_FAILURES) {
			total.failedBy[reason] += each.failedBy[reason];
		}
		for (const [file, conflicted] of Object.entries(each.conflictedIn)) {
			addConflicts(total.conflictedIn, file, conflicted);
		}
		for (const reason of ["unsaid", ...REMOVE_REASONS] as const) {
			total.removedFor[reason] += each.removedFor[reason];
		}
	}
	return total;
}

/** Every count in a tally that adds up as a plain number. */
const SUMMED = [
	"batchedMerges",
	"batchGates",
	"merged",
	"removed",
	"clean",
	"questionRounds",
	"reviewRounds",
	"failedMerges",
	"questionsAsked",
	"decisionsSkipped",
	"decisionsOverruled",
	"picksAsked",
	"picksOverturned",
	"picksAmended",
	"plansAsked",
	"plansFirstTry",
	"reviewsAsked",
	"reviewsFirstTry",
	"timed",
	"waitedMs",
	"spentMs",
	"mergeTimed",
	"mergeQueuedMs",
	"mergeRanMs",
	"used",
	"inputTokens",
	"outputTokens",
	"costed",
	"cost",
	"workedMs",
	"workerCosted",
	"workerBilled",
	"workerCost",
	"workerSlotHours",
	"sized",
	"filesChanged",
	"linesAdded",
	"linesRemoved",
] as const;

const MERGE_FAILURES: MergeFailure[] = [
	"conflict",
	"tests_failed",
	"checks_failed",
	"merge_failed",
];

/** A count of 0 for each of `keys`. */
function blank<K extends string>(keys: readonly K[]): Record<K, number> {
	return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}

function grouped<K>(
	outcomes: Outcome[],
	key: (outcome: Outcome) => K,
): [K, Tally][] {
	const groups = Map.groupBy(outcomes, key);
	return [...groups]
		.sort(([, one], [, other]) => other.length - one.length)
		.map(([each, members]) => [each, tally(members)]);
}

function sum<T>(items: T[], count: (item: T) => number): number {
	return items.reduce((total, each) => total + count(each), 0);
}

/** The Monday, UTC, that starts the week `at` falls in. */
function weekOf(at: Date): Date {
	const start = new Date(
		Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()),
	);
	start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
	return start;
}

/** How one check went over the conversations on one skill version. */
interface CheckRate {
	id: string;
	rule: string;
	/** The conversations it applied in. */
	applied: number;
	/** Of `applied`, those where it passed every time. */
	passed: number;
}

/** How the conversations on one splates skill version followed it. */
interface SkillVersion {
	/** Null for conversations whose version is unknown. */
	skill: string | null;
	conversations: number;
	checks: CheckRate[];
}

/** Each skill version's pass rates, the newest version first and unknown last. */
function rates(judged: Judged[]): SkillVersion[] {
	return [...Map.groupBy(judged, (each) => each.skill)]
		.sort(([one], [other]) => newerFirst(one, other))
		.map(([skill, members]) => ({
			skill,
			conversations: members.length,
			checks: CHECKS.map(({ id, rule }) => {
				const applied = members.filter((each) => each.scores[id] !== undefined);
				return {
					id,
					rule,
					applied: applied.length,
					passed: applied.filter((each) => each.scores[id]?.failed === 0)
						.length,
				};
			}),
		}));
}

/** Orders versions newest first, null last. */
function newerFirst(one: string | null, other: string | null): number {
	if (one === null || other === null) {
		return one === other ? 0 : one === null ? 1 : -1;
	}
	// By each number in turn, so `0.0.10` is newer than `0.0.9`.
	const [left, right] = [one, other].map((each) => each.split(".").map(Number));
	for (let i = 0; i < Math.max(left?.length ?? 0, right?.length ?? 0); i += 1) {
		const diff = (right?.[i] ?? 0) - (left?.[i] ?? 0);
		if (diff !== 0 && !Number.isNaN(diff)) {
			return diff;
		}
	}
	return other.localeCompare(one);
}
