import { describe, expect, test } from "bun:test";
import { FakeTimer } from "core/time/testing";
import type { AttributedProcess } from "./ledger";
import { MemoryLever } from "./memory-lever";
import type { ProcessRow } from "./probe";
import type { Workload } from "./workload";

describe("MemoryLever", () => {
	test("sends TERM to a leftover's whole tree, then KILL to what is still there after the grace", async () => {
		const { lever, kills, rows, timer } = setup({
			10: "leftover:a",
			11: "leftover:a",
			20: "conversation:b",
		});
		expect(await lever.reclaim([leftover("leftover:a")])).toBe(true);
		expect(kills).toEqual([["TERM", [10, 11]]]);
		rows.delete(10);
		timer.fireTimeouts();
		await settle();
		expect(kills).toEqual([
			["TERM", [10, 11]],
			["KILL", [11]],
		]);
	});

	test("never signals a pid now held by another process, the server itself, or init", async () => {
		const { lever, kills, rows } = setup(
			{ 1: "leftover:a", 10: "leftover:a", 11: "leftover:a", 99: "leftover:a" },
			99,
		);
		rows.set(10, { ...row(10), start: 777 });
		expect(await lever.reclaim([leftover("leftover:a")])).toBe(true);
		expect(kills).toEqual([["TERM", [11]]]);
	});

	test("acts on nothing but an unprotected leftover", async () => {
		const { lever, kills } = setup({
			10: "server",
			20: "conversation:b",
			30: "leftover:c",
		});
		expect(
			await lever.reclaim([
				{ ...leftover("server"), kind: "server", class: "protected" },
				{
					...leftover("conversation:b"),
					kind: "conversation",
					class: "normal",
				},
				{ ...leftover("leftover:c"), class: "protected" },
			]),
		).toBe(false);
		expect(kills).toEqual([]);
	});

	test("halt cancels the KILLs still to come", async () => {
		const { lever, kills, timer } = setup({ 10: "leftover:a" });
		await lever.reclaim([leftover("leftover:a")]);
		lever.halt();
		timer.fireTimeouts();
		await settle();
		expect(kills).toEqual([["TERM", [10]]]);
	});

	test("says it did nothing for a leftover already gone", async () => {
		const { lever, kills, rows } = setup({ 10: "leftover:a" });
		rows.clear();
		expect(await lever.reclaim([leftover("leftover:a")])).toBe(false);
		expect(kills).toEqual([]);
	});

	test("stop terminates a user-selected non-protected workload and refuses protected or server workloads", async () => {
		const { lever, kills, timer } = setup({
			10: "server",
			20: "conversation:b",
		});
		expect(
			await lever.stop({
				id: "server",
				kind: "server",
				class: "protected",
				label: "server",
				task: null,
			}),
		).toBe(false);
		expect(
			await lever.stop({
				id: "conversation:b",
				kind: "conversation",
				class: "normal",
				label: "task-b",
				task: "task-b",
			}),
		).toBe(true);
		expect(kills).toEqual([["TERM", [20]]]);
		timer.fireTimeouts();
		await settle();
		expect(kills).toEqual([
			["TERM", [20]],
			["KILL", [20]],
		]);
	});
});

function row(pid: number): ProcessRow {
	return { pid, start: pid * 1000, ppid: 1, pgid: pid };
}

function leftover(id: string): Workload {
	return {
		id,
		kind: "leftover",
		class: "background",
		label: id,
		task: null,
	};
}

function setup(owners: Record<number, string>, self = 4242) {
	const rows = new Map<number, ProcessRow>(
		Object.keys(owners).map((pid) => [Number(pid), row(Number(pid))]),
	);
	const processes: AttributedProcess[] = Object.entries(owners).map(
		([pid, workload]) => ({
			...row(Number(pid)),
			workload,
			cpu: 0,
			memory: 0,
		}),
	);
	const kills: [string, number[]][] = [];
	const timer = new FakeTimer();
	const lever = new MemoryLever({
		telemetry: { processes: () => processes },
		probe: { row: async (pid) => rows.get(pid) ?? null },
		kill: async (pids, signal) => {
			kills.push([signal, pids]);
		},
		timer,
		self,
	});
	return { lever, kills, rows, timer };
}

async function settle(): Promise<void> {
	for (let turn = 0; turn < 10; turn++) {
		await Promise.resolve();
	}
}
