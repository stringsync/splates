import { DEFAULT_PORT } from "@splates/server/server";
import type { Logger } from "core/log";
import type { Ps } from "core/system";
import { Duration, type Timer } from "core/time";

/** How often a lease is beaten, well inside the server's 10 s. */
export const BEAT_EVERY = Duration.secs(2);

/** The fewest pairs a comparison runs. */
export const MIN_PAIRS = 3;

/**
 * `splates exclusive`: asks the server for an exclusive lease, waits while
 * it clears the machine, runs the benchmark (or baseline and candidate,
 * alternating), reports each run to be judged, releases the lease and prints
 * the verdict. Resolves with the exit code: the benchmark's for one run,
 * 0 for a comparison whose runs all exited 0, else 1.
 */
export async function exclusive(
	deps: ExclusiveDeps,
	opts: ExclusiveOptions,
): Promise<number> {
	const plan = planOf(opts);
	const url =
		opts.dev ||
		deps.ps.env("SPLATES_DEV") ||
		`http://localhost:${DEFAULT_PORT}`;
	const server = new LeaseClient(url, deps.send);
	const say = (line: string) => {
		if (!opts.json) {
			deps.log.error(line);
		}
	};
	const label = opts.label || labelOf(opts);

	let lease: LeaseView | null;
	try {
		lease = await server.request(label, deps.ps.pid);
	} catch (error) {
		// No server, no telemetry: the benchmark still runs, but never counts.
		say(
			`splates exclusive: splates server at ${url} gave no lease (${error instanceof Error ? error.message : String(error)}); running unjudged`,
		);
		const runs = await runAll(plan, deps, null);
		return finish(
			{
				lease: null,
				exclusive: false,
				state: "unjudged",
				verdict: "inconclusive",
				reasons: [
					{
						rule: "no-telemetry",
						at: deps.now(),
						detail: "no splates server gave a lease, so no telemetry was read",
					},
				],
				runs: runs.map((run) => ({
					arm: run.arm,
					ms: run.end - run.start,
					exitCode: run.exitCode,
					verdict: { verdict: "inconclusive", reasons: [] },
				})),
				comparison: null,
			},
			runs,
			deps,
			opts,
		);
	}

	const id = lease.id;
	let latest: LeaseView = lease;
	const stop = new AbortController();
	const beating = deps.timer.setInterval(() => {
		void server
			.beat(id)
			.then((view) => {
				if (view !== null) {
					latest = view;
				}
				if (
					view === null ||
					["inconclusive", "cancelled"].includes(view.state)
				) {
					stop.abort(new Error(view?.why ?? "the lease is gone"));
				}
			})
			.catch(() => {});
	}, BEAT_EVERY);
	const interrupted = deps.ps.on("SIGINT", () => {
		void server.release(id).finally(() => deps.ps.exit(130));
	});
	try {
		let told = "";
		while (latest.state === "queued" || latest.state === "draining") {
			if (latest.why !== told) {
				told = latest.why;
				say(`splates exclusive: ${latest.label}: ${latest.why}`);
			}
			await new Promise<void>((resolve) =>
				deps.timer.setTimeout(resolve, Duration.secs(1)),
			);
			latest = (await server.beat(id)) ?? latest;
		}
		const runs =
			latest.state === "running"
				? await runAll(plan, deps, { server, id, signal: stop.signal, say })
				: [];
		if (runs.length === 0) {
			say(`splates exclusive: ${latest.label}: ${latest.why}; not run`);
		}
		const released = (await server.release(id)) ?? latest;
		return finish(
			{
				lease: id,
				exclusive: released.exclusive,
				state: released.state,
				verdict: released.verdict ?? "inconclusive",
				reasons: released.reasons,
				runs: released.runs,
				comparison: released.comparison,
			},
			runs,
			deps,
			opts,
		);
	} finally {
		beating.dispose();
		interrupted.dispose();
	}
}

export interface ExclusiveOptions {
	/** The benchmark to run, as argv; empty with `baseline` and `candidate`. */
	argv: string[];
	/** Shell commands run alternately, baseline first, `pairs` times each. */
	baseline: string;
	candidate: string;
	pairs: number;
	label: string;
	dev: string;
	json: boolean;
}

export interface ExclusiveDeps {
	ps: Ps;
	log: Logger;
	send: typeof fetch;
	timer: Timer;
	now: () => number;
}

/** What `splates exclusive` prints at the end, as the server's lease reads. */
export interface ExclusiveResult {
	lease: string | null;
	exclusive: boolean;
	state: string;
	verdict: "clean" | "inconclusive";
	reasons: { rule: string; at: number; detail: string }[];
	runs: {
		arm: string;
		ms: number;
		exitCode: number;
		verdict: { verdict: string; reasons: { rule: string; detail: string }[] };
	}[];
	comparison: unknown;
}

interface LeaseView {
	id: string;
	label: string;
	state: string;
	exclusive: boolean;
	place: number | null;
	why: string;
	reasons: ExclusiveResult["reasons"];
	runs: ExclusiveResult["runs"];
	comparison: unknown;
	verdict: "clean" | "inconclusive" | null;
}

type Arm = "run" | "baseline" | "candidate";

interface Planned {
	arm: Arm;
	argv: string[];
}

interface Ran {
	arm: Arm;
	start: number;
	end: number;
	exitCode: number;
}

/** The runs in order: the one command, or baseline and candidate alternating. */
export function planOf(opts: ExclusiveOptions): Planned[] {
	const comparing = opts.baseline !== "" || opts.candidate !== "";
	if (comparing) {
		if (opts.baseline === "" || opts.candidate === "" || opts.argv.length > 0) {
			throw new Error(
				"give both --baseline and --candidate, and no command after --, to compare",
			);
		}
		const pairs = Math.max(MIN_PAIRS, opts.pairs);
		return Array.from({ length: pairs }, () => [
			{ arm: "baseline" as const, argv: ["sh", "-c", opts.baseline] },
			{ arm: "candidate" as const, argv: ["sh", "-c", opts.candidate] },
		]).flat();
	}
	if (opts.argv.length === 0) {
		throw new Error(
			"give the benchmark after --, as `splates exclusive -- bun run bench`",
		);
	}
	return [{ arm: "run", argv: opts.argv }];
}

async function runAll(
	plan: readonly Planned[],
	deps: ExclusiveDeps,
	lease: {
		server: LeaseClient;
		id: string;
		signal: AbortSignal;
		say: (line: string) => void;
	} | null,
): Promise<Ran[]> {
	const runs: Ran[] = [];
	for (const [at, planned] of plan.entries()) {
		if (lease?.signal.aborted) {
			lease.say(
				`splates exclusive: stopped before run ${at + 1} of ${plan.length}: ${String(lease.signal.reason?.message ?? lease.signal.reason)}`,
			);
			break;
		}
		const start = deps.now();
		const { exitCode } = await deps.ps
			.spawn(planned.argv, lease === null ? {} : { signal: lease.signal })
			.catch(() => ({ exitCode: 1 }));
		const ran = { arm: planned.arm, start, end: deps.now(), exitCode };
		runs.push(ran);
		await lease?.server.run(lease.id, ran).catch(() => null);
	}
	return runs;
}

function finish(
	result: ExclusiveResult,
	runs: readonly Ran[],
	deps: ExclusiveDeps,
	opts: ExclusiveOptions,
): number {
	if (opts.json) {
		deps.log.info(JSON.stringify(result));
	} else {
		deps.log.info(summaryOf(result));
	}
	if (runs.length === 0) {
		return 1;
	}
	const single = runs.length === 1 && runs[0]?.arm === "run";
	return single
		? (runs[0]?.exitCode ?? 1)
		: runs.every((run) => run.exitCode === 0)
			? 0
			: 1;
}

/** The verdict in lines a person reads. */
export function summaryOf(result: ExclusiveResult): string {
	const lines = [
		`${result.verdict}${result.exclusive ? "" : " (not exclusive: ran as Normal)"}`,
	];
	for (const reason of result.reasons) {
		lines.push(`  ${reason.rule}: ${reason.detail}`);
	}
	for (const [at, run] of result.runs.entries()) {
		lines.push(
			`  run ${at + 1} ${run.arm}: ${run.ms} ms, exit ${run.exitCode}, ${run.verdict.verdict}${run.verdict.reasons.length === 0 ? "" : ` (${run.verdict.reasons.map((each) => each.rule).join(", ")})`}`,
		);
	}
	const comparison = result.comparison as {
		verdict: string;
		reason: string | null;
		cleanPairs: number;
		pairs: number;
		medianDiffMs: number | null;
		spread: { min: number; max: number } | null;
	} | null;
	if (comparison !== null) {
		lines.push(
			`  comparison ${comparison.verdict}: ${comparison.cleanPairs} of ${comparison.pairs} pairs clean${comparison.medianDiffMs === null ? "" : `, candidate ${comparison.medianDiffMs >= 0 ? "+" : ""}${comparison.medianDiffMs} ms median`}${comparison.spread === null ? "" : ` (spread ${comparison.spread.min} to ${comparison.spread.max} ms)`}${comparison.reason === null ? "" : `; ${comparison.reason}`}`,
		);
	}
	return lines.join("\n");
}

function labelOf(opts: ExclusiveOptions): string {
	return opts.argv.length > 0
		? opts.argv.join(" ").slice(0, 80)
		: `${opts.baseline} vs ${opts.candidate}`.slice(0, 80);
}

/** `/api/governor/leases`, as `splates exclusive` calls it. */
class LeaseClient {
	constructor(
		private readonly url: string,
		private readonly send: typeof fetch,
	) {}

	request(label: string, pid: number): Promise<LeaseView> {
		return this.#call("POST", "", { label, pid }).then((view) => {
			if (view === null) {
				throw new Error("the server refused the lease");
			}
			return view as LeaseView;
		});
	}

	async beat(id: string): Promise<LeaseView | null> {
		return (await this.#call(
			"GET",
			`?id=${encodeURIComponent(id)}`,
		)) as LeaseView | null;
	}

	async run(id: string, ran: Ran): Promise<unknown> {
		return this.#call("POST", "/runs", { id, ...ran });
	}

	async release(id: string): Promise<LeaseView | null> {
		return (await this.#call(
			"DELETE",
			`?id=${encodeURIComponent(id)}`,
		)) as LeaseView | null;
	}

	async #call(method: string, path: string, json?: unknown): Promise<unknown> {
		// The server refuses a request from any other origin than its own.
		const response = await this.send(
			new URL(`/api/governor/leases${path}`, this.url).toString(),
			{
				method,
				headers: { origin: this.url, "content-type": "application/json" },
				...(json === undefined ? {} : { body: JSON.stringify(json) }),
			},
		);
		if (response.status === 404) {
			return null;
		}
		if (!response.ok) {
			throw new Error(`${response.status} ${await response.text()}`);
		}
		return response.json();
	}
}
