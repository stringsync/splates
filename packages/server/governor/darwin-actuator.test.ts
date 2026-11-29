import { describe, expect, it } from "bun:test";
import { NodePs } from "core/system";
import { NoopLogger } from "../noop-logger";
import { MemoryStorage } from "../storage/testing";
import { DarwinActuator } from "./darwin-actuator";
import { DarwinProcessProbe } from "./darwin-processes";
import { PRIORITY_JOURNAL, PriorityJournal } from "./journal";
import { PriorityControl } from "./priority";
import type { ProcessRow } from "./probe";
import type { Workload } from "./workload";

const darwin = process.platform === "darwin";

const BURN =
	"const end = Date.now() + 25000; while (Date.now() < end) { for (let i = 0; i < 1e5; i++); }";

const NORMAL: Workload = {
	id: "conversation:burner",
	kind: "conversation",
	class: "normal",
	label: "a disposable busy child",
	task: null,
};

describe.if(darwin)("on this Mac, without root", () => {
	it("lowers a disposable child to background QoS and restores it cleanly", async () => {
		const child = Bun.spawn(["bun", "-e", BURN]);
		const probe = new DarwinProcessProbe();
		try {
			await Bun.sleep(200);
			const control = new PriorityControl({
				probe,
				actuator: new DarwinActuator(new NodePs(), probe),
				journal: new MemoryStorage().document(PRIORITY_JOURNAL, {
					schema: PriorityJournal,
				}),
				log: new NoopLogger(),
			});
			const row = await probe.row(child.pid);
			expect(row).not.toBeNull();
			if (row === null) {
				return;
			}
			const background = () => probe.usage(row)?.background ?? 0;

			expect(await control.lower(NORMAL, [row])).toEqual({
				lowered: 1,
				skipped: [],
			});
			const lowered = background();
			// Busy at background QoS: its background CPU time grows.
			expect(
				await waitForBackgroundGrowth(background, lowered),
			).toBeGreaterThanOrEqual(MIN_BACKGROUND_NS);
			expect(await control.journaled()).toHaveLength(1);

			expect(await control.restoreAll()).toEqual({
				restored: 1,
				gone: 0,
				failed: [],
			});
			const restored = background();
			await Bun.sleep(500);
			// Back at default QoS: it gains no more.
			expect(background() - restored).toBeLessThan(5_000_000);
			expect(await control.journaled()).toEqual([]);
		} finally {
			child.kill();
			probe.dispose();
		}
	}, 20_000);

	it("restores a child started after its parent was lowered, which inherited it", async () => {
		const parent = Bun.spawn([
			"bun",
			"-e",
			`await Bun.sleep(500); const c = Bun.spawn(["bun", "-e", ${JSON.stringify(BURN)}]); await c.exited;`,
		]);
		const probe = new DarwinProcessProbe();
		try {
			await Bun.sleep(200);
			const control = new PriorityControl({
				probe,
				actuator: new DarwinActuator(new NodePs(), probe),
				journal: new MemoryStorage().document(PRIORITY_JOURNAL, {
					schema: PriorityJournal,
				}),
				log: new NoopLogger(),
			});
			const row = await probe.row(parent.pid);
			expect(row).not.toBeNull();
			if (row === null) {
				return;
			}
			expect((await control.lower(NORMAL, [row])).lowered).toBe(1);
			const child = await waitForChild(probe, parent.pid);
			expect(child).toBeDefined();
			if (child === undefined) {
				return;
			}
			const background = () => probe.usage(child)?.background ?? 0;
			const inherited = background();
			expect(
				await waitForBackgroundGrowth(background, inherited),
			).toBeGreaterThanOrEqual(MIN_BACKGROUND_NS);
			await control.restoreAll();
			const restored = background();
			await Bun.sleep(500);
			expect(background() - restored).toBeLessThan(5_000_000);
		} finally {
			Bun.spawnSync(["pkill", "-P", String(parent.pid)]);
			parent.kill();
			probe.dispose();
		}
	}, 20_000);

	it("never touches a pid whose start time no longer matches", async () => {
		const child = Bun.spawn(["bun", "-e", BURN]);
		const probe = new DarwinProcessProbe();
		try {
			await Bun.sleep(200);
			const row = await probe.row(child.pid);
			expect(row).not.toBeNull();
			if (row === null) {
				return;
			}
			const control = new PriorityControl({
				probe,
				actuator: new DarwinActuator(new NodePs(), probe),
				journal: new MemoryStorage().document(PRIORITY_JOURNAL, {
					schema: PriorityJournal,
				}),
				log: new NoopLogger(),
			});
			const done = await control.lower(NORMAL, [
				{ ...row, start: row.start - 1 },
			]);
			expect(done.lowered).toBe(0);
			const before = probe.usage(row)?.background ?? 0;
			await Bun.sleep(300);
			expect((probe.usage(row)?.background ?? 0) - before).toBeLessThan(
				5_000_000,
			);
		} finally {
			child.kill();
			probe.dispose();
		}
	});

	it("reads a single process and none of another user's", async () => {
		const probe = new DarwinProcessProbe();
		try {
			const self = await probe.row(process.pid);
			expect(self?.ppid).toBe(process.ppid);
			expect(await probe.row(1)).toBeNull();
		} finally {
			probe.dispose();
		}
	});
});

const MIN_BACKGROUND_NS = 5_000_000;
const BACKGROUND_WAIT_MS = 10_000;
const CHILD_WAIT_MS = 6_000;
const POLL_MS = 50;

/**
 * Wait until a lowered process accrues measurable background CPU time. Under
 * heavy normal-QoS load macOS starves background-QoS threads by design, so a
 * short fixed sleep flakes even when lowering worked.
 */
async function waitForBackgroundGrowth(
	read: () => number,
	baseline: number,
): Promise<number> {
	const deadline = Date.now() + BACKGROUND_WAIT_MS;
	let gained = read() - baseline;
	while (gained < MIN_BACKGROUND_NS && Date.now() < deadline) {
		await Bun.sleep(POLL_MS);
		gained = read() - baseline;
	}
	return gained;
}

async function waitForChild(
	probe: DarwinProcessProbe,
	ppid: number,
): Promise<ProcessRow | undefined> {
	const deadline = Date.now() + CHILD_WAIT_MS;
	while (Date.now() < deadline) {
		const child = (await probe.list())?.find((each) => each.ppid === ppid);
		if (child !== undefined) {
			return child;
		}
		await Bun.sleep(POLL_MS);
	}
	return undefined;
}
