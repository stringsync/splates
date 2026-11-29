import { describe, expect, it } from "bun:test";
import { ExclusiveLeases, LeaseRoutes } from "@splates/server/governor";
import { CounterIdProvider } from "core/id";
import { MemoryLogger } from "core/log";
import { FakePs } from "core/system/testing";
import { FakeTimer } from "core/time/testing";
import {
	type ExclusiveOptions,
	type ExclusiveResult,
	exclusive,
	planOf,
} from "./exclusive";

describe("planOf", () => {
	it("runs one command, or baseline and candidate alternating at least 3 times", () => {
		expect(planOf({ ...OPTS, argv: ["bun", "bench"] })).toEqual([
			{ arm: "run", argv: ["bun", "bench"] },
		]);
		const pairs = planOf({ ...OPTS, baseline: "a", candidate: "b", pairs: 1 });
		expect(pairs.map((each) => each.arm)).toEqual([
			"baseline",
			"candidate",
			"baseline",
			"candidate",
			"baseline",
			"candidate",
		]);
		expect(pairs[0]?.argv).toEqual(["sh", "-c", "a"]);
	});

	it("refuses a plan with nothing to run, or half a comparison", () => {
		expect(() => planOf(OPTS)).toThrow("give the benchmark after --");
		expect(() => planOf({ ...OPTS, baseline: "a" })).toThrow(
			"give both --baseline and --candidate",
		);
	});
});

describe("exclusive", () => {
	it("runs a benchmark through a lease and prints its verdict, releasing the lease", async () => {
		const server = served({ now: 1_000_000 });
		const { deps, ps, result } = cli(server.send);
		const code = await exclusive(deps, { ...OPTS, argv: ["bun", "bench"] });
		expect(code).toBe(0);
		expect(ps.getCalls()).toEqual(["bun bench"]);
		// No telemetry was sampled in the fake, so the run cannot be called clean.
		expect(result()).toMatchObject({
			lease: "0",
			exclusive: false,
			state: "inconclusive",
			verdict: "inconclusive",
			runs: [
				{
					arm: "run",
					exitCode: 0,
					verdict: {
						verdict: "inconclusive",
						reasons: [{ rule: "no-telemetry" }],
					},
				},
			],
		});
		expect(server.leases.list()[0]?.state).toBe("inconclusive");
		expect(server.leases.roots()).toEqual([]);
	});

	it("reports a comparison's pairs from the server", async () => {
		const server = served({ now: 1_000_000 });
		const { deps, result } = cli(server.send);
		await exclusive(deps, { ...OPTS, baseline: "old", candidate: "new" });
		expect(result()).toMatchObject({
			runs: [
				{ arm: "baseline" },
				{ arm: "candidate" },
				{ arm: "baseline" },
				{ arm: "candidate" },
				{ arm: "baseline" },
				{ arm: "candidate" },
			],
			comparison: { verdict: "inconclusive", pairs: 3, cleanPairs: 0 },
		});
	});

	it("still runs the benchmark with no server, calling it inconclusive", async () => {
		const { deps, ps, result } = cli((async () => {
			throw new Error("connection refused");
		}) as unknown as typeof fetch);
		const code = await exclusive(deps, { ...OPTS, argv: ["bun", "bench"] });
		expect(code).toBe(0);
		expect(ps.getCalls()).toEqual(["bun bench"]);
		expect(result()).toMatchObject({
			lease: null,
			state: "unjudged",
			verdict: "inconclusive",
			reasons: [{ rule: "no-telemetry" }],
		});
	});
});

const OPTS: ExclusiveOptions = {
	argv: [],
	baseline: "",
	candidate: "",
	pairs: 3,
	label: "",
	dev: "http://localhost:4310",
	json: true,
};

/** A server whose governor is in `observe`, so leases run as Normal and are only judged. */
function served(clock: { now: number }) {
	const leases = new ExclusiveLeases({
		telemetry: { latest: () => null, workloads: () => [] },
		governor: {
			mode: "observe",
			flagsOn: [],
			state: () => ({
				breaker: { tripped: false, last: null, trips: 0 },
				memory: { state: "normal", since: null, why: null },
			}),
		},
		priority: null,
		marker: { write: async () => {} },
		environment: null,
		ids: new CounterIdProvider(),
		timer: new FakeTimer(),
		now: () => clock.now,
		log: new MemoryLogger(),
	});
	const routes = new LeaseRoutes(leases);
	const send = (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(String(input), init);
		const path = new URL(request.url).pathname;
		if (path.endsWith("/runs")) {
			return routes.run(request);
		}
		switch (request.method) {
			case "POST":
				return routes.request(request);
			case "DELETE":
				return routes.release(request);
			default:
				return routes.read(request);
		}
	}) as typeof fetch;
	return { leases, send };
}

function cli(send: typeof fetch) {
	const clock = { now: 1_000_000 };
	const ps = new FakePs();
	const log = new MemoryLogger();
	const result = (): ExclusiveResult =>
		JSON.parse(String(log.entries.at(-1)?.message)) as ExclusiveResult;
	return {
		clock,
		ps,
		log,
		result,
		deps: {
			ps,
			log,
			send,
			timer: new FakeTimer(),
			// Each run takes a second.
			now: () => (clock.now += 1000),
		},
	};
}
