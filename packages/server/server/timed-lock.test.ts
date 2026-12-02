import { beforeEach, describe, expect, it } from "bun:test";
import { ConsoleLogger } from "core/log";
import { TimedLock } from "./testing";

describe("TimedLock", () => {
	let calls: string[];
	let lock: TimedLock;

	beforeEach(() => {
		calls = [];
		const inner = {
			acquire: async () => void calls.push("acquire"),
			release: async () => void calls.push("release"),
			releaseIfOurs: async () => void calls.push("ours"),
		};
		const log = new ConsoleLogger();
		lock = new TimedLock(inner, 10, { ...log, error: () => {} } as never);
	});

	it("lets go of a lock held past its time", async () => {
		await lock.acquire();
		await Bun.sleep(40);
		expect(calls).toEqual(["acquire", "release"]);
	});

	it("releases once when its holder releases in time", async () => {
		await lock.acquire();
		await lock.release();
		await Bun.sleep(40);
		expect(calls).toEqual(["acquire", "release"]);
	});

	it("has its time again from a renewal", async () => {
		await lock.acquire();
		await Bun.sleep(6);
		lock.renew();
		await Bun.sleep(6);
		expect(calls).toEqual(["acquire"]);
		await Bun.sleep(40);
		expect(calls).toEqual(["acquire", "release"]);
	});

	it("holds for the time a renewal gives, past its own", async () => {
		await lock.acquire();
		lock.renew(60);
		await Bun.sleep(40);
		expect(calls).toEqual(["acquire"]);
		await Bun.sleep(40);
		expect(calls).toEqual(["acquire", "release"]);
	});

	it("renews nothing it no longer holds", async () => {
		await lock.acquire();
		await lock.release();
		lock.renew();
		await Bun.sleep(40);
		expect(calls).toEqual(["acquire", "release"]);
	});

	it("clears its hold timer on dispose", async () => {
		await lock.acquire();
		lock.dispose();
		await Bun.sleep(40);
		expect(calls).toEqual(["acquire"]);
	});

	it("leaves a later holder's lock alone when a holder it let go of releases", async () => {
		const first = await lock.hold();
		await Bun.sleep(40);
		await lock.hold();

		await first.release();
		await first.renew();

		expect(calls).toEqual(["acquire", "release", "acquire"]);
		await lock.release();
	});

	it("lets a later holder go only on its own time, not an earlier holder's", async () => {
		lock = new TimedLock(
			{
				acquire: async () => void calls.push("acquire"),
				release: async () => void calls.push("release"),
				releaseIfOurs: async () => void calls.push("ours"),
			},
			30,
			{ ...new ConsoleLogger(), error: () => {} } as never,
		);
		await lock.hold();
		await Bun.sleep(20);
		await lock.hold();
		await Bun.sleep(20);

		expect(calls).toEqual(["acquire", "acquire"]);
		await lock.release();
	});
});
