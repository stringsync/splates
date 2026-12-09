import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { listed } from "@splates/server/conversations/browser";
import { ConversationCache } from "./conversation-cache";
import { ConversationFeed } from "./conversation-feed";
import { conversation, message, Testing, waitFor } from "./testing";

describe("Complete conversation reads", () => {
	let testing: Testing;
	let feed: ConversationFeed;
	let release: () => void;
	beforeEach(() => {
		testing = new Testing();
		feed = new ConversationFeed();
		const old = conversation({ messages: [message("agent", "Old answer")] });
		feed.seed([listed(old)]);
		testing.wholes.c1 = old;
		release = testing.holdHistory("c1");
	});
	afterEach(() => {
		feed.dispose();
		testing.dispose();
	});

	it("shares pending reads and lets all callers observe a retryable failure", async () => {
		testing.wholes.c1 = 503;
		const first = feed.whole("c1");
		expect(feed.whole("c1")).toBe(first);
		release();
		await first;
		expect(feed.history.failure("c1")).toContain("Couldn't load");
		testing.wholes.c1 = conversation();
		await feed.whole("c1");
		expect(feed.history.failure("c1")).toBeNull();
		expect(feed.current("c1")?.summary).toBeUndefined();
	});

	it("does not bring back a conversation removed during its read", async () => {
		testing.wholes.c1 = conversation();
		const reading = feed.whole("c1");
		feed.drop("c1");
		release();
		await reading;
		expect(feed.conversations).toEqual([]);
		expect(feed.history.kept("c1")).toBeUndefined();
	});

	it("ignores a read from a disposed feed", async () => {
		testing.wholes.c1 = conversation();
		const reading = feed.whole("c1");
		feed.dispose();
		release();
		await reading;
		expect(feed.current("c1")?.summary).toBe(true);
		expect(feed.history.kept("c1")).toBeUndefined();
	});

	it("keeps same-id histories isolated by project when the old request finishes last", async () => {
		const other = new ConversationFeed(undefined, undefined, undefined, {
			project: "other",
		});
		try {
			testing.wholes.c1 = conversation({ title: "Old project" });
			const reading = feed.whole("c1");
			other.seed([listed(conversation())]);
			testing.wholes.c1 = conversation({ title: "Other project" });
			const releaseOther = testing.holdHistory("c1");
			const second = other.whole("c1");
			releaseOther();
			await second;
			release();
			await reading;
			expect(other.history.kept("c1")?.title).toBe("Other project");
			expect(feed.history.kept("c1")?.title).toBe("Old project");
			expect(testing.asked).toContain("/api/conversations/c1?project=other");
		} finally {
			other.dispose();
		}
	});

	it("does not let an old history overwrite a newer reconnect listing", async () => {
		const newer = conversation({ messages: [message("agent", "New answer")] });
		const reading = feed.whole("c1");
		testing.talk = { agents: [], conversations: [listed(newer)] };
		feed.start();
		await waitFor(() =>
			expect(feed.current("c1")?.messages).toEqual(newer.messages),
		);
		testing.wholes.c1 = newer;
		release();
		await reading;
		expect(feed.history.kept("c1")?.messages).toEqual(newer.messages);
		expect(
			testing.asked.filter((path) => path === "/api/conversations/c1"),
		).toHaveLength(2);
	});

	it("bounds retries when summaries keep changing during reads", async () => {
		testing.wholes.c1 = conversation();
		const reading = feed.whole("c1");
		for (let attempt = 1; attempt <= 3; attempt++) {
			await waitFor(() =>
				expect(
					testing.asked.filter((path) => path === "/api/conversations/c1"),
				).toHaveLength(attempt),
			);
			feed.put(listed(conversation({ title: `Revision ${attempt}` })));
			const next = testing.holdHistory("c1");
			release();
			release = next;
		}
		await reading;
		expect(feed.history.failure("c1")).toContain("changed while loading");
		expect(feed.current("c1")?.summary).toBe(true);
	});

	it("keeps pending writes held and sends apart over retained history during refresh", async () => {
		const old = conversation({ messages: [message("agent", "Old answer")] });
		feed.put(old);
		feed.put(listed({ ...old, title: "Refreshed title" }));
		let finish = () => {};
		const writing = feed.expect(
			"c1",
			{ pinned: true },
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		);
		const sending = feed.send("c1", "New prompt");
		const shown = feed.conversations.map((state) => feed.history.shown(state));
		expect(shown).toMatchObject([
			{
				title: "Refreshed title",
				pinned: false,
				messages: old.messages,
			},
		]);
		expect(feed.sending.get("c1")).toEqual([sending]);
		expect(feed.pending("c1")).toBe(true);
		feed.refused("c1", sending, new Error("Not sent"));
		expect(
			feed.conversations.map((state) => feed.history.shown(state).messages),
		).toEqual([old.messages]);
		finish();
		await writing;
	});
	it("keeps an archived conversation's menus, which its listing leaves out, once read whole", () => {
		const commands = [{ name: "review", description: "Review it", hint: null }];
		const whole = conversation({ archived: true, commands });
		feed.put(whole);
		const listing = listed({ ...whole, title: "Renamed" });
		feed.put(listing);
		expect(listing.commands).toEqual([]);
		expect(feed.history.shown(listing)).toMatchObject({
			title: "Renamed",
			commands,
		});
	});

	it("never shows stale cached messages when a newer summary revision arrives", () => {
		const old = conversation({
			id: "c1",
			revision: "tok:1",
			messages: [message("agent", "Old reply")],
		});
		feed.put(old);
		const newer = listed(
			conversation({
				id: "c1",
				revision: "tok:2",
				messages: [message("agent", "New reply")],
			}),
		);
		feed.put(newer);
		const shown = feed.history.shown(newer);
		expect(shown.summary).toBe(true);
		expect(shown.messages).toEqual(newer.messages);
		expect(feed.history.kept("c1")).toBeUndefined();
	});

	it("demotes LRU-evicted conversations back to summaries while keeping the pinned one full", () => {
		const cache = new ConversationCache({
			maxEntries: 2,
			maxBytes: 10_000_000,
		});
		const bounded = new ConversationFeed(undefined, undefined, undefined, {
			cache,
			project: "mono",
		});
		try {
			const c1 = conversation({
				id: "c1",
				revision: "r:1",
				messages: [message("agent", "One")],
			});
			const c2 = conversation({
				id: "c2",
				revision: "r:1",
				messages: [message("agent", "Two")],
			});
			const c3 = conversation({
				id: "c3",
				revision: "r:1",
				messages: [message("agent", "Three")],
			});
			bounded.put(c1);
			bounded.history.pin("c1");
			bounded.put(c2);
			bounded.put(c3);

			expect(bounded.current("c1")?.summary).toBeUndefined();
			expect(bounded.current("c2")?.summary).toBe(true);
			expect(bounded.current("c3")?.summary).toBeUndefined();
		} finally {
			bounded.dispose();
		}
	});

	it("hydrates matching summaries immediately from a shared cache after project switch", () => {
		const cache = new ConversationCache({
			maxEntries: 16,
			maxBytes: 16 * 1024 * 1024,
		});
		const full = conversation({
			id: "c1",
			revision: "r:3",
			messages: [message("agent", "Full body")],
		});
		const first = new ConversationFeed(undefined, undefined, undefined, {
			cache,
			project: "wren",
		});
		first.put(full);
		first.dispose();

		// Switching back to wren seeds summaries; matching revision hydrates immediately.
		const returned = new ConversationFeed(undefined, undefined, undefined, {
			cache,
			project: "wren",
		});
		try {
			returned.seed([listed(full)]);
			expect(returned.current("c1")?.summary).toBeUndefined();
			expect(returned.current("c1")?.messages).toEqual(full.messages);
		} finally {
			returned.dispose();
		}
	});
});
