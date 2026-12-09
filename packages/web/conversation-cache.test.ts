import { describe, expect, it } from "bun:test";
import { listed } from "@splates/server/conversations/browser";
import {
	ConversationCache,
	estimateConversationBytes,
} from "./conversation-cache";
import { conversation, message } from "./testing";

describe("ConversationCache", () => {
	it("evicts least-recently-used entries when exceeding entry count, skipping pinned", () => {
		const evicted: { scope: string; id: string }[] = [];
		const cache = new ConversationCache({
			maxEntries: 2,
			maxBytes: 10_000_000,
		});
		cache.events.on("evicted", (entry) => evicted.push(entry));

		const c1 = conversation({ id: "c1", revision: "r:1" });
		const c2 = conversation({ id: "c2", revision: "r:1" });
		const c3 = conversation({ id: "c3", revision: "r:1" });

		cache.put("mono", c1);
		cache.pin("mono", "c1");
		cache.put("mono", c2);
		cache.put("mono", c3);

		// c1 is pinned, so c2 (oldest unpinned) must be evicted instead of c1.
		expect(cache.get("mono", "c1")).toBe(c1);
		expect(cache.get("mono", "c2")).toBeUndefined();
		expect(cache.get("mono", "c3")).toBe(c3);
		expect(evicted).toEqual([{ scope: "mono", id: "c2" }]);
	});

	it("evicts oldest unpinned entries to stay within the byte budget", () => {
		const evicted: string[] = [];
		const cache = new ConversationCache({
			maxEntries: 16,
			maxBytes: 5_000,
		});
		cache.events.on("evicted", ({ id }) => evicted.push(id));

		const bigA = conversation({
			id: "a",
			revision: "r:1",
			messages: [message("agent", "x".repeat(3_000))],
		});
		const bigB = conversation({
			id: "b",
			revision: "r:1",
			messages: [message("agent", "y".repeat(3_000))],
		});

		cache.put("mono", bigA, 3_200);
		expect(cache.bytes).toBe(3_200);
		cache.put("mono", bigB, 3_200);

		expect(cache.get("mono", "a")).toBeUndefined();
		expect(cache.get("mono", "b")).toBe(bigB);
		expect(cache.bytes).toBe(3_200);
		expect(evicted).toEqual(["a"]);
	});

	it("rejects and drops a cached entry when the summary revision is newer", () => {
		const cache = new ConversationCache({
			maxEntries: 16,
			maxBytes: 16 * 1024 * 1024,
		});
		const full = conversation({
			id: "c1",
			revision: "tok:1",
			messages: [message("agent", "Old reply")],
		});
		cache.put("mono", full);

		// Same revision -> fresh hit.
		expect(cache.fresh("mono", listed(full))).toBe(full);

		// Newer revision (even if summary text looks identical, e.g. events/slots changed) -> miss & purged.
		const newerSummary = listed({ ...full, revision: "tok:2" });
		expect(cache.fresh("mono", newerSummary)).toBeUndefined();
		expect(cache.get("mono", "c1")).toBeUndefined();
		expect(cache.bytes).toBe(0);
	});

	it("isolates same conversation id across project scopes and estimates payload size", () => {
		const cache = new ConversationCache({
			maxEntries: 16,
			maxBytes: 16 * 1024 * 1024,
		});
		const first = conversation({
			id: "same",
			revision: "a:1",
			messages: [message("agent", "a".repeat(2_000))],
		});
		const second = conversation({
			id: "same",
			revision: "b:1",
			messages: [message("agent", "b".repeat(500))],
		});
		cache.put("mono", first);
		cache.put("wren", second);

		expect(cache.get("mono", "same")).toBe(first);
		expect(cache.get("wren", "same")).toBe(second);
		expect(estimateConversationBytes(first)).toBeGreaterThan(2_000);
		expect(estimateConversationBytes(second)).toBeLessThan(
			estimateConversationBytes(first),
		);
	});
});
