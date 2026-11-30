import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_SETTINGS, type GovernorState } from "@splates/server/governor";
import type { SplatesDeps } from "@splates/server/server";
import type { MachineReading } from "@splates/server/workers";
import { MemoryLogger } from "core/log";
import { FakeFs, FakePs } from "core/system/testing";
import { FakeTimer } from "core/time/testing";
import { type MachineOutput, printMachine } from "./machine";

describe("splates machine", () => {
	it("reports governed when active governance has skipBusyApprovals enabled, even under high load", async () => {
		const { deps, log } = makeDeps((path) => {
			if (path === "/api/machine") {
				return Response.json(reading({ cpu: 0.94 }));
			}
			if (path === "/api/governor") {
				return Response.json(
					governorState({ mode: "active", skipBusyApprovals: true }),
				);
			}
			return new Response("not found", { status: 404 });
		});

		await printMachine(deps, { json: false });
		expect(String(log.entries.at(-1)?.message)).toBe(
			"governed: CPU 94%, memory 52%, load 14.2 on 16 cores, 68°C",
		);

		await printMachine(deps, { json: true });
		const out = JSON.parse(
			String(log.entries.at(-1)?.message),
		) as MachineOutput;
		expect(out.status).toBe("governed");
		expect(out.governed).toBe(true);
		expect(out.busy).toBe(true);
		expect(out.governor).toEqual({
			mode: "active",
			skipBusyApprovals: true,
			band: "green",
			memoryState: "normal",
			held: 0,
			lowered: 0,
			tripped: false,
			throttling: false,
		});
	});

	it("surfaces active governor throttling and holds cleanly so waits are not mistaken for failures", async () => {
		const { deps, log } = makeDeps((path) => {
			if (path === "/api/machine") {
				return Response.json(reading({ cpu: 0.92, temperature: null }));
			}
			if (path === "/api/governor") {
				return Response.json(
					governorState({
						mode: "active",
						skipBusyApprovals: true,
						band: "hot",
						lowered: [
							{ id: "w1", label: "a", since: 1, reason: "hot" },
							{ id: "w2", label: "b", since: 1, reason: "hot" },
						],
						held: [{ id: "h1", label: "c", since: 1, reason: "over target" }],
					}),
				);
			}
			return new Response("not found", { status: 404 });
		});

		await printMachine(deps, { json: false });
		expect(String(log.entries.at(-1)?.message)).toBe(
			"governed: CPU 92%, memory 52%, load 14.2 on 16 cores (2 on efficiency cores, 1 start held; commands may run slower while throttled)",
		);

		await printMachine(deps, { json: true });
		const out = JSON.parse(
			String(log.entries.at(-1)?.message),
		) as MachineOutput;
		expect(out.governor?.throttling).toBe(true);
		expect(out.governor?.lowered).toBe(2);
		expect(out.governor?.held).toBe(1);
	});

	it.each([
		[
			"skipBusyApprovals is off",
			governorState({ mode: "active", skipBusyApprovals: false }),
		],
		[
			"governor is in observe",
			governorState({ mode: "observe", skipBusyApprovals: true }),
		],
		[
			"governor is in simulate",
			governorState({ mode: "simulate", skipBusyApprovals: true }),
		],
		[
			"governor is off",
			governorState({ mode: "off", skipBusyApprovals: true }),
		],
		[
			"legacy trial holdout or pause forces active to observe",
			governorState({
				settingsMode: "active",
				mode: "observe",
				skipBusyApprovals: true,
			}),
		],
		[
			"skipBusyApprovals is locked out",
			governorState({
				mode: "active",
				skipBusyApprovals: true,
				locked: true,
			}),
		],
	])("falls back to busy / not busy when %s", async (_, state) => {
		const { deps, log } = makeDeps((path) => {
			if (path === "/api/machine") {
				return Response.json(reading({ cpu: 0.94 }));
			}
			if (path === "/api/governor") {
				return Response.json(state);
			}
			return new Response("not found", { status: 404 });
		});

		await printMachine(deps, { json: false });
		expect(String(log.entries.at(-1)?.message)).toStartWith("busy: ");

		await printMachine(deps, { json: true });
		const out = JSON.parse(
			String(log.entries.at(-1)?.message),
		) as MachineOutput;
		expect(out.status).toBe("busy");
		expect(out.governed).toBe(false);
		expect(out.busy).toBe(true);
		expect(out.governor?.skipBusyApprovals).toBe(false);
	});

	it("reports not busy when server has no governor (503) and machine is calm", async () => {
		const { deps, log } = makeDeps((path) => {
			if (path === "/api/machine") {
				return Response.json(
					reading({ cpu: 0.12, memory: 0.35, temperature: 42 }),
				);
			}
			return Response.json({ reason: "no-governor" }, { status: 503 });
		});

		await printMachine(deps, { json: false });
		expect(String(log.entries.at(-1)?.message)).toBe(
			"not busy: CPU 12%, memory 35%, load 14.2 on 16 cores, 42°C",
		);

		await printMachine(deps, { json: true });
		const out = JSON.parse(
			String(log.entries.at(-1)?.message),
		) as MachineOutput;
		expect(out.status).toBe("not busy");
		expect(out.governed).toBe(false);
		expect(out.busy).toBe(false);
		expect(out.governor).toBeNull();
	});

	it("uses --dev or SPLATES_DEV when querying the server", async () => {
		const { deps, urls } = makeDeps(
			(path) =>
				path === "/api/machine"
					? Response.json(reading({ cpu: 0.1 }))
					: Response.json(governorState()),
			{ SPLATES_DEV: "http://localhost:4310" },
		);

		await printMachine(deps, { json: true });
		expect(urls).toEqual([
			"http://localhost:4310/api/machine",
			"http://localhost:4310/api/governor",
		]);

		urls.length = 0;
		await printMachine(deps, { json: true, dev: "http://localhost:4555" });
		expect(urls).toEqual([
			"http://localhost:4555/api/machine",
			"http://localhost:4555/api/governor",
		]);
	});

	it("falls back to local sensor sampling when no server is reachable", async () => {
		const { deps, log, machineTimer } = makeDeps(() =>
			Promise.reject(new Error("connection refused")),
		);

		const run = printMachine(deps, { json: true });
		for (let i = 0; i < 20 && machineTimer.timeouts.length === 0; i++) {
			await Promise.resolve();
		}
		expect(machineTimer.timeouts.map(({ delay }) => delay.ms)).toEqual([1000]);
		machineTimer.fireTimeouts();
		await run;

		const out = JSON.parse(
			String(log.entries.at(-1)?.message),
		) as MachineOutput;
		expect(out.governed).toBe(false);
		expect(out.governor).toBeNull();
		expect(out.status).toBe(out.busy ? "busy" : "not busy");
		expect(out.cores).toBeGreaterThan(0);
	});
});

describe("governor-aware skill guidance", () => {
	const skillRoot = resolve(import.meta.dir, "../../skills/splates");
	const read = (rel: string) => readFileSync(resolve(skillRoot, rel), "utf8");

	it("distinguishes governed vs busy fallback while keeping risk and cost gates", () => {
		const skill = read("SKILL.md");
		expect(skill).toContain("`governed`");
		expect(skill).toContain("no `Reason: busy`");
		expect(skill).toContain("[SPLATES WAIT machine idle ...]");
		expect(skill).toContain("`busy`");
		expect(skill).toContain("`Reason: risk`");
		expect(skill).toContain("`Reason: cost`");

		const reporting = read("references/reporting.md");
		expect(reporting).toContain("`governed`");
		expect(reporting).toContain("`Reason: risk`");
		expect(reporting).toContain("`Reason: cost`");
		expect(reporting).toContain("`Reason: busy`");

		const signals = read("references/signals.md");
		expect(signals).toContain("`governed`");
		expect(signals).toContain("[SPLATES WAIT machine idle <duration>]");
		expect(signals).toContain("fallback");
	});
});

function reading(overrides: Partial<MachineReading> = {}): MachineReading {
	return {
		kind: "Mac",
		cpu: 0.94,
		memory: 0.52,
		load: 14.2,
		cores: 16,
		temperature: 68,
		splates: { cpu: 0.45, memory: 0.12, bytes: 4 * 2 ** 30 },
		...overrides,
	};
}

function governorState(
	overrides: {
		mode?: GovernorState["mode"];
		settingsMode?: GovernorState["settings"]["mode"];
		skipBusyApprovals?: boolean;
		locked?: boolean;
		band?: GovernorState["cpu"]["band"];
		memoryState?: GovernorState["memory"]["state"];
		held?: GovernorState["held"];
		lowered?: GovernorState["lowered"];
		tripped?: boolean;
	} = {},
): GovernorState {
	const mode = overrides.mode ?? "active";
	return {
		settings: {
			...DEFAULT_SETTINGS,
			mode: overrides.settingsMode ?? mode,
			flags: {
				...DEFAULT_SETTINGS.flags,
				admission: true,
				cpuPriority: true,
				skipBusyApprovals: overrides.skipBusyApprovals ?? true,
			},
			lockouts: overrides.locked
				? {
						skipBusyApprovals: {
							reason: "regressed",
							at: 1000,
							detail: "regressed",
							ids: ["w1"],
						},
					}
				: {},
		},
		ticks: 100,
		at: 1000,
		cpu: {
			smoothed: 0.5,
			band: overrides.band ?? "green",
			bandSince: 900,
			overFor: 0,
		},
		memory: {
			state: overrides.memoryState ?? "normal",
			since: 900,
			why: null,
			draining: false,
			reclaimed: [],
			offered: [],
		},
		held: overrides.held ?? [],
		lowered: overrides.lowered ?? [],
		overrides: { pauseUntil: null, workloads: {} },
		lastStart: null,
		mode,
		holdout: null,
		breaker: {
			tripped: overrides.tripped ?? false,
			last: null,
			trips: 0,
		},
		cost: 0.001,
	};
}

function makeDeps(
	handler: (path: string) => Response | Promise<Response>,
	env: Record<string, string> = {},
) {
	const log = new MemoryLogger();
	const fs = new FakeFs();
	const ps = new FakePs();
	ps.setEnv(env);
	const machineTimer = new FakeTimer();
	const urls: string[] = [];
	const send = Object.assign(
		async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input.toString();
			urls.push(url);
			return handler(new URL(url).pathname);
		},
		{ preconnect: () => {} },
	) as typeof fetch;
	const deps: SplatesDeps = {
		log,
		fs,
		ps,
		assets: {} as SplatesDeps["assets"],
		fetch: send,
		machineTimer,
	};
	return { deps, log, machineTimer, urls };
}
