import { describe, expect, test } from "bun:test";
import type { Entry } from "../conversations";
import { MemoryStorage } from "../storage/testing";
import { Outcomes } from "./outcomes";
import { combine, summarize } from "./stats";
import { taskLog } from "./task-log";

const DECIDED_A = `## 🧭 Decided: Start collapsed on mobile

**Precedent:** 2026-12-13 · \`plan-decision-card\`: Fold settled cards.

1. Should decision-skip cards start collapsed on mobile?
   - (a) Start collapsed (chosen)
   - (b) Expand inline`;

const DECIDED_B = `## 🧭 Decided: Keep blue for asked bars

**Precedent:** 2026-12-10 · \`stats-boards\`: Primary series uses blue.

1. Which color for asked questions on Stats?
   - (a) Blue (chosen)
   - (b) Neutral gray`;

const OVERRULE_A = `Overrule: Start collapsed on mobile

> **Should decision-skip cards start collapsed on mobile?**

- (b) Expand inline`;

describe("Decision-skip stats tallying", () => {
	test("taskLog counts decisionsSkipped and decisionsOverruled across later turns", async () => {
		const storage = new MemoryStorage();
		const log = storage.log<Entry>("conv.jsonl");
		await log.append({
			kind: "start",
			id: "conv-1",
			agent: "codex",
			task: "demo",
			createdAt: "2026-12-15T10:00:00Z",
		});
		await log.append({
			kind: "update",
			at: "2026-12-15T10:01:00Z",
			update: {
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `${DECIDED_A}\n\n${DECIDED_B}` },
			},
		});
		await log.append({
			kind: "prompt",
			at: "2026-12-15T10:02:00Z",
			text: "Carry on",
		});
		await log.append({
			kind: "update",
			at: "2026-12-15T10:03:00Z",
			update: {
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "Done with first half." },
			},
		});
		await log.append({
			kind: "prompt",
			at: "2026-12-15T10:04:00Z",
			text: OVERRULE_A,
		});

		const summary = await taskLog(
			log,
			"2026-12-15T10:00:00Z",
			"2026-12-15T10:05:00Z",
		);
		expect(summary?.decisionsSkipped).toBe(2);
		expect(summary?.decisionsOverruled).toBe(1);
		expect(summary?.questionsAsked).toBe(0);
	});

	test("Outcomes supplements post-merge overrules idempotently and summarize rolls them into Tally", async () => {
		const storage = new MemoryStorage();
		const outcomes = new Outcomes(storage);
		await outcomes.record({
			project: "/repo/mono",
			task: "demo",
			base: "main",
			ended: "merged",
			startedAt: "2026-12-15T10:00:00Z",
			endedAt: "2026-12-15T10:10:00Z",
			questionRounds: 1,
			reviewRounds: 0,
			failedMerges: 0,
			questionsAsked: 3,
			decisionsSkipped: 2,
			decisionsOverruled: 0,
			conversation: "conv-1",
			agent: "codex",
			model: "gpt-5",
		});

		await outcomes.recordOverrule({
			project: "/repo/mono",
			conversation: "conv-1",
			cardKey: "1:start collapsed on mobile",
			at: "2026-12-15T10:20:00Z",
		});
		await outcomes.recordOverrule({
			project: "/repo/mono",
			conversation: "conv-1",
			cardKey: "1:start collapsed on mobile",
			at: "2026-12-15T10:21:00Z",
		});

		const list = await outcomes.list();
		expect(list[0]?.decisionsOverruled).toBe(1);

		const stats = summarize(list, {
			period: "1d",
			now: new Date("2026-12-15T11:00:00Z"),
		});
		const total = combine(stats.buckets);
		expect(total.questionsAsked).toBe(3);
		expect(total.decisionsSkipped).toBe(2);
		expect(total.decisionsOverruled).toBe(1);
	});
});
