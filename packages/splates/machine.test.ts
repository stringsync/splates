import { describe, expect, it } from "bun:test";
import type { SplatesDeps } from "@splates/server/server";
import type { MachineReading } from "@splates/server/workers";
import { MemoryLogger } from "core/log";
import { FakeFs, FakePs } from "core/system/testing";
import { FakeTimer } from "core/time/testing";
import { type MachineOutput, printMachine } from "./machine";

describe("splates machine", () => {
	it("reports busy under high load", async () => {
		const { deps, log } = makeDeps(() => Response.json(reading()));

		await printMachine(deps, { json: false });
		expect(String(log.entries.at(-1)?.message)).toBe(
			"busy: CPU 94%, memory 52%, load 14.2 on 16 cores, 68°C",
		);

		await printMachine(deps, { json: true });
		const out = JSON.parse(
			String(log.entries.at(-1)?.message),
		) as MachineOutput;
		expect(out.status).toBe("busy");
		expect(out.busy).toBe(true);
	});

	it("reports not busy when the machine is calm", async () => {
		const { deps, log } = makeDeps(() =>
			Response.json(reading({ cpu: 0.12, memory: 0.35, temperature: 42 })),
		);

		await printMachine(deps, { json: false });
		expect(String(log.entries.at(-1)?.message)).toBe(
			"not busy: CPU 12%, memory 35%, load 14.2 on 16 cores, 42°C",
		);

		await printMachine(deps, { json: true });
		const out = JSON.parse(
			String(log.entries.at(-1)?.message),
		) as MachineOutput;
		expect(out.status).toBe("not busy");
		expect(out.busy).toBe(false);
	});

	it("uses --dev or SPLATES_DEV when querying the server", async () => {
		const { deps, urls } = makeDeps(
			() => Response.json(reading({ cpu: 0.1 })),
			{
				SPLATES_DEV: "http://localhost:4310",
			},
		);

		await printMachine(deps, { json: true });
		expect(urls).toEqual(["http://localhost:4310/api/machine"]);

		urls.length = 0;
		await printMachine(deps, { json: true, dev: "http://localhost:4555" });
		expect(urls).toEqual(["http://localhost:4555/api/machine"]);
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
		expect(out.status).toBe(out.busy ? "busy" : "not busy");
		expect(out.cores).toBeGreaterThan(0);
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
