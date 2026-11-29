import { describe, expect, it } from "bun:test";
import { FakePs } from "core/system/testing";
import { PsProcessProbe, parsePs } from "./ps-processes";

describe("ps fallback", () => {
	it("reads ps rows of one user, with start times to the second", () => {
		const rows = parsePs(
			[
				"  10     1    10   501   1:02.50  2048 Sat Nov 28 16:28:38 2026",
				"  11    10    10     0   0:00.00  1024 Sat Nov 28 16:28:39 2026",
				"garbage",
			].join("\n"),
			501,
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			pid: 10,
			ppid: 1,
			pgid: 10,
			cpu: 62.5e9,
			memory: 2048 * 1024,
			background: null,
		});
		expect(rows[0]?.start).toBe(Date.parse("Sat Nov 28 16:28:38 2026") * 1000);
	});

	it("reads one process on its own, and none of another user's", async () => {
		const ps = new FakePs();
		const uid = process.getuid?.() ?? 0;
		ps.setCaptureOutput(
			`  10     1    10   ${uid}   0:01.00  2048 Sat Nov 28 16:28:38 2026\n`,
			"",
		);
		const probe = new PsProcessProbe(ps);
		expect(await probe.row(10)).toEqual({
			pid: 10,
			ppid: 1,
			pgid: 10,
			start: Date.parse("Sat Nov 28 16:28:38 2026") * 1000,
		});
		expect(ps.getCalls().at(-1)).toContain("-p 10");
		expect(await probe.row(11)).toBeNull();
		ps.setCaptureOutput(
			`  10     1    10   ${uid + 1}   0:01.00  2048 Sat Nov 28 16:28:38 2026\n`,
			"",
		);
		expect(await probe.row(10)).toBeNull();
	});
});
