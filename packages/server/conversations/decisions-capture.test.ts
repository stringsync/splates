import { afterEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { FakeAgent, say } from "../agents/testing";
import { DecisionsStore } from "../decisions";
import { Conversations } from "./index";
import { until } from "./testing";

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

describe("Conversation decision capture", () => {
	const stores: DecisionsStore[] = [];

	afterEach(() => {
		for (const store of stores.splice(0)) {
			store.dispose();
		}
	});

	it("records user question-card answers into DecisionsStore when person replies", async () => {
		const fs = new FakeFs();
		await fs.mkdir("/repo");
		const agent = new FakeAgent();
		let turnNumber = 0;
		agent.turn = async (client, sessionId) => {
			turnNumber += 1;
			const text =
				turnNumber === 1
					? "1. Should selected sidebar icons stay monochrome?\n   - (a) Tint selected icons blue (chosen)\n   - (b) Keep all icons monochrome"
					: "Got it, keeping icons monochrome.";
			await client.sessionUpdate({ sessionId, update: say(text) });
			return "end_turn";
		};
		const store = new DecisionsStore(":memory:");
		stores.push(store);

		const conversations = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer: new FakeTimer(),
				clock: new FakeWallClock(Date.parse("2026-12-14T10:00:00Z")),
				ids: new CounterIdProvider(),
				launch: agent.launch,
				root: "/repo",
				decisions: store,
			},
		);

		try {
			const conv = await conversations.start("fake", {
				cwd: "/repo",
				task: "calm-sidebar",
			});
			await until(conv, "idle");
			await conv.prompt("Check sidebar icons", [], undefined, { person: true });
			await until(conv, "idle");

			await conv.prompt(
				"> **Should selected sidebar icons stay monochrome?**\n\n- (b) Keep all icons monochrome",
				[],
				undefined,
				{ person: true },
			);
			await until(conv, "idle");

			const hits = store.search("selected sidebar icons monochrome", {
				project: "/repo",
			});
			expect(hits).toHaveLength(1);
			expect(hits[0]?.decision.outcome).toBe("overturned");
			expect(hits[0]?.decision.task).toBe("calm-sidebar");
			expect(hits[0]?.decision.userAnswer).toContain(
				"Keep all icons monochrome",
			);
		} finally {
			conversations.dispose();
		}
	});
});
