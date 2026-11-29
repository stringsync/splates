import { describe, expect, test } from "bun:test";
import { NoopLogger } from "../noop-logger";
import { MemoryStorage } from "../storage/testing";
import { CpuLever } from "./cpu-lever";
import { PRIORITY_JOURNAL, PriorityJournal } from "./journal";
import type { AttributedProcess } from "./ledger";
import { PriorityControl } from "./priority";
import type { ProcessRow } from "./probe";
import { FakeActuator } from "./testing";
import type { Workload, WorkloadClass } from "./workload";

describe("CpuLever", () => {
	test("lowers every process telemetry attributes to the workload, and no other", async () => {
		const { lever, actuator, control } = setup(
			[row(10), row(11, 10), row(12, 11), row(20)],
			{ 10: "leftover:a", 11: "leftover:a", 12: "leftover:a", 20: "other" },
		);
		expect(await lever.lower(workload("leftover:a", "background"))).toBe(true);
		expect([...actuator.lowered].sort()).toEqual([10, 11, 12]);
		expect(
			(await control.journaled()).every(
				(each) => each.workload === "leftover:a",
			),
		).toBe(true);
	});

	test("restores only the workload's own journaled processes", async () => {
		const { lever, actuator } = setup([row(10), row(20)], {
			10: "leftover:a",
			20: "leftover:b",
		});
		await lever.lower(workload("leftover:a", "background"));
		await lever.lower(workload("leftover:b", "background"));
		expect(await lever.restore(workload("leftover:a", "background"))).toBe(
			true,
		);
		expect([...actuator.lowered]).toEqual([20]);
	});

	test("says it did not act for a Protected tree, an unseen one, or a failed restore", async () => {
		const { lever, actuator } = setup([row(10), row(30)], {
			10: "server",
			30: "leftover:c",
		});
		expect(await lever.lower(workload("server", "protected"))).toBe(false);
		expect(await lever.lower(workload("leftover:gone", "background"))).toBe(
			false,
		);
		expect(actuator.calls).toEqual([]);
		await lever.lower(workload("leftover:c", "background"));
		actuator.failRestore.add(30);
		expect(await lever.restore(workload("leftover:c", "background"))).toBe(
			false,
		);
	});

	test("finds nothing to restore once the tree has ended", async () => {
		const { lever, rows, control } = setup([row(10)], { 10: "leftover:a" });
		await lever.lower(workload("leftover:a", "background"));
		rows.delete(10);
		expect(await lever.restore(workload("leftover:a", "background"))).toBe(
			true,
		);
		expect(await control.journaled()).toEqual([]);
	});
});

function setup(table: ProcessRow[], owners: Record<number, string>) {
	const rows = new Map(table.map((each) => [each.pid, each]));
	const probe = {
		list: async () => [...rows.values()],
		row: async (pid: number) => rows.get(pid) ?? null,
	};
	const actuator = new FakeActuator();
	const control = new PriorityControl({
		probe,
		actuator,
		journal: new MemoryStorage().document(PRIORITY_JOURNAL, {
			schema: PriorityJournal,
		}),
		log: new NoopLogger(),
	});
	const processes = (): AttributedProcess[] =>
		[...rows.values()].map((each) => ({
			pid: each.pid,
			start: each.start,
			ppid: each.ppid,
			workload: owners[each.pid] ?? "other",
			cpu: 1,
			memory: 1,
		}));
	const lever = new CpuLever({ telemetry: { processes }, probe, control });
	return { lever, actuator, control, rows };
}

function row(pid: number, ppid = 1): ProcessRow {
	return { pid, ppid, pgid: pid, start: 1_700_000_000_000_000 + pid };
}

function workload(id: string, cls: WorkloadClass): Workload {
	return { id, kind: "leftover", class: cls, label: id, task: null };
}
