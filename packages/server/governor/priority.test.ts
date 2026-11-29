import { describe, expect, test } from "bun:test";
import { NoopLogger } from "../noop-logger";
import { MemoryStorage } from "../storage/testing";
import { NoopActuator } from "./actuator";
import { PRIORITY_JOURNAL, PriorityJournal } from "./journal";
import { PriorityControl } from "./priority";
import type { ProcessRow } from "./probe";
import { FakeActuator } from "./testing";
import type { Workload, WorkloadClass } from "./workload";

describe("PriorityControl", () => {
	test("lowers each process of a Normal or Background tree, journaling it first", async () => {
		const { control, actuator } = setup([row(10), row(11, 10)]);
		const done = await control.lower(workload("normal"), [
			row(10),
			row(11, 10),
		]);
		expect(done).toEqual({ lowered: 2, skipped: [] });
		expect([...actuator.lowered]).toEqual([10, 11]);
		expect((await control.journaled()).map((each) => each.pid)).toEqual([
			10, 11,
		]);
		const background = setup([row(20)]);
		expect(
			(await background.control.lower(workload("background"), [row(20)]))
				.lowered,
		).toBe(1);
	});

	test("never lowers a Protected, Exclusive or ungoverned workload", async () => {
		const outcomes = await Promise.all(
			(["protected", "exclusive", null] as const).map(async (cls) => {
				const { control, actuator } = setup([row(10)]);
				const done = await control.lower(workload(cls), [row(10)]);
				return {
					lowered: done.lowered,
					calls: actuator.calls,
					journaled: await control.journaled(),
				};
			}),
		);
		expect(outcomes).toEqual(
			Array(3).fill({ lowered: 0, calls: [], journaled: [] }),
		);
	});

	test("leaves alone a pid the system has given to another process", async () => {
		const { control, actuator, table } = setup([row(10)]);
		const seen = row(10);
		table.rows.set(10, { ...seen, start: seen.start + 5_000_000 });
		const done = await control.lower(workload("normal"), [seen]);
		expect(done).toEqual({
			lowered: 0,
			skipped: [{ pid: 10, reason: "gone or its pid reused" }],
		});
		expect(actuator.calls).toEqual([]);
	});

	test("restores nothing on a pid reused since it was lowered, and forgets it", async () => {
		const { control, actuator, table } = setup([row(10)]);
		await control.lower(workload("normal"), [row(10)]);
		table.rows.set(10, { ...row(10), start: row(10).start + 1 });
		expect(await control.restoreAll()).toEqual({
			restored: 0,
			gone: 1,
			failed: [],
		});
		expect(actuator.calls).toEqual(["lower 10"]);
		expect(await control.journaled()).toEqual([]);
	});

	test("does not lower one that could not be put back", async () => {
		const { control, actuator } = setup([row(10), row(11, 10)]);
		actuator.refuse.add(11);
		const done = await control.lower(workload("normal"), [
			row(10),
			row(11, 10),
		]);
		expect(done.lowered).toBe(1);
		expect(done.skipped).toEqual([{ pid: 11, reason: "not undoable" }]);
		expect([...actuator.lowered]).toEqual([10]);
	});

	test("restoreAll puts everything back and is idempotent", async () => {
		const { control, actuator } = setup([row(10), row(11, 10)]);
		await control.lower(workload("normal"), [row(10), row(11, 10)]);
		expect(await control.restoreAll()).toEqual({
			restored: 2,
			gone: 0,
			failed: [],
		});
		expect(actuator.lowered.size).toBe(0);
		expect(await control.journaled()).toEqual([]);
		actuator.calls.length = 0;
		expect(await control.restoreAll()).toEqual({
			restored: 0,
			gone: 0,
			failed: [],
		});
		expect(actuator.calls).toEqual([]);
	});

	test("restores children started after the lower, which inherited it", async () => {
		const { control, actuator, table, later } = setup([row(10)]);
		await control.lower(workload("normal"), [row(10)]);
		later(3000);
		const child = row(12, 10, (NOW + 2000) * 1000);
		const grandchild = row(13, 12, (NOW + 2500) * 1000);
		const older = row(14, 10, (NOW - 5000) * 1000);
		for (const each of [child, grandchild, older]) {
			table.rows.set(each.pid, each);
		}
		// A lowered parent's new children run lowered too.
		actuator.lowered.add(12).add(13);
		await control.restoreAll();
		expect(actuator.calls).toEqual([
			"lower 10",
			"restore 10",
			"restore 12",
			"restore 13",
		]);
		expect(actuator.lowered.size).toBe(0);
	});

	test("restores only what `which` picks", async () => {
		const { control, actuator } = setup([row(10), row(20)]);
		await control.lower(workload("normal", "conversation:a"), [row(10)]);
		await control.lower(workload("background", "rig:b"), [row(20)]);
		await control.restore((each) => each.workload === "rig:b");
		expect([...actuator.lowered]).toEqual([10]);
		expect((await control.journaled()).map((each) => each.workload)).toEqual([
			"conversation:a",
		]);
	});

	test("a server started after a crash restores what the last one lowered", async () => {
		const first = setup([row(10), row(11, 10)]);
		await first.control.lower(workload("normal"), [row(10), row(11, 10)]);
		// The first server ends with no restore; the next reads its journal.
		const next = first.make();
		expect(await next.restoreAll()).toEqual({
			restored: 2,
			gone: 0,
			failed: [],
		});
		expect(first.actuator.lowered.size).toBe(0);
	});

	test("keeps a failed or unverified restore journaled to try again", async () => {
		const { control, actuator } = setup([row(10), row(11)]);
		await control.lower(workload("normal"), [row(10), row(11)]);
		actuator.failRestore.add(10);
		actuator.stuck.add(11);
		const done = await control.restoreAll();
		expect(done.restored).toBe(0);
		expect(done.failed).toEqual([
			{ pid: 10, reason: "EPERM" },
			{
				pid: 11,
				reason: "still running at the lowered priority after its restore",
			},
		]);
		expect(await control.journaled()).toHaveLength(2);
		actuator.failRestore.clear();
		actuator.stuck.clear();
		expect((await control.restoreAll()).restored).toBe(2);
		expect(await control.journaled()).toEqual([]);
	});

	test("does not lower one already journaled", async () => {
		const { control, actuator } = setup([row(10)]);
		await control.lower(workload("normal"), [row(10)]);
		const again = await control.lower(workload("normal"), [row(10)]);
		expect(again).toEqual({
			lowered: 0,
			skipped: [{ pid: 10, reason: "already lowered" }],
		});
		expect(actuator.calls).toEqual(["lower 10"]);
		expect(await control.journaled()).toHaveLength(1);
	});

	test("changes nothing and journals nothing on a platform with no lever", async () => {
		const storage = new MemoryStorage();
		const control = new PriorityControl({
			probe: new Table([row(10)]),
			actuator: new NoopActuator("win32"),
			journal: storage.document(PRIORITY_JOURNAL, { schema: PriorityJournal }),
			log: new NoopLogger(),
		});
		const done = await control.lower(workload("normal"), [row(10)]);
		expect(done).toEqual({
			lowered: 0,
			skipped: [{ pid: 10, reason: "no priority lever on win32" }],
		});
		expect(await control.journaled()).toEqual([]);
		expect(await control.restoreAll()).toEqual({
			restored: 0,
			gone: 0,
			failed: [],
		});
	});

	test("a lower that fails leaves nothing journaled", async () => {
		const { control, actuator } = setup([row(10)]);
		actuator.failLower.add(10);
		const done = await control.lower(workload("normal"), [row(10)]);
		expect(done).toEqual({
			lowered: 0,
			skipped: [{ pid: 10, reason: "EPERM" }],
		});
		expect(await control.journaled()).toEqual([]);
	});

	test("restores run one at a time with lowers", async () => {
		const { control, actuator } = setup([row(10)]);
		await Promise.all([
			control.lower(workload("normal"), [row(10)]),
			control.restoreAll(),
		]);
		expect(actuator.calls).toEqual(["lower 10", "restore 10"]);
		expect(await control.journaled()).toEqual([]);
	});
});

const NOW = 1_800_000_000_000;

function workload(cls: WorkloadClass | null, id = "conversation:a"): Workload {
	return {
		id,
		kind: "conversation",
		class: cls,
		label: id,
		task: null,
	};
}

function row(
	pid: number,
	ppid = 1,
	start = NOW * 1000 - 60_000_000,
): ProcessRow {
	return { pid, ppid, pgid: pid, start };
}

/** A process table a test edits, as a probe sees it. */
class Table {
	readonly rows = new Map<number, ProcessRow>();

	constructor(rows: ProcessRow[]) {
		for (const each of rows) {
			this.rows.set(each.pid, each);
		}
	}

	async list(): Promise<ProcessRow[]> {
		return [...this.rows.values()];
	}

	async row(pid: number): Promise<ProcessRow | null> {
		return this.rows.get(pid) ?? null;
	}
}

function setup(rows: ProcessRow[], storage = new MemoryStorage()) {
	const table = new Table(rows);
	const actuator = new FakeActuator();
	let now = NOW;
	const make = () =>
		new PriorityControl({
			probe: table,
			actuator,
			journal: storage.document(PRIORITY_JOURNAL, { schema: PriorityJournal }),
			log: new NoopLogger(),
			now: () => now,
		});
	return {
		table,
		actuator,
		storage,
		control: make(),
		make,
		later: (ms: number) => {
			now += ms;
		},
	};
}
