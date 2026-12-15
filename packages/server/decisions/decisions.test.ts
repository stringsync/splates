import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UuidProvider } from "core/id";
import { NodeFs } from "core/system";
import {
	extractConversationLogDecisions,
	parseTrustDecisionLine,
} from "./extract";
import {
	backfillDecisions,
	DecisionsStore,
	extractConversationReplyDecisions,
	extractFinishedTaskDecisions,
} from "./index";
import type { DecisionRecord } from "./types";

describe("DecisionsStore + FTS5 search", () => {
	test("indexes decisions, stems keywords, handles punctuation, and ranks by recency and project", () => {
		const store = new DecisionsStore(":memory:");
		try {
			store.record([
				sampleDecision({
					id: "old-mono",
					at: "2026-08-01T12:00:00.000Z",
					project: "/repos/mono",
					question: "How should approval buttons look on phone?",
					userAnswer: "Segmented dropdown button on the right",
					outcome: "overturned",
				}),
				sampleDecision({
					id: "new-mono",
					at: "2026-12-12T12:00:00.000Z",
					project: "/repos/mono",
					question: "How should approval buttons look on phone?",
					userAnswer: "Full-width rows with clear explanations",
					outcome: "overturned",
				}),
				sampleDecision({
					id: "other-project",
					at: "2026-12-12T12:00:00.000Z",
					project: "/repos/other-app",
					question: "How should approval buttons look on phone?",
					userAnswer: "Compact outline buttons",
					outcome: "overturned",
				}),
				sampleDecision({
					id: "stem-test",
					at: "2026-12-11T12:00:00.000Z",
					project: "/repos/mono",
					question: "Should conversations stay archived after merging?",
					userAnswer: "Yes, keep archiving automatic on uninterrupted runs",
					outcome: "kept",
				}),
			]);

			const nowMs = Date.parse("2026-12-14T12:00:00.000Z");

			const hits = store.search("approval button? (phone/mobile):", {
				project: "/repos/mono",
				nowMs,
			});
			expect(hits.map((hit) => hit.decision.id)).toEqual([
				"new-mono",
				"other-project",
				"old-mono",
			]);
			expect(hits[0]?.projectBoost).toBeGreaterThan(1);
			expect(hits[1]?.projectBoost).toBe(1);

			const allHits = store.search("approval button phone", {
				project: "/repos/mono",
				all: true,
				nowMs,
			});
			expect(allHits.every((hit) => hit.projectBoost === 1)).toBe(true);

			// Porter stemming lets "archive" find records phrased as "archived" / "archiving".
			const stemmed = store.search("archive merge", { nowMs });
			expect(stemmed[0]?.decision.id).toBe("stem-test");
		} finally {
			store.dispose();
		}
	});

	test("upserts idempotently without duplicating rows or breaking FTS5 triggers", () => {
		const store = new DecisionsStore(":memory:");
		try {
			store.record([
				sampleDecision({
					id: "same-id",
					question: "Which tint should the banner use?",
					userAnswer: "Amber tint",
				}),
			]);
			store.record([
				sampleDecision({
					id: "same-id",
					question: "Which tint should the banner use?",
					userAnswer: "Neutral background with green icon only",
				}),
			]);

			expect(store.count()).toBe(1);
			// External-content FTS5 requires the delete+insert update trigger to purge replaced tokens.
			expect(store.search("amber")).toHaveLength(0);
			const updated = store.search("green icon neutral");
			expect(updated).toHaveLength(1);
			expect(updated[0]?.decision.userAnswer).toContain("green icon only");
		} finally {
			store.dispose();
		}
	});

	test("falls back to OR matching when strict AND returns too few results and filters by kind", () => {
		const store = new DecisionsStore(":memory:");
		try {
			store.record([
				sampleDecision({
					id: "q1",
					kind: "question",
					question: "What does Soundslice do for glissando labels?",
					userAnswer: "Omit inner glissando labels",
				}),
				sampleDecision({
					id: "p1",
					kind: "plan",
					question: "Plan: omit glissando labels on notation staves",
					userAnswer: "Approve",
				}),
			]);

			// "zebra" never appears, so strict AND returns nothing and OR fallback recovers glissando hits.
			const hits = store.search("glissando zebra");
			expect(hits).toHaveLength(2);

			const plansOnly = store.search("glissando", { kind: "plan" });
			expect(plansOnly.map((hit) => hit.decision.id)).toEqual(["p1"]);
		} finally {
			store.dispose();
		}
	});
});

describe("decision extractors", () => {
	test("extracts kept, overturned, and amended question replies plus plan decisions and visual refs", () => {
		const agentText = [
			"## 📝 Plan: calm banner tint",
			"",
			"**Goal:** Keep waiting banners monochrome with only a colored status icon.",
			"",
			"![mock](/tmp/banner-mock.png)",
			"",
			"1. How much green should the banner get?",
			"   - (a) Green icon and faint green background (chosen)",
			"   - (b) Green icon only",
			"2. Should desktop keep the top hairline?",
			"   - (a) Yes, keep the top hairline (chosen)",
			"   - (b) No, drop the hairline",
		].join("\n");

		const userText = [
			"Approve & review: calm banner tint",
			"Plan from 2026-12-14T12:00:00.000Z",
			"",
			"> **How much green should the banner get?**",
			"",
			"- (b) Green icon only",
			"",
			"> **Should desktop keep the top hairline?**",
			"",
			"- (a) Yes, keep the top hairline",
			"",
			"Keep it subtle on dark mode too.",
			"",
			"> **Anything else?**",
			"",
			"No side stripe please.",
		].join("\n");

		const extracted = extractConversationReplyDecisions({
			conversationId: "conv-1",
			project: "/repos/mono",
			task: "calm-banner",
			at: "2026-12-14T12:01:00.000Z",
			agentText,
			userText,
			messageIndex: 4,
		});

		expect(extracted).toHaveLength(3);
		const [q1, q2, plan] = extracted;
		expect(q1?.outcome).toBe("overturned");
		expect(q1?.agentPick).toContain("faint green background");
		expect(q1?.userAnswer).toContain("Green icon only");
		expect(q1?.visualRefs).toEqual(["/tmp/banner-mock.png"]);

		expect(q2?.outcome).toBe("amended");
		expect(q2?.userAnswer).toContain("Keep it subtle on dark mode too.");

		expect(plan?.kind).toBe("plan");
		expect(plan?.outcome).toBe("review");
		expect(plan?.question).toBe("Plan: calm banner tint");
		expect(plan?.agentPick).toContain("Keep waiting banners monochrome");
		expect(plan?.userAnswer).toContain("No side stripe please.");
	});

	test("extracts finished task Decision bullets and parses trust-decisions.jsonl lines", () => {
		const finished = extractFinishedTaskDecisions({
			project: "/repos/mono",
			key: "3896-1795537438715",
			task: "review-buttons",
			endedAt: "2026-12-10T10:00:00.000Z",
			planText: [
				"# review-buttons",
				"",
				"## Timeline",
				"- Decision: **Three separate buttons.** Approve on the right under the thumb.",
				"- Decision: retry limit 3; 5 is the alternative",
			].join("\n"),
		});
		expect(finished).toHaveLength(2);
		expect(finished[0]?.kind).toBe("task-decision");
		expect(finished[0]?.question).toBe(
			"review-buttons: Three separate buttons",
		);
		expect(finished[1]?.userAnswer).toContain("retry limit 3");

		const trust = parseTrustDecisionLine(
			JSON.stringify({
				id: "conv:abc:1:0",
				at: "2026-11-26T02:06:52.665Z",
				project: "/Users/me/Projects/mono",
				kind: "defaults",
				source: "question",
				outcome: "overturned",
				subject: "Should the server enforce this?",
				picked: "No, skill text is enough",
				instead: "Yes, build it in this task",
				task: "plan-as-permission",
			}),
		);
		expect(trust?.id).toBe("trust:conv:abc:1:0");
		expect(trust?.outcome).toBe("overturned");
		expect(trust?.userAnswer).toBe("Yes, build it in this task");
		expect(trust?.agentPick).toBe("No, skill text is enough");
	});

	test("replays conversation JSONL logs and ignores server-told messages", () => {
		const lines = [
			JSON.stringify({ kind: "task", task: "lock-state" }),
			JSON.stringify({
				kind: "update",
				at: "2026-12-13T10:00:00.000Z",
				update: {
					sessionUpdate: "agent_message_chunk",
					content: {
						text: "1. Should approve unlock?\n   - (a) Yes (chosen)\n   - (b) No, only unlock does",
					},
				},
			}),
			JSON.stringify({
				kind: "prompt",
				at: "2026-12-13T10:01:00.000Z",
				text: "> **Should approve unlock?**\n\n- (b) No, only unlock does",
			}),
		];
		const extracted = extractConversationLogDecisions({
			project: "/repos/mono",
			conversationId: "c-42",
			lines,
		});
		expect(extracted).toHaveLength(1);
		expect(extracted[0]?.task).toBe("lock-state");
		expect(extracted[0]?.outcome).toBe("overturned");
	});
});

describe("backfillDecisions", () => {
	test("imports trust-decisions, finished tasks, and conversation logs without ever modifying trust-decisions.jsonl", async () => {
		const fs = new NodeFs();
		const home = join(
			tmpdir(),
			`splates-decisions-test-${new UuidProvider().next()}`,
		);
		await fs.mkdir(home, { recursive: true });
		try {
			const trustPath = `${home}/trust-decisions.jsonl`;
			const trustContent = `${JSON.stringify({
				id: "t-1",
				at: "2026-11-28T10:00:00.000Z",
				project: "/repos/mono",
				kind: "visual",
				source: "mockup",
				outcome: "overturned",
				subject: "Should selected icons stay monochrome?",
				picked: "Tinted blue",
				instead: "Keep selected icons monochrome",
				task: "calm-icons",
			})}\n`;
			await fs.write(trustPath, trustContent);

			const projId = "proj-1";
			await fs.write(
				`${home}/projects.json`,
				JSON.stringify({ ids: { "/repos/mono": projId } }),
			);
			const projDir = `${home}/projects/${projId}`;
			await fs.mkdir(projDir, { recursive: true });
			const stateDb = new Database(`${projDir}/state.db`, { create: true });
			stateDb.exec(`
				CREATE TABLE kv (key TEXT PRIMARY KEY, data BLOB NOT NULL, text INTEGER NOT NULL);
				CREATE TABLE entries (id INTEGER PRIMARY KEY AUTOINCREMENT, log TEXT NOT NULL, segment TEXT, line TEXT NOT NULL);
			`);
			stateDb
				.query("INSERT INTO kv (key, data, text) VALUES (?, ?, 1)")
				.run(
					"finished/100-1795537438715.md",
					"---\nslug: composer-chips\nendedAt: 2026-12-13T23:53:37.000Z\n---\n# composer-chips\n\n## Details\n- Decision: inline chips inside composer, no top forehead tray\n",
				);
			stateDb.query("INSERT INTO entries (log, line) VALUES (?, ?)").run(
				"conversations/conv-9.jsonl",
				JSON.stringify({
					kind: "update",
					at: "2026-12-14T08:00:00.000Z",
					update: {
						sessionUpdate: "agent_message_chunk",
						content: {
							text: "1. Should large files have a TTL?\n   - (a) No TTL (chosen)\n   - (b) Yes, 14-day TTL",
						},
					},
				}),
			);
			stateDb.query("INSERT INTO entries (log, line) VALUES (?, ?)").run(
				"conversations/conv-9.jsonl",
				JSON.stringify({
					kind: "prompt",
					at: "2026-12-14T08:01:00.000Z",
					text: "> **Should large files have a TTL?**\n\n- (b) Yes, 14-day TTL",
				}),
			);
			stateDb.close();

			const store = new DecisionsStore(`${home}/decisions.db`);
			try {
				const first = await backfillDecisions({ store, home, fs });
				expect(first.trustDecisions).toBe(1);
				expect(first.finishedTasks).toBe(1);
				expect(first.conversations).toBe(1);
				expect(first.totalIndexed).toBe(3);

				// Repeated backfills must upsert in place rather than duplicating rows.
				const second = await backfillDecisions({ store, home, fs });
				expect(second.totalIndexed).toBe(3);

				// Invariant: trust-decisions.jsonl is strictly read-only and never deleted.
				expect(await fs.exists(trustPath)).toBe(true);
				expect(await fs.read(trustPath)).toBe(trustContent);

				expect(store.search("monochrome icons")[0]?.decision.source).toBe(
					"trust-decisions",
				);
				expect(store.search("forehead tray")[0]?.decision.source).toBe(
					"finished",
				);
				expect(store.search("large files TTL")[0]?.decision.source).toBe(
					"conversation",
				);
			} finally {
				store.dispose();
			}
		} finally {
			await fs.rm(home, { recursive: true, force: true });
		}
	});
});

function sampleDecision(
	overrides: Partial<DecisionRecord> & { id: string },
): DecisionRecord {
	const at = overrides.at ?? "2026-12-10T12:00:00.000Z";
	return {
		at,
		atMs: overrides.atMs ?? Date.parse(at),
		project: "/repos/mono",
		task: "sample-task",
		kind: "question",
		source: "conversation",
		outcome: "kept",
		question: "Should archive-after-merge clear on attention?",
		agentPick: "(a) Yes, keep it armed",
		userAnswer: "(b) No, clear whenever attention is needed",
		visualRefs: [],
		...overrides,
	};
}
