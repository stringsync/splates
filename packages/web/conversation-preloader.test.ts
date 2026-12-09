import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ConversationState } from "@splates/server/conversations";
import { listed } from "@splates/server/conversations/browser";
import { Dispatcher } from "core/events";
import { ConversationCache } from "./conversation-cache";
import { ConversationPreloader } from "./conversation-preloader";
import type { InProject } from "./everywhere-feed";
import { LANDED } from "./landed-outcomes";
import { conversation, message, waitFor } from "./testing";

class FakeEverywhere {
	private readonly dispatcher = new Dispatcher<{ changed: undefined }>();
	readonly events = this.dispatcher.events;
	conversations: InProject<ConversationState>[] = [];

	emit(conversations: InProject<ConversationState>[]): void {
		this.conversations = conversations;
		this.dispatcher.dispatch("changed");
	}
}

describe("ConversationPreloader", () => {
	const originalFetch = globalThis.fetch;
	let everywhere: FakeEverywhere;
	let cache: ConversationCache;
	let fetchedUrls: string[];
	let responses: Map<string, () => Promise<Response>>;
	let preloader: ConversationPreloader;

	beforeEach(() => {
		everywhere = new FakeEverywhere();
		cache = new ConversationCache({
			maxEntries: 16,
			maxBytes: 16 * 1024 * 1024,
		});
		fetchedUrls = [];
		responses = new Map();
		LANDED.clear();
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			fetchedUrls.push(url);
			const handler = responses.get(url);
			if (handler !== undefined) {
				return handler();
			}
			return new Response(null, { status: 404 });
		}) as unknown as typeof fetch;
		preloader = new ConversationPreloader(everywhere, cache);
	});

	afterEach(() => {
		preloader.dispose();
		LANDED.clear();
		globalThis.fetch = originalFetch;
	});

	it("does not preload already-idle conversations on initial listing", async () => {
		const stop = preloader.start();
		try {
			const idle = conversation({
				id: "c1",
				status: "idle",
				revision: "r:1",
			});
			everywhere.emit([{ ...listed(idle), project: "wren" }]);
			await Bun.sleep(10);
			expect(fetchedUrls).toEqual([]);
			expect(cache.size).toBe(0);
		} finally {
			stop.dispose();
		}
	});

	it("preloads full state and report outcomes when a conversation finishes a turn", async () => {
		const stop = preloader.start();
		try {
			const running = conversation({
				id: "c1",
				status: "running",
				revision: "r:1",
			});
			const finished = conversation({
				id: "c1",
				status: "idle",
				revision: "r:2",
				messages: [
					message("user", "Ship it"),
					message(
						"agent",
						"## ✅ Merged fix-cache onto main\n\nCaches turn-finished threads.",
					),
				],
			});
			responses.set("/api/conversations/c1?project=wren", async () =>
				Response.json(finished),
			);
			responses.set("/api/tasks/fix-cache/outcome?project=wren", async () =>
				Response.json({
					task: "fix-cache",
					ended: "merged",
					durationMs: 1200,
					usd: null,
					lines: 10,
					files: 2,
				}),
			);

			everywhere.emit([{ ...listed(running), project: "wren" }]);
			everywhere.emit([{ ...listed(finished), project: "wren" }]);

			await waitFor(() => expect(cache.get("wren", "c1")).toBeDefined());
			expect(cache.get("wren", "c1")?.messages).toEqual(finished.messages);
			expect(fetchedUrls).toContain("/api/conversations/c1?project=wren");
			expect(fetchedUrls).toContain(
				"/api/tasks/fix-cache/outcome?project=wren",
			);
			expect(LANDED.get("fix-cache", "merged", "wren")).toBeDefined();
		} finally {
			stop.dispose();
		}
	});

	it("discards a preloaded response if a newer summary revision arrived mid-fetch", async () => {
		const stop = preloader.start();
		try {
			const running = conversation({
				id: "c1",
				status: "running",
				revision: "r:1",
			});
			const finishedV2 = conversation({
				id: "c1",
				status: "idle",
				revision: "r:2",
				messages: [message("agent", "v2")],
			});
			const newerV3 = conversation({
				id: "c1",
				status: "running",
				revision: "r:3",
				messages: [message("agent", "v3")],
			});

			let release: ((res: Response) => void) | undefined;
			responses.set(
				"/api/conversations/c1?project=wren",
				() =>
					new Promise<Response>((resolve) => {
						release = resolve;
					}),
			);

			everywhere.emit([{ ...listed(running), project: "wren" }]);
			everywhere.emit([{ ...listed(finishedV2), project: "wren" }]);
			await waitFor(() => expect(release).toBeDefined());

			// Before v2 arrives, the conversation advances to v3.
			everywhere.emit([{ ...listed(newerV3), project: "wren" }]);
			release?.(Response.json(finishedV2));
			await Bun.sleep(20);

			// Stale v2 must never enter the cache.
			expect(cache.get("wren", "c1")).toBeUndefined();
		} finally {
			stop.dispose();
		}
	});

	it("invalidates a cached entry immediately when its summary revision advances", () => {
		const stop = preloader.start();
		try {
			const v1 = conversation({
				id: "c1",
				status: "idle",
				revision: "r:1",
				messages: [message("agent", "v1")],
			});
			cache.put("wren", v1);
			everywhere.emit([{ ...listed(v1), project: "wren" }]);
			expect(cache.get("wren", "c1")).toBe(v1);

			const v2 = conversation({
				id: "c1",
				status: "idle",
				revision: "r:2",
				messages: [message("agent", "v2")],
			});
			everywhere.emit([{ ...listed(v2), project: "wren" }]);
			expect(cache.get("wren", "c1")).toBeUndefined();
		} finally {
			stop.dispose();
		}
	});
});
