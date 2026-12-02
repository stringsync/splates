import { beforeEach, describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakePs } from "core/system/testing";
import { Testing } from "../testing";
import { ConversationFollower } from "./conversation-follower";

describe("follow", () => {
	let ps: FakePs;
	let log: MemoryLogger;
	let sent: { url: string; origin: string | null; body: unknown }[];
	let status: number;

	beforeEach(() => {
		ps = new FakePs();
		log = new MemoryLogger();
		sent = [];
		status = 200;
	});

	const send = async (url: string, init: RequestInit) => {
		sent.push({
			url,
			origin: new Headers(init.headers).get("origin"),
			body: JSON.parse(String(init.body)),
		});
		return new Response("{}", { status });
	};

	it("tells the server in the env which task the conversation is in now", async () => {
		ps.setEnv({
			SPLATES_CONVERSATION: "c1",
			SPLATES_DEV: "http://localhost:4270",
		});

		await new ConversationFollower({ ps, log, send }).follow("alpha");
		await new ConversationFollower({ ps, log, send }).follow(null, {
			from: "alpha",
			ended: "merged",
		});
		await new ConversationFollower({ ps, log, send }).follow("part", {
			base: "task/alpha",
		});

		expect(sent).toEqual([
			{
				url: "http://localhost:4270/api/conversations/c1/task",
				origin: "http://localhost:4270",
				body: { task: "alpha" },
			},
			{
				url: "http://localhost:4270/api/conversations/c1/task",
				origin: "http://localhost:4270",
				body: { task: null, from: "alpha", ended: "merged" },
			},
			{
				url: "http://localhost:4270/api/conversations/c1/task",
				origin: "http://localhost:4270",
				body: { task: "part", base: "task/alpha" },
			},
		]);
		expect(log.entries).toEqual([]);
	});

	it("waits on the server only so long, so a stalled one cannot hold the task command", async () => {
		ps.setEnv({
			SPLATES_CONVERSATION: "c1",
			SPLATES_DEV: "http://localhost:4270",
		});
		let signal: AbortSignal | null | undefined;

		await new ConversationFollower({
			ps,
			log,
			send: async (_url, init) => {
				signal = init.signal;
				return new Response("{}");
			},
		}).follow("alpha");

		expect(signal).toBeInstanceOf(AbortSignal);
	});

	it("says nothing outside a conversation", async () => {
		await new ConversationFollower({ ps, log, send }).follow("alpha");

		expect(sent).toEqual([]);
	});

	it("notes a server that refuses or is gone, and goes on", async () => {
		ps.setEnv({
			SPLATES_CONVERSATION: "c1",
			SPLATES_DEV: "http://localhost:1",
		});
		status = 404;

		await new ConversationFollower({ ps, log, send }).follow("alpha");
		await new ConversationFollower({
			ps,
			log,
			send: () => Promise.reject(new Error("refused")),
		}).follow("alpha");

		expect(log.entries.map((entry) => String(entry.message))).toEqual([
			"splates server did not move the conversation: 404",
			"splates server at http://localhost:1 could not be told of the move: refused",
		]);
	});

	it("is left out of a test's commands run from an agent in splates server", async () => {
		const outer = {
			SPLATES_CONVERSATION: process.env.SPLATES_CONVERSATION,
			SPLATES_DEV: process.env.SPLATES_DEV,
		};
		process.env.SPLATES_CONVERSATION = "c1";
		process.env.SPLATES_DEV = "http://localhost:4270";
		try {
			await using testing = await Testing.open({ init: false });

			expect(testing.ps.env("SPLATES_CONVERSATION")).toBeUndefined();
			expect(testing.ps.env("SPLATES_DEV")).toBeUndefined();
		} finally {
			restoreEnv(outer);
		}
	});
});

/** Puts each of `outer` back in the process's env as it was, unset where it was. */
function restoreEnv(outer: Record<string, string | undefined>): void {
	for (const [name, value] of Object.entries(outer)) {
		if (value === undefined) {
			delete process.env[name];
		} else {
			process.env[name] = value;
		}
	}
}
