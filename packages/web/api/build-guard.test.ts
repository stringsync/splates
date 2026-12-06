import { describe, expect, it } from "bun:test";
import { BUILD_HEADER } from "@splates/server/server/browser";
import { Duration } from "core/time";
import { FakeWallClock } from "core/time/testing";
import { BuildGuard, type BuildStorage } from "./build-guard";

describe("BuildGuard", () => {
	it("passes responses through when builds match or either build is absent", async () => {
		let reloads = 0;
		const target = { reload: () => reloads++ };
		const clock = new FakeWallClock(100_000);
		const storage = memoryStorage();

		const guard = new BuildGuard({ build: "v1", clock, storage, target });
		const same = responseWith("v1");
		expect(await guard.check(same)).toBe(same);
		const missing = responseWith(null);
		expect(await guard.check(missing)).toBe(missing);

		const unbuilt = new BuildGuard({ build: null, clock, storage, target });
		const anyBuild = responseWith("v2");
		expect(await unbuilt.check(anyBuild)).toBe(anyBuild);
		expect(reloads).toBe(0);
	});

	it("reloads once and holds all in-flight responses when the server build changes", async () => {
		let reloads = 0;
		const target = { reload: () => reloads++ };
		const clock = new FakeWallClock(100_000);
		const storage = memoryStorage();

		const guard = new BuildGuard({ build: "v1", clock, storage, target });
		const first = guard.check(responseWith("v2"));
		const second = guard.check(responseWith("v2"));

		expect(reloads).toBe(1);
		expect(await settled(first)).toBe(false);
		expect(await settled(second)).toBe(false);
	});

	it("suppresses a second reload within one minute across page reloads, then allows one after", async () => {
		let reloads = 0;
		const target = { reload: () => reloads++ };
		const clock = new FakeWallClock(100_000);
		const storage = memoryStorage();

		const firstLoad = new BuildGuard({ build: "v1", clock, storage, target });
		expect(await settled(firstLoad.check(responseWith("v2")))).toBe(false);
		expect(reloads).toBe(1);

		// Simulate a reloaded tab that still received old HTML within 1 minute.
		clock.advance(Duration.secs(59));
		const tooSoon = new BuildGuard({ build: "v1", clock, storage, target });
		const allowedThrough = responseWith("v2");
		expect(await tooSoon.check(allowedThrough)).toBe(allowedThrough);
		expect(reloads).toBe(1);

		// Once a full minute has elapsed, reloading is allowed again.
		clock.advance(Duration.secs(1));
		const afterCooldown = new BuildGuard({
			build: "v1",
			clock,
			storage,
			target,
		});
		expect(await settled(afterCooldown.check(responseWith("v2")))).toBe(false);
		expect(reloads).toBe(2);
	});

	it("still reloads when storage throws", async () => {
		let reloads = 0;
		const target = { reload: () => reloads++ };
		const broken: BuildStorage = {
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {
				throw new Error("denied");
			},
		};
		const guard = new BuildGuard({
			build: "v1",
			clock: new FakeWallClock(100_000),
			storage: broken,
			target,
		});
		expect(await settled(guard.check(responseWith("v2")))).toBe(false);
		expect(reloads).toBe(1);
	});
});

function memoryStorage(): BuildStorage {
	const data = new Map<string, string>();
	return {
		getItem: (key) => data.get(key) ?? null,
		setItem: (key, value) => {
			data.set(key, value);
		},
	};
}

function responseWith(build: string | null): Response {
	return new Response("{}", {
		headers: build === null ? {} : { [BUILD_HEADER]: build },
	});
}

async function settled(promise: Promise<Response>): Promise<boolean> {
	const marker = Symbol("pending");
	const result = await Promise.race([
		promise,
		Promise.resolve(marker).then(() => marker),
	]);
	return result !== marker;
}
