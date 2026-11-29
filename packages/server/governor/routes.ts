import type { Log } from "../storage";
import { ATTRIBUTIONS, CATEGORY_LABELS } from "./attribution";
import type { MergeFact } from "./merges";
import type { BottleneckSampler } from "./sampler";
import { mergesIn, type Scorecard, scorecard } from "./scorecard";
import type { WatchdogVerdict } from "./watchdogs";
import type { BottleneckWindow } from "./windows";

/** How far back a read looks when it names no `since`. */
export const READ_DAYS_DEFAULT = 14;

type Handler = (request: Request) => Promise<Response>;

/**
 * The read-only API the Resources page and the checkpoint reports read:
 * the windows, what each live task waits on now, and the scorecard with
 * its watchdogs.
 */
export class BottleneckRoutes {
	constructor(
		private readonly deps: {
			sampler: BottleneckSampler;
			windows: Log<BottleneckWindow>;
			/** Every project's merges, oldest first. */
			merges: () => Promise<MergeFact[]>;
			now?: () => number;
		},
	) {}

	/** `GET /api/governor/bottlenecks?since=<iso>&until=<iso>`: the windows in range, the one under way last. */
	readonly windows: Handler = async (request) => {
		const range = rangeOf(request, this.#now());
		const windows = await this.#windows(range);
		return Response.json({
			categories: ATTRIBUTIONS.map((id) => ({
				id,
				label: CATEGORY_LABELS[id],
			})),
			windows,
		});
	};

	/** `GET /api/governor/bottlenecks/now`: each live task's category, the held starts and the window under way. */
	readonly current: Handler = async () =>
		Response.json({
			...this.deps.sampler.now(),
			window: this.deps.sampler.open(),
		});

	/** `GET /api/governor/scorecard?since=<iso>&until=<iso>`: legacy against active, and the watchdogs. */
	readonly scorecard: Handler = async (request) => {
		const { card, watchdogs } = await this.judged(
			rangeOf(request, this.#now()),
		);
		return Response.json({ ...card, tag: this.deps.sampler.tag(), watchdogs });
	};

	/**
	 * The scorecard over `range` (the default read's when unsaid) and every
	 * watchdog's verdict now, as the breaker checks them while `active`.
	 */
	async judged(
		range: { since: number; until: number } = rangeOf(
			new Request("http://governor/"),
			this.#now(),
		),
	): Promise<{ card: Scorecard; watchdogs: WatchdogVerdict[] }> {
		const now = this.#now();
		const [windows, merges] = await Promise.all([
			this.#windows(range),
			this.deps.merges(),
		]);
		const card = scorecard(windows, merges, now);
		const open = this.deps.sampler.open();
		const watchdogs = this.deps.sampler.watchdogs.verdicts({
			now,
			card,
			windowMerges: open === null ? [] : mergesIn(open, merges),
		});
		return { card, watchdogs };
	}

	/** Every project's merges, oldest first. */
	merges(): Promise<MergeFact[]> {
		return this.deps.merges();
	}

	/** The windows kept and the one under way, oldest first. */
	async allWindows(): Promise<BottleneckWindow[]> {
		const open = this.deps.sampler.open();
		return [
			...(await this.deps.windows.replay()),
			...(open === null ? [] : [open]),
		];
	}

	#now(): number {
		return (this.deps.now ?? Date.now)();
	}

	async #windows({
		since,
		until,
	}: {
		since: number;
		until: number;
	}): Promise<BottleneckWindow[]> {
		return (await this.allWindows()).filter(
			(window) =>
				Date.parse(window.end) > since && Date.parse(window.start) < until,
		);
	}
}

function rangeOf(
	request: Request,
	now: number,
): { since: number; until: number } {
	const params = new URL(request.url).searchParams;
	const since = Date.parse(params.get("since") ?? "");
	const until = Date.parse(params.get("until") ?? "");
	return {
		since: Number.isNaN(since) ? now - READ_DAYS_DEFAULT * 86_400_000 : since,
		until: Number.isNaN(until) ? Number.POSITIVE_INFINITY : until,
	};
}
