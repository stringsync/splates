import { describe, expect, it } from "bun:test";
import os from "node:os";
import { darwinMemory } from "../workers";
import {
	bsdInfo,
	DarwinProcessProbe,
	envOf,
	rusageOf,
} from "./darwin-processes";

const darwin = process.platform === "darwin";

describe("darwin process parsing", () => {
	it("reads parent, group, owner and start time from a proc_bsdinfo", () => {
		const bytes = new DataView(new ArrayBuffer(136));
		bytes.setUint32(16, 77, true);
		bytes.setUint32(20, 501, true);
		bytes.setUint32(100, 70, true);
		bytes.setBigUint64(120, 1_800_000_000n, true);
		bytes.setBigUint64(128, 123_456n, true);
		expect(bsdInfo(new Uint32Array(bytes.buffer))).toEqual({
			ppid: 77,
			uid: 501,
			pgid: 70,
			start: 1_800_000_000_123_456,
		});
	});

	it("turns a rusage_info_v6's mach ticks into ns", () => {
		const usage = new BigUint64Array(64);
		usage[2] = 300n; // user
		usage[3] = 30n; // system
		usage[9] = 4096n; // footprint
		usage[22] = 60n; // background QoS
		usage[36] = 600n; // runnable
		usage[38] = 240n; // user on performance cores
		usage[39] = 30n; // system on performance cores
		// Apple Silicon: 125/3 ns a tick.
		expect(
			rusageOf(new Uint32Array(usage.buffer), { numer: 125, denom: 3 }),
		).toEqual({
			cpu: 13_750,
			memory: 4096,
			background: 2500,
			runnable: 25_000,
			performance: 11_250,
		});
	});

	it("finds a variable in a KERN_PROCARGS2 buffer past the arguments", () => {
		const text =
			"\0\0\0/bin/sh\0\0\0sh\0-c\0SPLATES_WORKLOAD=x\0HOME=/h\0SPLATES_WORKLOAD=merge:t\0\0";
		const bytes = new Uint8Array(4 + text.length);
		new DataView(bytes.buffer).setInt32(0, 3, true);
		bytes.set(new TextEncoder().encode(text.slice(3)), 4);
		// The third argument looks like a variable but is not one.
		expect(envOf(bytes, "SPLATES_WORKLOAD")).toBe("merge:t");
		expect(envOf(bytes, "HOME")).toBe("/h");
		expect(envOf(bytes, "PATH")).toBeNull();
		expect(envOf(new Uint8Array(2), "HOME")).toBeNull();
	});
});

describe.if(darwin)("on this Mac, without root", () => {
	it("lists this process with the start time and parent ps gives", async () => {
		const probe = new DarwinProcessProbe();
		const listed = await probe.list();
		const self = listed?.find((each) => each.pid === process.pid);
		expect(self).toBeDefined();
		// In UTC, as `bun test` reads dates.
		const [, ppid, ...lstart] = Bun.spawnSync(
			["ps", "-o", "pid=,ppid=,lstart=", "-p", String(process.pid)],
			{ env: { ...process.env, TZ: "UTC" } },
		)
			.stdout.toString()
			.trim()
			.split(/\s+/);
		expect(self?.ppid).toBe(Number(ppid));
		expect(Math.floor((self?.start ?? 0) / 1e6)).toBe(
			Date.parse(lstart.join(" ")) / 1000,
		);
		const used = self === undefined ? null : probe.usage(self);
		expect(used?.cpu).toBeGreaterThan(0);
		expect(used?.memory).toBeGreaterThan(0);
		// A row whose pid is now another process's reads as ended.
		expect(
			self === undefined
				? null
				: probe.usage({ ...self, start: self.start + 1 }),
		).toBeNull();
		// Only the server's user's: launchd is root's.
		expect(listed?.some((each) => each.pid === 1)).toBe(false);
	});

	it("reads a child's environment", async () => {
		// Not a platform binary such as `/bin/sleep`, whose environment
		// macOS keeps from other processes.
		const child = Bun.spawn(
			[process.execPath, "-e", "setTimeout(() => {}, 5000)"],
			{
				env: { ...process.env, SPLATES_WORKLOAD: "merge:probe" },
			},
		);
		try {
			// Once it has started.
			await Bun.sleep(200);
			const probe = new DarwinProcessProbe();
			expect(await probe.env(child.pid, "SPLATES_WORKLOAD")).toBe(
				"merge:probe",
			);
			expect(await probe.env(1, "PATH")).toBeNull();
		} finally {
			child.kill();
		}
	});

	it("reads memory pressure, swap and the compressor as sysctl and vm_stat do", () => {
		const reading = darwinMemory(os.totalmem());
		expect(reading).not.toBeNull();
		const level = Number(
			Bun.spawnSync(["sysctl", "-n", "kern.memorystatus_vm_pressure_level"])
				.stdout.toString()
				.trim(),
		);
		expect(reading?.pressure).toBe(
			({ 1: "normal", 2: "warn", 4: "critical" } as const)[level as 1] ?? null,
		);
		const swap = Bun.spawnSync([
			"sysctl",
			"-n",
			"vm.swapusage",
		]).stdout.toString();
		const used = Number(swap.match(/used = ([\d.]+)M/)?.[1]) * 2 ** 20;
		expect(Math.abs((reading?.swap?.used ?? 0) - used)).toBeLessThan(2 ** 20);
		const vm = Bun.spawnSync(["vm_stat"]).stdout.toString();
		const pages = (name: string) =>
			Number(vm.match(new RegExp(`${name}:\\s+(\\d+)`))?.[1]);
		const page = Number(vm.match(/page size of (\d+)/)?.[1]);
		const compressed = pages("Pages occupied by compressor") * page;
		expect(
			Math.abs((reading?.compressed ?? 0) - compressed),
		).toBeLessThanOrEqual(Math.max(compressed * 0.1, 64 * 2 ** 20));
		expect(reading?.available).toBeGreaterThan(0);
		expect(reading?.available).toBeLessThanOrEqual(os.totalmem());
	});
});
