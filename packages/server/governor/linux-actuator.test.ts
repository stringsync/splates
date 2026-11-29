import { describe, expect, test } from "bun:test";
import {
	holdsSysNice,
	LinuxActuator,
	niceLimit,
	niceOf,
} from "./linux-actuator";
import type { ProcessRow } from "./probe";

describe("LinuxActuator", () => {
	test("lowers every thread to nice 19 and puts each back to the nice it had", async () => {
		const proc = new FakeProc().add(10, 0, [10, 11, 12], "20");
		const actuator = new LinuxActuator(proc, proc);
		const token = await actuator.prepare(row(10));
		expect(token).toEqual({ nice: 0 });
		expect(await actuator.lower(row(10))).toEqual({ ok: true });
		expect(proc.commands).toEqual([["renice", "19", "-p", "10", "11", "12"]]);
		expect([...proc.nice.values()]).toEqual([19, 19, 19]);
		expect(await actuator.restored(row(10), { nice: 0 })).toBe(false);
		expect(await actuator.restore(row(10), { nice: 0 })).toEqual({ ok: true });
		expect([...proc.nice.values()]).toEqual([0, 0, 0]);
		expect(await actuator.restored(row(10), { nice: 0 })).toBe(true);
	});

	test("refuses a process RLIMIT_NICE would not let it put back", async () => {
		const proc = new FakeProc().add(10, 0, [10], "0").add(20, 5, [20], "15");
		const actuator = new LinuxActuator(proc, proc);
		expect(await actuator.prepare(row(10))).toEqual({
			refused:
				'10 could not be put back to nice 0 without CAP_SYS_NICE or a "Max nice priority" of 20',
		});
		// 20 - 15 = 5: nice 5 may be set again.
		expect(await actuator.prepare(row(20))).toEqual({ nice: 5 });
	});

	test("lowers anything restorable when the server holds CAP_SYS_NICE or is root", async () => {
		const prepared = await Promise.all(
			[status(1000, "0000000000800000"), status(0, "0000000000000000")].map(
				(server) => {
					const proc = new FakeProc().add(10, 0, [10], "0");
					proc.server = server;
					return new LinuxActuator(proc, proc).prepare(row(10));
				},
			),
		);
		expect(prepared).toEqual([{ nice: 0 }, { nice: 0 }]);
	});

	test("refuses one already at 19, one with mixed thread nice values, and one gone", async () => {
		const proc = new FakeProc()
			.add(10, 19, [10], "40")
			.add(20, 0, [20, 21], "40");
		proc.nice.set(21, 4);
		const actuator = new LinuxActuator(proc, proc);
		expect(await actuator.prepare(row(10))).toEqual({
			refused: "10 already runs at nice 19",
		});
		expect(await actuator.prepare(row(20))).toHaveProperty("refused");
		expect(await actuator.prepare(row(30))).toEqual({
			refused: "cannot read /proc/30",
		});
	});

	test("reports a renice the kernel refuses, and one gone, as not done", async () => {
		const proc = new FakeProc().add(10, 0, [10], "20");
		proc.failRenice = true;
		const actuator = new LinuxActuator(proc, proc);
		expect(await actuator.lower(row(10))).toEqual({
			ok: false,
			reason: "renice 19 -p 10 exited 1: Permission denied",
		});
		expect(await actuator.restore(row(30), { nice: 0 })).toEqual({
			ok: false,
			reason: "30 has no threads to renice",
		});
		expect(await actuator.restore(row(10), {})).toEqual({
			ok: false,
			reason: "no nice value journaled for 10",
		});
	});
});

describe("/proc parsing", () => {
	test("niceOf reads past a command holding spaces and parentheses", () => {
		expect(niceOf(stat(10, 7, "Web Content (x) )"))).toBe(7);
		expect(niceOf(stat(10, -5))).toBe(-5);
		expect(niceOf("")).toBeNull();
	});

	test("niceLimit reads the soft limit", () => {
		expect(niceLimit(limits("0"))).toBe(0);
		expect(niceLimit(limits("20"))).toBe(20);
		expect(niceLimit(limits("unlimited"))).toBe(40);
		expect(niceLimit("")).toBeNull();
	});

	test("holdsSysNice reads root or the capability bit", () => {
		expect(holdsSysNice(status(1000, "0000000000800000"))).toBe(true);
		expect(holdsSysNice(status(1000, "000001ffffffffff"))).toBe(true);
		expect(holdsSysNice(status(1000, "0000000000000000"))).toBe(false);
		expect(holdsSysNice(status(0, "0000000000000000"))).toBe(true);
	});
});

const SERVER = 500;

function stat(pid: number, nice: number, comm = "bun"): string {
	// pid (comm) state ppid pgrp session tty tpgid flags minflt cminflt majflt
	// cmajflt utime stime cutime cstime priority nice ...
	return `${pid} (${comm}) S 1 ${pid} ${pid} 0 -1 4194560 100 0 0 0 5 2 0 0 ${20 + nice} ${nice} 3 0 12345 0 0`;
}

function limits(maxNice: string): string {
	return [
		"Limit                     Soft Limit           Hard Limit           Units",
		"Max cpu time              unlimited            unlimited            seconds",
		`Max nice priority         ${maxNice}                    ${maxNice}`,
		"Max realtime priority     0                    0",
	].join("\n");
}

function status(uid: number, capEff: string): string {
	return `Name:\tbun\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nCapEff:\t${capEff}\n`;
}

/** A `/proc` of processes, each with threads at their own nice, that `renice` edits. */
class FakeProc {
	readonly nice = new Map<number, number>();
	readonly threads = new Map<number, number[]>();
	readonly maxNice = new Map<number, string>();
	readonly commands: string[][] = [];
	server = status(1000, "0000000000000000");
	failRenice = false;

	add(pid: number, nice: number, threads = [pid], maxNice = "0"): this {
		this.threads.set(pid, threads);
		for (const tid of threads) {
			this.nice.set(tid, nice);
		}
		this.maxNice.set(pid, maxNice);
		return this;
	}

	readonly pid = SERVER;

	async read(path: string): Promise<string> {
		const parts = path.split("/");
		const pid = Number(parts[2]);
		if (pid === SERVER && parts[3] === "status") {
			return this.server;
		}
		if (!this.threads.has(pid)) {
			throw new Error(`ENOENT ${path}`);
		}
		if (parts[3] === "limits") {
			return limits(this.maxNice.get(pid) ?? "0");
		}
		if (parts[3] === "task" && parts[5] === "stat") {
			return stat(Number(parts[4]), this.nice.get(Number(parts[4])) ?? 0);
		}
		throw new Error(`ENOENT ${path}`);
	}

	async readdir(path: string): Promise<string[]> {
		const threads = this.threads.get(Number(path.split("/")[2]));
		if (threads === undefined) {
			throw new Error(`ENOENT ${path}`);
		}
		return threads.map(String);
	}

	async spawnCapture(argv: string[]) {
		this.commands.push(argv);
		if (this.failRenice) {
			return { exitCode: 1, stdout: "", stderr: "Permission denied" };
		}
		const [, nice, , ...tids] = argv;
		for (const tid of tids) {
			this.nice.set(Number(tid), Number(nice));
		}
		return { exitCode: 0, stdout: "", stderr: "" };
	}
}

function row(pid: number): ProcessRow {
	return { pid, ppid: 1, pgid: pid, start: 1 };
}
