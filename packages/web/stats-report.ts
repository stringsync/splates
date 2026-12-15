import {
	type BoardSeries,
	combine,
	type PeriodId,
	type Stats,
	type Tally,
	type WorkedFrom,
} from "@splates/server/stats/browser";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { type CostRates, costRates } from "./cost-rates";
import { type FlowRates, flowRates } from "./flow-rates";
import {
	type Advice,
	type AdviceId,
	advise,
	decimal,
	percent,
} from "./stats-advice";
import type { DecisionStats } from "./stats-decisions";

export { decimal, percent };

export type StatsReportEvents = { changed: undefined };

/** Where the summary comes from: `splates server`, or a test's own. */
export interface StatsSource {
	stats(period: PeriodId): Promise<Stats>;
}

/** A span of time the page can look at, as its control names it. */
export interface Period {
	id: PeriodId;
	label: string;
	/** How a sentence names it, as in "the day before"; null for all time. */
	span: string | null;
}

/** What the period control offers, shortest first. */
export const PERIODS: Period[] = [
	{ id: "6h", label: "6 hours", span: "6 hours" },
	{ id: "1d", label: "1 day", span: "day" },
	{ id: "3d", label: "3 days", span: "3 days" },
	{ id: "7d", label: "7 days", span: "7 days" },
	{ id: "all", label: "All time", span: null },
];

/** A y-axis: where it tops out, and the values it marks, from 0 up. */
export interface Axis {
	max: number;
	ticks: { at: number; label: string }[];
}

/**
 * The cards that may lead the page, most worth acting on first: those backing
 * what the person said they would do after reading it (let agents decide
 * what they ask, write down what one area draws, and check whether a
 * change helped). The rest always fold away.
 */
export const LEADS: AdviceId[] = ["picks", "course"];

/** How many cards lead the page at most. */
export const LEADING = 2;

/** A figure is charted bar by bar once this many bars have it. */
export const CHARTED = 3;

/**
 * What the Stats page shows of how tasks ended: whether questions are getting
 * rarer, bar by bar, by model and by project. Loads once, and again on `refresh`.
 */
export class StatsReport implements Eventful<StatsReportEvents> {
	private readonly dispatcher = new Dispatcher<StatsReportEvents>();
	readonly events = this.dispatcher.events;

	stats: Stats | null = null;
	/** Why the last load failed, until one succeeds. */
	error: string | null = null;
	/** What the page looks at: 1 day, until the person picks another. */
	period: Period = PERIODS[1] as Period;
	/** The last load asked for, so an earlier one landing late is dropped. */
	private asked = 0;

	constructor(private readonly source: StatsSource) {}

	/** Looks at `period` instead, loading what it covers. */
	choose(period: Period): Promise<void> {
		this.period = period;
		this.dispatcher.dispatch("changed");
		return this.refresh();
	}

	async refresh(): Promise<void> {
		const asked = ++this.asked;
		if (this.error !== null) {
			// Read again after a failure: the page says it is reading once more.
			this.error = null;
			this.dispatcher.dispatch("changed");
		}
		try {
			const stats = await this.source.stats(this.period.id);
			if (asked !== this.asked) {
				return;
			}
			this.stats = stats;
			this.error = null;
		} catch (error) {
			if (asked !== this.asked) {
				return;
			}
			this.error = messageOf(error);
		}
		this.dispatcher.dispatch("changed");
	}

	/** Whether any task has ended since outcomes were first written. */
	get empty(): boolean {
		return this.stats !== null && this.stats.since === null;
	}

	/** How many tasks ended in the period, merged or removed. */
	get ended(): number {
		const tally = combine(this.stats?.buckets ?? []);
		return tally.merged + tally.removed;
	}

	get buckets(): Bucket[] {
		const weekly = this.period.id === "all";
		return (this.stats?.buckets ?? []).map((bucket) => ({
			start: bucket.start,
			label: weekly
				? `Week of ${bucket.start.slice(0, 10)}`
				: new Date(bucket.start).toLocaleString(undefined, {
						weekday: "short",
						hour: "numeric",
						minute: "2-digit",
					}),
			ended: bucket.merged + bucket.removed,
			questionsPerTask: questionsPerTask(bucket),
		}));
	}

	/** The y-axis for questions per task: a round number above the highest bar. */
	get questionsAxis(): Axis {
		return axis(
			Math.max(
				0,
				...this.buckets.map((bucket) => bucket.questionsPerTask ?? 0),
			),
		);
	}

	/**
	 * The cards worth acting on first: of `LEADS`, in its order, those with
	 * an act, at most `LEADING` of them.
	 */
	get lead(): Advice[] {
		const advice = this.advice;
		return LEADS.flatMap((id) =>
			advice.filter((each) => each.id === id && each.act !== null),
		).slice(0, LEADING);
	}

	/** Every card not leading, in `advise`'s order, folded away on the page. */
	get rest(): Advice[] {
		const lead = this.lead.map((each) => each.id);
		return this.advice.filter((each) => !lead.includes(each.id));
	}

	/** Whether `value` has enough bars to chart, `CHARTED` or more. */
	charted(value: (bucket: Bucket) => number | null): boolean {
		return (
			this.buckets.filter((bucket) => value(bucket) !== null).length >= CHARTED
		);
	}

	/** What the period says to change, a card a figure. */
	get advice(): Advice[] {
		return advise({
			period: combine(this.stats?.buckets ?? []),
			previous: this.stats?.previous ?? null,
			span: this.period.span ?? this.period.label,
		});
	}

	/** What a task cost, over the period and bar by bar; null until loaded. */
	get cost(): CostRates | null {
		return this.stats === null ? null : costRates(this.stats, this.buckets);
	}

	/** How fast tasks close and merges land; null until loaded. */
	get flow(): FlowRates | null {
		return this.stats === null
			? null
			: flowRates(this.stats, this.period, this.buckets);
	}

	/** Tasks ended bar by bar by board, the board with the most first. */
	get boards(): BoardSeries[] {
		// A stand-in server can leave these out.
		return this.stats?.boards ?? [];
	}

	/** Skipped vs asked questions and overrules over the period; null until loaded. */
	get decisions(): DecisionStats | null {
		if (this.stats === null) {
			return null;
		}
		const rawBuckets = this.stats.buckets ?? [];
		const labels = this.buckets;
		const bars = rawBuckets.map((bucket, index) => ({
			start: bucket.start,
			label: labels[index]?.label ?? bucket.start,
			skipped: bucket.decisionsSkipped ?? 0,
			asked: bucket.questionsAsked ?? 0,
			overruled: bucket.decisionsOverruled ?? 0,
		}));
		const total = combine(rawBuckets);
		const previous = this.stats.previous ?? null;
		return {
			bars,
			skipped: total.decisionsSkipped ?? 0,
			asked: total.questionsAsked ?? 0,
			overruled: total.decisionsOverruled ?? 0,
			previousSkipped:
				previous === null ? null : (previous.decisionsSkipped ?? 0),
			previousAsked: previous === null ? null : (previous.questionsAsked ?? 0),
		};
	}

	/** Tasks ended in the as long a span before; null for all time or until loaded. */
	get endedBefore(): number | null {
		const previous = this.stats?.previous ?? null;
		return previous === null ? null : previous.merged + previous.removed;
	}

	/** Share of Plan gates approved cleanly on the first try; null when none were answered. */
	get planFirstTryShare(): number | null {
		return planFirstTryShare(combine(this.stats?.buckets ?? []));
	}

	/** Share of Ready to merge gates approved cleanly on the first try; null when none were answered. */
	get reviewFirstTryShare(): number | null {
		return reviewFirstTryShare(combine(this.stats?.buckets ?? []));
	}

	get models(): Row[] {
		return (this.stats?.models ?? []).map((each) =>
			row(each.model ?? "Unknown", each),
		);
	}

	/** By where the person worked each task from; "No prompts" for none said from the page. */
	get devices(): Row[] {
		return (this.stats?.devices ?? []).map((each) =>
			row(
				each.device === null ? "No prompts" : DEVICE_NAMES[each.device],
				each,
			),
		);
	}

	get projects(): Row[] {
		return (this.stats?.projects ?? []).map((each) =>
			row(projectName(each.project), each),
		);
	}
}

function projectName(root: string): string {
	return root.split("/").filter(Boolean).at(-1) ?? root;
}

/** What a device row reads as. */
const DEVICE_NAMES: Record<WorkedFrom, string> = {
	phone: "Phone",
	desktop: "Desktop",
	both: "Phone and desktop",
};

/** One bar of the trend, for its height and its tooltip. */
export interface Bucket {
	start: string;
	/** When it starts, as a person reads it: `Week of 2026-10-12`, `Tue 3:00 PM`. */
	label: string;
	ended: number;
	/** Question rounds over every task ended in it; null when none did. */
	questionsPerTask: number | null;
}

/** A model, device or project, with its figures over the period. */
export interface Row {
	name: string;
	ended: number;
	questionsPerTask: number | null;
	reviewsPerTask: number | null;
	removedShare: number | null;
	/** Of the questions offering the agent's pick, the share you answered otherwise. */
	overturnedShare: number | null;
	/** Of answered Plan gates, the share approved cleanly on the first try. */
	planFirstTryShare: number | null;
	/** Of answered Ready to merge gates, the share approved cleanly on the first try. */
	reviewFirstTryShare: number | null;
	/** Dollars a task cost, over those whose agent said; null when none did. */
	costPerTask: number | null;
	/** Milliseconds from add to end, averaged over tasks with recorded timing. */
	durationPerTask: number | null;
	/** How long a task's agent worked, in milliseconds, over those with usage kept. */
	workedPerTask: number | null;
	/** What made workers cost its tasks in all; null when none ran on one. */
	workers: {
		dollars: number;
		slotHours: number;
		/** True when any of it is at list price rather than billed. */
		estimate: boolean;
	} | null;
	/** Lines added and removed per task, over those whose diff size was kept. */
	linesPerTask: number | null;
}

/**
 * An axis from 0 to the first round number at or above `top`, 1, 2 or 5
 * times a power of ten, marked at 0, halfway and the top.
 */
export function axis(top: number): Axis {
	const power = top <= 0 ? 1 : 10 ** Math.floor(Math.log10(top));
	const step = [1, 2, 5, 10].find((each) => each * power >= top) ?? 10;
	const max = step * power;
	return {
		max,
		// Exact, as `0.25`, where the bars' own figures round to one place.
		ticks: [0, max / 2, max].map((at) => ({
			at,
			label: String(Number(at.toFixed(4))),
		})),
	};
}

function row(name: string, tally: Tally): Row {
	const ended = tally.merged + tally.removed;
	return {
		name,
		ended,
		questionsPerTask: questionsPerTask(tally),
		reviewsPerTask: ended === 0 ? null : tally.reviewRounds / ended,
		removedShare: removedShare(tally),
		overturnedShare: overturnedShare(tally),
		planFirstTryShare: planFirstTryShare(tally),
		reviewFirstTryShare: reviewFirstTryShare(tally),
		costPerTask: tally.costed === 0 ? null : tally.cost / tally.costed,
		durationPerTask: tally.timed === 0 ? null : tally.spentMs / tally.timed,
		workedPerTask: tally.used === 0 ? null : tally.workedMs / tally.used,
		workers:
			tally.workerCosted === 0
				? null
				: {
						dollars: tally.workerCost,
						slotHours: tally.workerSlotHours,
						estimate: tally.workerBilled < tally.workerCosted,
					},
		linesPerTask:
			tally.sized === 0
				? null
				: (tally.linesAdded + tally.linesRemoved) / tally.sized,
	};
}

function overturnedShare(tally: Tally): number | null {
	return tally.picksAsked === 0
		? null
		: tally.picksOverturned / tally.picksAsked;
}

function planFirstTryShare(tally: Tally): number | null {
	return tally.plansAsked === 0 ? null : tally.plansFirstTry / tally.plansAsked;
}

function reviewFirstTryShare(tally: Tally): number | null {
	return tally.reviewsAsked === 0
		? null
		: tally.reviewsFirstTry / tally.reviewsAsked;
}

function questionsPerTask(tally: Tally): number | null {
	const ended = tally.merged + tally.removed;
	return ended === 0 ? null : tally.questionRounds / ended;
}

function removedShare(tally: Tally): number | null {
	const ended = tally.merged + tally.removed;
	return ended === 0 ? null : tally.removed / ended;
}
