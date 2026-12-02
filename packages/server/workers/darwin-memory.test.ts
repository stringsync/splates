import { describe, expect, it } from "bun:test";
import os from "node:os";
import { darwinAvailable } from "./darwin-memory";
import { heldPages, pressureOf, swapOf, vmPages } from "./testing";

describe("darwin memory", () => {
	it("counts app memory, wired and compressed, not file cache", () => {
		const stats = new Uint32Array(40);
		stats[0] = 1000; // free
		stats[2] = 5000; // inactive
		stats[3] = 30; // wired
		stats[22] = 10; // purgeable
		stats[32] = 5; // compressor
		stats[34] = 9000; // file-backed
		stats[35] = 100; // anonymous
		expect(heldPages(stats)).toBe(125);
	});

	it("never takes purgeable below nothing", () => {
		const stats = new Uint32Array(40);
		stats[22] = 10;
		stats[3] = 30;
		expect(heldPages(stats)).toBe(30);
	});

	it.if(process.platform === "darwin")("agrees with vm_stat", () => {
		const total = os.totalmem();
		const { stdout } = Bun.spawnSync(["vm_stat"]);
		const text = stdout.toString();
		const pages = (name: string) =>
			Number(text.match(new RegExp(`${name}:\\s+(\\d+)`))?.[1]);
		const size = Number(text.match(/page size of (\d+)/)?.[1]);
		const held =
			(pages("Anonymous pages") -
				pages("Pages purgeable") +
				pages("Pages wired down") +
				pages("Pages occupied by compressor")) *
			size;
		const available = darwinAvailable(total);
		expect(available).not.toBeNull();
		// The two read moments apart on a machine in use.
		expect(Math.abs((available ?? 0) - (total - held))).toBeLessThan(
			total * 0.05,
		);
	});
});

describe("darwin memory readings", () => {
	it("reads what is available, the compressor and paging counters from vm_statistics64", () => {
		const stats = new Uint32Array(40);
		stats[0] = 1000; // free, speculative within it
		stats[2] = 5000; // inactive
		stats[10] = 7; // pageouts, low word
		stats[22] = 10; // purgeable
		stats[23] = 400; // speculative
		stats[26] = 3; // compressions, low word
		stats[27] = 1; // compressions, high word
		stats[30] = 9; // swapouts
		stats[32] = 5; // compressor
		expect(vmPages(stats)).toMatchObject({
			available: 6010,
			purgeable: 10,
			compressor: 5,
			pageouts: 7,
			compressions: 2 ** 32 + 3,
			swapouts: 9,
		});
	});

	it("names the pressure levels and reads swap usage", () => {
		expect(pressureOf(1)).toBe("normal");
		expect(pressureOf(2)).toBe("warn");
		expect(pressureOf(4)).toBe("critical");
		expect(pressureOf(3)).toBeNull();
		expect(swapOf(new BigUint64Array([4096n, 1024n, 3072n, 0n]))).toEqual({
			total: 4096,
			used: 3072,
		});
	});
});
