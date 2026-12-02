import { beforeEach, describe, expect, it } from "bun:test";
import type { Resource } from "core/disposable";
import { MemoryLogger } from "core/log";
import { FakePs } from "core/system/testing";
import { Duration, type Timer } from "core/time";
import { FakeClock, FakeTimer } from "core/time/testing";
import { EXIT } from "../exit";
import { REFUSED, RESTART, supervise } from "./supervise";

describe("supervise, crashed", () => {
	let ps: FakePs;
	let clock: FakeClock;
	let pauses: number[];
	// Each pause passes at once, noted in seconds.
	const timer: Timer = {
		setTimeout(callback, delay): Resource {
			pauses.push(delay.secs);
			queueMicrotask(callback);
			return { dispose() {} };
		},
		setInterval(): Resource {
			return { dispose() {} };
		},
	};
	beforeEach(() => {
		ps = new FakePs();
		ps.args = ["server"];
		clock = new FakeClock();
		pauses = [];
	});

	// Each run ends with its code, after serving for its seconds.
	const running = (...runs: [code: number, secs: number][]) => {
		ps.simulate(async () => {
			const [code, secs] = runs.shift() ?? [130, 0];
			clock.advance(Duration.secs(secs));
			return code;
		});
	};

	it("records requested restarts as well as crashes, including how long the server served", async () => {
		const log = new MemoryLogger();
		running([RESTART, 120], [130, 10]);

		expect(await supervise(ps, { timer, clock, log })).toBe(130);
		expect(log.entries.map((entry) => entry.message)).toEqual([
			"splates server exited (75) after 2m 00s",
			"splates server exited (130) after 10.0s",
		]);
	});

	it("starts a crashed server again, waiting twice as long each time", async () => {
		running([139, 0], [137, 0], [139, 0], [130, 0]);

		expect(await supervise(ps, { timer, clock })).toBe(130);
		expect(ps.getCalls()).toHaveLength(4);
		expect(pauses).toEqual([2, 4, 8]);
	});

	it("gives up after five crashes in a row, each before it served a minute", async () => {
		running([139, 0], [139, 0], [139, 30], [139, 0], [139, 0], [0, 0]);

		expect(await supervise(ps, { timer, clock })).toBe(139);
		expect(ps.getCalls()).toHaveLength(5);
		expect(pauses).toEqual([2, 4, 8, 16]);
	});

	it.each([
		[REFUSED, EXIT.usage],
		[EXIT.no_secret_store, EXIT.no_secret_store],
	])(
		"does not restart a server refusing with fatal code %s",
		async (code, returned) => {
			running([code, 0], [0, 0]);

			expect(await supervise(ps, { timer, clock })).toBe(returned);
			expect(ps.getCalls()).toHaveLength(1);
			expect(pauses).toEqual([]);
		},
	);

	it("restarts a server that exits with code 1 from an uncaught error", async () => {
		running([1, 0], [130, 0]);

		expect(await supervise(ps, { timer, clock })).toBe(130);
		expect(ps.getCalls()).toHaveLength(2);
		expect(pauses).toEqual([2]);
	});

	it("starts a new row of crashes after a server that served a while", async () => {
		running(
			[139, 0],
			[139, 0],
			[139, 0],
			[139, 0],
			[139, 120],
			[139, 0],
			[130, 0],
		);

		expect(await supervise(ps, { timer, clock })).toBe(130);
		expect(ps.getCalls()).toHaveLength(7);
		expect(pauses).toEqual([2, 4, 8, 16, 2, 4]);
	});

	it.each([
		["the page shuts it down", 0],
		["Ctrl-C reaches it alone", 130],
		["a SIGTERM reaches it alone", 143],
	])("ends, without starting it again, when %s", async (_, code) => {
		ps.simulate(async () => code);

		expect(await supervise(ps, { timer, clock })).toBe(code);
		expect(ps.getCalls()).toHaveLength(1);
		expect(pauses).toEqual([]);
	});

	it("ends when Ctrl-C ended a server with another code", async () => {
		ps.simulate(async () => {
			ps.dispatch("SIGINT");
			return 1;
		});

		expect(await supervise(ps, { timer: new FakeTimer(), clock })).toBe(1);
		expect(ps.getCalls()).toHaveLength(1);
	});

	it("ends at once on a Ctrl-C during the pause after a crash", async () => {
		ps.simulate(async () => 139);
		// The pause never passes on its own; Ctrl-C comes once it begins.
		const pausing: Timer = {
			...timer,
			setTimeout(): Resource {
				queueMicrotask(() => ps.dispatch("SIGINT"));
				return { dispose() {} };
			},
		};

		expect(await supervise(ps, { timer: pausing, clock })).toBe(130);
		expect(ps.getCalls()).toHaveLength(1);
	});

	it("restarts from the page at once, without a pause", async () => {
		running([RESTART, 0], [130, 0]);

		await supervise(ps, { timer, clock });
		expect(ps.getCalls()).toHaveLength(2);
		expect(pauses).toEqual([]);
	});

	it.each([
		["darwin", "caffeinate -ims -w 4242"],
		[
			"linux",
			"systemd-inhibit --what=sleep:idle --who=splates --why=splates server is serving tail --pid=4242 -f /dev/null",
		],
	] as const)(
		"keeps %s awake while it runs, and lets it sleep once it ends",
		async (platform, command) => {
			running([130, 0]);
			ps.platform = platform;
			ps.pid = 4242;
			const started: string[] = [];
			const start = ps.start.bind(ps);
			ps.start = (argv, opts) => {
				started.push(argv.join(" "));
				return start(argv, opts);
			};

			await supervise(ps, { awake: true, timer, clock });
			expect(started).toEqual([command]);
			expect(ps.getChildren()[0]?.signals).toEqual(["SIGTERM"]);
		},
	);

	it("serves on, saying so, when nothing can keep it awake", async () => {
		running([130, 0]);
		ps.platform = "linux";
		ps.start = () => {
			throw new Error("systemd-inhibit: not found");
		};
		const said: unknown[] = [];
		const log = { info() {}, error: (message: unknown) => said.push(message) };

		expect(await supervise(ps, { awake: true, timer, clock, log })).toBe(130);
		expect(ps.getCalls()).toHaveLength(1);
		expect(said).toEqual([
			"systemd-inhibit could not start, so the machine may sleep: Error: systemd-inhibit: not found",
		]);
	});

	it("keeps nothing awake unless asked", async () => {
		running([130, 0]);

		await supervise(ps, { timer, clock });
		expect(ps.getChildren()).toEqual([]);
	});
});
