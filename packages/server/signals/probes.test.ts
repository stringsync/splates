import { beforeEach, describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeTimer } from "core/time/testing";
import { MemoryStorage } from "../storage/testing";
import { Probes } from "./probes";
import { SignalBook } from "./signal-book";
import { type ProbeAsk, payloadOf } from "./testing";
import type { SignalProbe } from "./types";

const HOUR = 3_600_000;

describe("Probes", () => {
	let timer: FakeTimer;
	let now: number;
	let book: SignalBook;
	let exits: number[];
	let outputs: string[];
	let ran: string[];
	let raised: { name: string; payload: unknown }[];
	let waiting: number;
	let busy: boolean;
	let expired: string[];
	let failed: string[];
	let started: string[];
	let shown: SignalProbe[];
	let probes: Probes;

	const make = () =>
		new Probes({
			book,
			shell: async (script, cwd) => {
				ran.push(`${cwd}: ${script}`);
				return {
					exitCode: exits.shift() ?? 1,
					stdout: outputs.shift() ?? "",
					stderr: "",
				};
			},
			busy: async () => busy,
			raise: async (name, _by, payload) => {
				raised.push({ name, payload });
				// A raise delivers to, and so ends, every wait on it.
				waiting = 0;
			},
			subscriptions: async () => waiting,
			remove: async (name, reason) => {
				expired.push(`${name}: ${reason}`);
				waiting = 0;
			},
			failed: async (name, reason) => {
				failed.push(`${name}: ${reason}`);
			},
			started: async (name) => {
				started.push(name);
			},
			show: async (probe) => {
				shown.push(probe);
			},
			now: () => now,
			timer,
			log: new MemoryLogger(),
		});

	beforeEach(() => {
		timer = new FakeTimer();
		now = Date.parse("2026-11-19T12:00:00Z");
		book = new SignalBook(
			new MemoryStorage().document("signals.json"),
			() => now,
		);
		exits = [];
		outputs = [];
		ran = [];
		raised = [];
		waiting = 0;
		busy = false;
		expired = [];
		failed = [];
		started = [];
		shown = [];
		probes = make();
	});

	const ask: ProbeAsk = {
		name: "aws.stack-ready",
		description: "stack up",
		script: "check-stack",
		everyMs: 5 * 60_000,
		timeoutMs: 6 * HOUR,
		cwd: "/repo",
		conversation: "c1",
	};

	/** Fires the pending scheduled run, the shortest timeout, and lets it finish. */
	const tick = async () => {
		const pending = timer.timeouts
			.map((entry, index) => ({ entry, index }))
			.filter(({ entry }) => !entry.disposed)
			.sort((one, two) => one.entry.delay.ms - two.entry.delay.ms);
		const first = pending[0];
		if (first !== undefined && first.entry.delay.ms < HOUR) {
			timer.fireTimeout(first.index);
		}
		await new Promise((resolve) => setTimeout(resolve, 0));
		await (probes as unknown as { queue: Map<string, Promise<void>> }).queue
			.get(ask.name)
			?.catch(() => {});
	};

	const last = () => shown.at(-1);

	it("idles until a wait subscribes, then runs at once in the main tree", async () => {
		await probes.start(ask);
		expect(ran).toEqual([]);
		expect(last()?.state).toBe("idle");

		waiting = 1;
		await probes.subscribed(ask.name);

		expect(ran).toEqual(["/repo: check-stack"]);
		expect(last()).toMatchObject({ state: "running", passed: false, count: 1 });
	});

	it("raises on the edge from failing to passing, with stdout and checkedAt", async () => {
		waiting = 1;
		exits = [1, 0];
		outputs = ["", '{"status":"UPDATE_COMPLETE"}'];
		await probes.start(ask);
		expect(raised).toEqual([]);

		await tick();

		expect(raised).toEqual([
			{
				name: ask.name,
				payload: {
					status: "UPDATE_COMPLETE",
					checkedAt: "2026-11-19T12:00:00.000Z",
				},
			},
		]);
		expect(last()?.state).toBe("raised");
	});

	it("raises on a wait's first run when it passes", async () => {
		waiting = 1;
		exits = [0];
		await probes.start(ask);

		expect(raised).toHaveLength(1);
		expect(last()?.state).toBe("raised");
	});

	it("keeps running after a raise while something still subscribes, raising no more while it passes", async () => {
		const always = new Probes({
			book,
			shell: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			busy: async () => false,
			raise: async (name, _by, payload) => {
				raised.push({ name, payload });
			},
			subscriptions: async () => 1,
			remove: async () => {},
			show: async (probe) => {
				shown.push(probe);
			},
			now: () => now,
			timer,
			log: new MemoryLogger(),
		});
		probes = always;
		await always.start(ask);
		await tick();
		await tick();

		expect(raised).toHaveLength(1);
		expect(last()).toMatchObject({ state: "running", count: 3 });
	});

	it("ends orphaned once its last subscription is gone, without running again", async () => {
		waiting = 1;
		await probes.start(ask);
		waiting = 0;

		await tick();

		expect(ran).toHaveLength(1);
		expect(last()?.state).toBe("orphaned");
	});

	it("skips a scheduled run while the machine is busy", async () => {
		waiting = 1;
		await probes.start(ask);
		busy = true;

		await tick();

		expect(ran).toHaveLength(1);
		expect(last()?.state).toBe("running");
	});

	it("times out at its deadline, waking its waits", async () => {
		waiting = 1;
		await probes.start(ask);
		now += 6 * HOUR;
		timer.fireTimeouts();
		await tick();

		expect(expired).toEqual([`${ask.name}: probe timed out`]);
		expect(last()?.state).toBe("timed out");
	});

	it("is replaced by a new probe on the same signal, its waits removed", async () => {
		waiting = 1;
		await probes.start(ask);
		await probes.start({ ...ask, script: "check-stack --v2" });

		expect(shown.map((each) => `${each.script} ${each.state}`)).toContain(
			"check-stack replaced",
		);
		expect(expired).toEqual([`${ask.name}: probe replaced`]);
		expect(last()?.state).toBe("idle");
	});

	it("stops when the person stops it", async () => {
		waiting = 1;
		await probes.start(ask);
		await probes.stop(ask.name);

		expect(expired).toEqual([`${ask.name}: probe stopped`]);
		expect(last()?.state).toBe("stopped");
		expect(await book.probe(ask.name)).toMatchObject({ state: "stopped" });
	});

	it("polls now when the person asks, busy machine or not, and restarts the interval", async () => {
		waiting = 1;
		await probes.start(ask);
		busy = true;
		now += 60_000;

		const polled = await probes.pollNow(ask.name);

		expect(ran).toHaveLength(2);
		expect(polled).toMatchObject({ state: "running", count: 2 });
		expect(polled.next).toBe(new Date(now + ask.everyMs).toISOString());
	});

	it("fires on a poll-now pass even when the last poll passed", async () => {
		const always = new Probes({
			book,
			shell: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			busy: async () => false,
			raise: async (name, _by, payload) => {
				raised.push({ name, payload });
			},
			subscriptions: async () => 1,
			remove: async () => {},
			show: async (probe) => {
				shown.push(probe);
			},
			now: () => now,
			timer,
			log: new MemoryLogger(),
		});
		await always.start(ask);
		expect(raised).toHaveLength(1);

		await always.pollNow(ask.name);

		expect(raised).toHaveLength(2);
	});

	it("answers with the ended probe when a poll-now pass leaves nothing waiting", async () => {
		waiting = 1;
		exits = [1, 0];
		await probes.start(ask);

		const polled = await probes.pollNow(ask.name);

		expect(raised).toHaveLength(1);
		expect(polled.state).toBe("raised");
	});

	it("keeps what each run did: how long, what started it, whether it fired, and its streams apart", async () => {
		const timed = new Probes({
			book,
			shell: async () => {
				now += 2_400;
				return {
					exitCode: exits.shift() ?? 1,
					stdout: outputs.shift() ?? "",
					stderr: "no ship matched",
				};
			},
			busy: async () => false,
			raise: async (name, _by, payload) => {
				raised.push({ name, payload });
			},
			subscriptions: async () => 1,
			remove: async () => {},
			show: async (probe) => {
				shown.push(probe);
			},
			now: () => now,
			timer,
			log: new MemoryLogger(),
		});
		probes = timed;
		exits = [1, 1, 0];
		outputs = ["", "", "live"];
		await timed.start(ask);
		await tick();
		await timed.pollNow(ask.name);

		expect(last()?.runs).toMatchObject([
			{ startedBy: "wait", fired: false, ms: 2_400, stderr: "no ship matched" },
			{ startedBy: "scheduled", fired: false, stdout: "" },
			{ startedBy: "poll now", fired: true, stdout: "live" },
		]);
	});

	it("keeps the last 50 lines of each stream", async () => {
		waiting = 1;
		outputs = [Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n")];
		await probes.start(ask);

		const stdout = last()?.runs.at(-1)?.stdout ?? "";
		expect(stdout.split("\n")).toHaveLength(50);
		expect(stdout.startsWith("line 30")).toBe(true);
	});

	it("refuses to poll now with no poll script running", () => {
		expect(probes.pollNow("aws.nothing")).rejects.toThrow("no poll script");
	});

	it("refuses a probe more often than every 30s", () => {
		expect(probes.start({ ...ask, everyMs: 10_000 })).rejects.toThrow("30s");
	});

	it("takes back a running probe after a restart", async () => {
		waiting = 1;
		await probes.start(ask);
		probes.dispose();
		probes = make();
		await probes.arm();
		await tick();

		expect(ran).toHaveLength(2);
	});

	it("raises with stdout: a JSON object spread, anything else wrapped", () => {
		expect(payloadOf('{"a":1}', "t")).toEqual({ a: 1, checkedAt: "t" });
		expect(payloadOf("42", "t")).toEqual({ output: 42, checkedAt: "t" });
		expect(payloadOf("ready\n", "t")).toEqual({
			output: "ready",
			checkedAt: "t",
		});
		expect(payloadOf("", "t")).toEqual({ checkedAt: "t" });
	});

	it("reaps an unsubscribed idle probe as orphaned after the 10-minute grace window", async () => {
		await probes.start(ask);
		expect(last()?.state).toBe("idle");

		now += 10 * 60_000;
		await tick();

		expect(last()?.state).toBe("orphaned");
		expect(ran).toEqual([]);
		expect(expired).toEqual([]);
		expect(failed).toEqual([]);
	});

	it("cancels the idle grace timer once a subscriber attaches", async () => {
		await probes.start(ask);
		waiting = 1;
		await probes.subscribed(ask.name);

		now += 10 * 60_000;
		await tick();

		expect(last()?.state).toBe("running");
		expect(ran).toHaveLength(2);
	});

	it("reaps an overdue idle probe on arm after a restart", async () => {
		await probes.start(ask);
		probes.dispose();
		now += 11 * 60_000;

		probes = make();
		await probes.arm();

		expect(last()?.state).toBe("orphaned");
	});

	it("stops a broken probe (exit !== 0 && !== 1) and notifies failed", async () => {
		waiting = 1;
		exits = [2];
		await probes.start(ask);

		expect(last()?.state).toBe("stopped");
		expect(expired).toEqual([`${ask.name}: probe exited 2`]);
		expect(failed).toEqual([`${ask.name}: probe exited 2`]);
		expect(timer.timeouts.filter((entry) => !entry.disposed)).toHaveLength(0);
	});

	it("notifies failed on timeout, but not on manual stop or replacement", async () => {
		waiting = 1;
		await probes.start(ask);
		await probes.start({ ...ask, script: "check-stack --v2" });
		await probes.stop(ask.name);
		expect(failed).toEqual([]);

		waiting = 1;
		await probes.start(ask);
		now += 6 * HOUR;
		timer.fireTimeouts();
		await tick();

		expect(failed).toEqual([`${ask.name}: probe timed out`]);
	});

	it("notifies started before checking subscriptions so recovered gates immediately run the new probe", async () => {
		let recovered = false;
		const recovering = new Probes({
			book,
			shell: async (script, cwd) => {
				ran.push(`${cwd}: ${script}`);
				return { exitCode: 1, stdout: "", stderr: "" };
			},
			busy: async () => false,
			raise: async () => {},
			subscriptions: async () => (recovered ? 1 : 0),
			remove: async () => {},
			started: async () => {
				recovered = true;
			},
			show: async (probe) => {
				shown.push(probe);
			},
			now: () => now,
			timer,
			log: new MemoryLogger(),
		});

		await recovering.start(ask);

		expect(last()?.state).toBe("running");
		expect(ran).toHaveLength(1);
	});
});
