import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeFs } from "core/system/testing";
import { LeaseMarkerFile } from "../governor";
import { LeaseGatedLock } from "./lease-gated-lock";

const PATH = "/home/exclusive-lease.json";

function gated() {
	const fs = new FakeFs();
	const calls: string[] = [];
	const clock = { now: 1000 };
	const log = new MemoryLogger();
	const lock = new LeaseGatedLock(
		{
			acquire: async () => void calls.push("acquire"),
			release: async () => void calls.push("release"),
			releaseIfOurs: async () => void calls.push("ours"),
		},
		{ fs, path: PATH, log, now: () => clock.now, pollMs: 2 },
	);
	return { fs, calls, clock, log, lock, marker: new LeaseMarkerFile(fs, PATH) };
}

describe("LeaseGatedLock", () => {
	it("asks for the premerge lock at once with no lease announced", async () => {
		const { lock, calls } = gated();
		await lock.acquire();
		expect(calls).toEqual(["acquire"]);
	});

	it("waits while a lease holds the machine, saying why once, and goes on once it ends", async () => {
		const { lock, calls, log, marker, fs } = gated();
		await fs.mkdir("/home", { recursive: true });
		await marker.write({ id: "a", label: "vexml render", until: 60_000 });
		const acquiring = lock.acquire();
		await Bun.sleep(20);
		expect(calls).toEqual([]);
		expect(log.entries.map((each) => each.message)).toEqual([
			"waiting for benchmark: vexml render holds the machine for an exclusive run; the merge goes on once it ends",
		]);
		await marker.write(null);
		await acquiring;
		expect(calls).toEqual(["acquire"]);
	});

	it("ignores a marker left lapsed by a server that died", async () => {
		const { lock, calls, marker, fs } = gated();
		await fs.mkdir("/home", { recursive: true });
		await marker.write({ id: "a", label: "bench", until: 500 });
		await lock.acquire();
		expect(calls).toEqual(["acquire"]);
	});

	it("stops waiting when the merge stops wanting the lock", async () => {
		const { lock, calls, marker, fs } = gated();
		await fs.mkdir("/home", { recursive: true });
		await marker.write({ id: "a", label: "bench", until: 60_000 });
		const stop = new AbortController();
		const acquiring = lock.acquire(undefined, stop.signal);
		stop.abort(new Error("landed"));
		expect(acquiring).rejects.toThrow("landed");
		expect(calls).toEqual([]);
	});
});
