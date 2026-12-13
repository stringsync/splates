import { describe, expect, it } from "bun:test";
import { FakeFs } from "core/system/testing";
import { LocalMediaStore, UploadRoutes } from "./index";

describe("LocalMediaStore", () => {
	it("stages a file in sequential chunks, tolerates duplicate chunk retries, and moves it into media/files", async () => {
		const fs = new FakeFs();
		let now = 1_000_000;
		const store = new LocalMediaStore(fs, "/project/media", {
			chunkBytes: 4,
			maxUploadBytes: 100,
			now: () => now,
		});

		const started = await store.start({
			name: "demo.mp4",
			mimeType: "video/mp4",
			size: 10,
		});
		expect(started.chunkSize).toBe(4);

		const part1 = new Uint8Array([0, 1, 2, 3]);
		const part2 = new Uint8Array([4, 5, 6, 7]);
		const part3 = new Uint8Array([8, 9]);

		expect(await store.writeChunk(started.id, 0, part1)).toEqual({
			received: 4,
		});
		// Retrying an already-written chunk is idempotent.
		expect(await store.writeChunk(started.id, 0, part1)).toEqual({
			received: 4,
		});
		expect(await store.writeChunk(started.id, 4, part2)).toEqual({
			received: 8,
		});
		expect(await store.writeChunk(started.id, 8, part3)).toEqual({
			received: 10,
		});

		const done = await store.complete(started.id);
		expect(done).toEqual({
			id: started.id,
			name: "demo.mp4",
			mimeType: "video/mp4",
			size: 10,
		});

		const staged = await store.take(started.id);
		expect(staged.size).toBe(10);
		expect(staged.sha256).toMatch(/^[0-9a-f]{64}$/);
		const storedPath = await store.putFromFile(
			"conversations/c1/clip.mp4",
			staged.dataPath,
		);
		await staged.dispose();

		expect(store.owns(storedPath)).toBe(true);
		expect(await store.pathOf("conversations/c1/clip.mp4")).toBe(storedPath);
		expect(await fs.readBytes(storedPath)).toEqual(
			new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
		);
		expect(await fs.exists(`/project/media/staging/${started.id}`)).toBe(false);
		now += 1000;
	});

	it("rejects files over maxUploadBytes with too_large", () => {
		const fs = new FakeFs();
		const store = new LocalMediaStore(fs, "/project/media", {
			maxUploadBytes: 10,
		});
		return expect(
			store.start({ name: "huge.mov", mimeType: "video/quicktime", size: 11 }),
		).rejects.toMatchObject({ reason: "too_large" });
	});

	it("prunes abandoned staging dirs past 1h, expired files past TTL, and oldest/largest files over capacity", async () => {
		const fs = new FakeFs();
		const day = 24 * 60 * 60 * 1000;
		let now = 30 * day;
		const store = new LocalMediaStore(fs, "/project/media", {
			retentionMs: 14 * day,
			capacity: 10,
			stagingTtlMs: 60 * 60 * 1000,
			now: () => now,
		});

		now = 30 * day - 2 * 60 * 60 * 1000;
		const stale = await store.start({
			name: "abandoned.mp4",
			mimeType: "video/mp4",
			size: 5,
		});
		await store.writeChunk(stale.id, 0, new Uint8Array([1, 2]));

		now = 10 * day;
		const expiredPath = await store.putBytes(
			"conversations/old/expired.mp4",
			new Uint8Array(6),
		);

		// Two files from 5 days ago (same day bucket: larger one should evict first when over capacity).
		now = 25 * day + 1000;
		const day5Small = await store.putBytes(
			"conversations/c2/small.mp4",
			new Uint8Array(3),
		);
		now = 25 * day + 2000;
		const day5Big = await store.putBytes(
			"conversations/c2/big.mp4",
			new Uint8Array(6),
		);

		// Brand new file from today (6 bytes): together with day5Small (3) + day5Big (6) = 15 > 10.
		now = 30 * day;
		const fresh = await store.putBytes(
			"conversations/c3/fresh.mp4",
			new Uint8Array(6),
		);

		const result = await store.prune(now);
		expect(result.prunedStaging).toBe(1);
		expect(result.prunedFiles).toBe(2);
		expect(await fs.exists(`/project/media/staging/${stale.id}`)).toBe(false);
		expect(await fs.exists(expiredPath)).toBe(false);
		// day5Big (6 bytes) evicted before day5Small (3 bytes) to fit under 10 bytes (3 + 6 = 9 <= 10).
		expect(await fs.exists(day5Big)).toBe(false);
		expect(await fs.exists(day5Small)).toBe(true);
		expect(await fs.exists(fresh)).toBe(true);
	});

	it("serves chunk upload lifecycle over UploadRoutes", async () => {
		const fs = new FakeFs();
		const store = new LocalMediaStore(fs, "/project/media", {
			chunkBytes: 5,
			maxUploadBytes: 50,
		});
		const routes = new UploadRoutes(store);

		const startRes = await routes.startUpload(
			new Request("http://localhost/api/uploads", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					name: "clip.mov",
					mimeType: "video/quicktime",
					size: 8,
				}),
			}),
		);
		expect(startRes.status).toBe(200);
		const started = (await startRes.json()) as {
			id: string;
			chunkSize: number;
		};
		expect(started.chunkSize).toBe(5);

		const chunk1 = await routes.uploadChunk(
			new Request(`http://localhost/api/uploads/${started.id}`, {
				method: "PUT",
				headers: { "x-upload-offset": "0" },
				body: new Uint8Array([1, 2, 3, 4, 5]),
			}),
		);
		expect(chunk1.status).toBe(200);
		expect(await chunk1.json()).toEqual({ received: 5 });

		const chunk2 = await routes.uploadChunk(
			new Request(`http://localhost/api/uploads/${started.id}`, {
				method: "PUT",
				headers: { "x-upload-offset": "5" },
				body: new Uint8Array([6, 7, 8]),
			}),
		);
		expect(chunk2.status).toBe(200);
		expect(await chunk2.json()).toEqual({ received: 8 });

		const doneRes = await routes.completeUpload(
			new Request(`http://localhost/api/uploads/${started.id}/complete`, {
				method: "POST",
			}),
		);
		expect(doneRes.status).toBe(200);
		expect(await doneRes.json()).toEqual({
			id: started.id,
			name: "clip.mov",
			mimeType: "video/quicktime",
			size: 8,
		});
	});
});
