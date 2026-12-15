import { describe, expect, test } from "bun:test";
import {
	extractConversationLogDecisions,
	extractConversationReplyDecisions,
} from "./extract";

const DECIDED_TURN = `Checked prior art and kept building.

## 🧭 Decided: Start collapsed on mobile

**Precedent:** 2026-12-13 · \`plan-decision-card\`: Kept settled cards folded to one quiet row until opened.

1. Should decision-skip cards start collapsed or expanded on mobile?
   - (a) Start collapsed as a one-line bar, opening details on tap (chosen)
   - (b) Expand inline by default like a live question card`;

const OVERRULE_REPLY = `Overrule: Start collapsed on mobile

> **Should decision-skip cards start collapsed or expanded on mobile?**

- (b) Expand inline by default like a live question card

Prefer catching wrong precedents without tapping.`;

describe("Decided card overrule decision extraction", () => {
	test("extractConversationReplyDecisions records an overturned decision from an Overrule reply", () => {
		const extracted = extractConversationReplyDecisions({
			conversationId: "conv-1",
			project: "/repo/mono",
			task: "decision-skip-cards",
			at: "2026-12-15T14:00:00Z",
			agentText: DECIDED_TURN,
			userText: OVERRULE_REPLY,
			messageIndex: 4,
		});
		expect(extracted).toHaveLength(1);
		expect(extracted[0]).toMatchObject({
			kind: "question",
			source: "conversation",
			outcome: "overturned",
			question:
				"Should decision-skip cards start collapsed or expanded on mobile?",
			agentPick:
				"(a) Start collapsed as a one-line bar, opening details on tap",
		});
		expect(extracted[0]?.userAnswer).toContain(
			"(b) Expand inline by default like a live question card",
		);
		expect(extracted[0]?.userAnswer).toContain(
			"Prefer catching wrong precedents without tapping.",
		);
	});

	test("extractConversationLogDecisions pairs an Overrule reply sent several turns after the Decided card", () => {
		const lines = [
			JSON.stringify({
				kind: "start",
				id: "conv-2",
				agent: "codex",
				task: "decision-skip-cards",
				createdAt: "2026-12-15T13:00:00Z",
			}),
			JSON.stringify({
				kind: "update",
				at: "2026-12-15T13:01:00Z",
				update: {
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: DECIDED_TURN },
				},
			}),
			JSON.stringify({
				kind: "prompt",
				at: "2026-12-15T13:02:00Z",
				text: "Looks good, keep going.",
			}),
			JSON.stringify({
				kind: "update",
				at: "2026-12-15T13:03:00Z",
				update: {
					sessionUpdate: "agent_message_chunk",
					content: {
						type: "text",
						text: "Finished building and running tests.",
					},
				},
			}),
			JSON.stringify({
				kind: "prompt",
				at: "2026-12-15T13:04:00Z",
				text: OVERRULE_REPLY,
			}),
		];
		const extracted = extractConversationLogDecisions({
			project: "/repo/mono",
			conversationId: "conv-2",
			lines,
		});
		expect(extracted).toHaveLength(1);
		expect(extracted[0]?.outcome).toBe("overturned");
		expect(extracted[0]?.question).toBe(
			"Should decision-skip cards start collapsed or expanded on mobile?",
		);
	});
});
