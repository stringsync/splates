import { afterEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { FakeAgent, say } from "../agents/testing";
import { DecisionsStore } from "../decisions";
import { Outcomes } from "../stats";
import { MemoryStorage } from "../storage/testing";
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

	it("records an Overrule reply sent turns later into DecisionsStore and Outcomes", async () => {
		const fs = new FakeFs();
		await fs.mkdir("/repo");
		const agent = new FakeAgent();
		let turnNumber = 0;
		agent.turn = async (client, sessionId) => {
			turnNumber += 1;
			const text =
				turnNumber === 1
					? "## 🧭 Decided: Start collapsed on mobile\n\n**Precedent:** 2026-12-13 · `plan-decision-card`: Fold settled cards.\n\n1. Should decision-skip cards start collapsed on mobile?\n   - (a) Start collapsed (chosen)\n   - (b) Expand inline"
					: turnNumber === 2
						? "Finished building."
						: "Switching to expand inline.";
			await client.sessionUpdate({ sessionId, update: say(text) });
			return "end_turn";
		};
		const store = new DecisionsStore(":memory:");
		stores.push(store);
		const outcomes = new Outcomes(new MemoryStorage());

		const conversations = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer: new FakeTimer(),
				clock: new FakeWallClock(Date.parse("2026-12-15T10:00:00Z")),
				ids: new CounterIdProvider(),
				launch: agent.launch,
				root: "/repo",
				decisions: store,
				outcomes,
			},
		);

		try {
			const conv = await conversations.start("fake", {
				cwd: "/repo",
				task: "decision-skip-cards",
			});
			await until(conv, "idle");
			await conv.prompt("Build it", [], undefined, { person: true });
			await until(conv, "idle");
			await conv.prompt("Keep going", [], undefined, { person: true });
			await until(conv, "idle");

			await outcomes.record({
				project: "/repo",
				task: "decision-skip-cards",
				base: "main",
				ended: "merged",
				startedAt: "2026-12-15T09:50:00Z",
				endedAt: "2026-12-15T09:59:00Z",
				questionRounds: 0,
				reviewRounds: 0,
				failedMerges: 0,
				questionsAsked: 0,
				decisionsSkipped: 1,
				decisionsOverruled: 0,
				conversation: conv.id,
				agent: "fake",
				model: null,
			});

			await conv.prompt(
				"Overrule: Start collapsed on mobile\n\n> **Should decision-skip cards start collapsed on mobile?**\n\n- (b) Expand inline",
				[],
				undefined,
				{ person: true },
			);
			await until(conv, "idle");

			const hits = store.search("decision-skip cards start collapsed", {
				project: "/repo",
			});
			expect(hits).toHaveLength(1);
			expect(hits[0]?.decision.outcome).toBe("overturned");
			expect(hits[0]?.decision.userAnswer).toContain("Expand inline");

			const listed = await outcomes.list();
			expect(listed[0]?.decisionsOverruled).toBe(1);
		} finally {
			conversations.dispose();
		}
	});
});
