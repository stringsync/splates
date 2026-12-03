import { describe, expect, it } from "bun:test";
import {
	refuseStalePlanDecision,
	reviewHold,
	unapprovedPlan,
} from "./plan-decision";
import { type Message, SERVER_TOLD } from "./state";
import { planApproved, planDecision, reviewPending } from "./testing";

const PLAN = `## 📝 Plan: Limit upload size

**Goal:** Oversized uploads are accepted and can exhaust storage.
**After:** The upload handler rejects files larger than 100 bytes.
**Approach:** Check the byte count in the existing upload handler.`;

function said(
	role: Message["role"],
	text: string,
	more: Partial<Message> = {},
): Message {
	return {
		role,
		parts: [{ type: "text", text }],
		plan: null,
		at: null,
		until: null,
		...more,
	};
}

const approved = (...messages: Message[]) => planApproved({ messages });

describe("planApproved", () => {
	it("holds once the person approves the latest plan from its card", () => {
		expect(
			approved(
				said("agent", PLAN),
				said(
					"user",
					"Approve & start: Limit upload size\nPlan from 2026-11-26T12:00:00.000Z",
				),
			),
		).toBe(true);
		expect(
			approved(
				said("agent", PLAN),
				said("user", "Approve plan: Limit upload size"),
			),
		).toBe(true);
		expect(
			approved(said("agent", PLAN), said("user", "Approve: Limit upload size")),
		).toBe(true);
		expect(
			approved(
				said("agent", PLAN),
				said("user", "Approve & review: Limit upload size"),
			),
		).toBe(true);
	});

	it("does not read a message that only starts with the word Approve", () => {
		expect(
			approved(said("agent", PLAN), said("user", "Approve it once tests pass")),
		).toBe(false);
	});

	it("holds once the person approves a merge review after the plan", () => {
		expect(approved(said("agent", PLAN), said("user", "[SPLATES MERGE]"))).toBe(
			true,
		);
	});

	it("does not hold with no plan, an unanswered plan, or changes requested", () => {
		expect(approved(said("user", "Approve & start"))).toBe(false);
		expect(approved(said("agent", PLAN))).toBe(false);
		expect(
			approved(
				said("agent", PLAN),
				said("user", "Request changes: Limit upload size"),
			),
		).toBe(false);
	});

	it("does not count an approval another agent or the server said", () => {
		expect(
			approved(
				said("agent", PLAN),
				said("user", "Approve & start", { told: SERVER_TOLD }),
			),
		).toBe(false);
	});

	it("needs a fresh approval once a new plan follows the approved one", () => {
		expect(
			approved(
				said("agent", PLAN),
				said("user", "Approve & start"),
				said("agent", PLAN.replace("Limit upload size", "Limit upload count")),
			),
		).toBe(false);
	});
});

describe("unapprovedPlan", () => {
	const state = (...messages: Message[]) => unapprovedPlan({ messages });

	it("returns null without a plan or after approval, and distinguishes current from earlier turns", () => {
		expect(state(said("user", "fix typo"), said("agent", "Fixed."))).toBeNull();
		expect(state(said("agent", PLAN))).toBe("current");
		// Splates internal updates do not move the live plan card to an earlier turn.
		expect(
			state(
				said("agent", PLAN),
				said("user", "[SPLATES TASK DONE #12]", { told: SERVER_TOLD }),
			),
		).toBe("current");
		expect(
			state(said("agent", PLAN), said("user", "Not yet: Limit upload size")),
		).toBe("earlier");
		expect(
			state(
				said("agent", PLAN),
				said("user", "Not yet: Limit upload size\n\nWhat about 50MB?"),
				said("agent", "50MB is rejected too."),
			),
		).toBe("earlier");
		expect(
			state(
				said("agent", PLAN),
				said("user", "Approve: Limit upload size", { told: SERVER_TOLD }),
			),
		).toBe("earlier");
		expect(
			state(said("agent", PLAN), said("user", "Approve: Limit upload size")),
		).toBeNull();
		expect(
			state(
				said("agent", PLAN),
				said("user", "Approve: Limit upload size"),
				said("agent", PLAN.replace("Limit upload size", "Limit upload count")),
			),
		).toBe("current");
		// Re-posting a revised plan makes it current again.
		expect(
			state(
				said("agent", PLAN),
				said("user", "Not yet: Limit upload size\n\nMake it 200 bytes."),
				said(
					"agent",
					PLAN.replace("Limit upload size", "Limit upload to 200B"),
				),
			),
		).toBe("current");
	});
});

describe("refuseStalePlanDecision", () => {
	const check = (text: string, ...messages: Message[]) =>
		refuseStalePlanDecision(text, { messages } as Parameters<
			typeof refuseStalePlanDecision
		>[1]);

	it("accepts approving the plan in the previous turn", () => {
		expect(() =>
			check(
				"Approve: Limit upload size\nPlan from 2026-12-03T10:00:00Z",
				said("agent", PLAN, { at: "2026-12-03T10:00:00Z" }),
			),
		).not.toThrow();
	});

	it("refuses approving a plan once follow-up turns have happened, or once approved or superseded", () => {
		expect(() =>
			check(
				"Approve: Limit upload size\nPlan from 2026-12-03T10:00:00Z",
				said("agent", PLAN, { at: "2026-12-03T10:00:00Z" }),
				said("user", "Not yet: Limit upload size\n\nWhat about 50MB?"),
				said("agent", "50MB is rejected too."),
			),
		).toThrow("no longer pending");
		expect(() =>
			check(
				"Approve: Limit upload size\nPlan from 2026-12-03T10:00:00Z",
				said("agent", PLAN, { at: "2026-12-03T10:00:00Z" }),
				said(
					"user",
					"Approve: Limit upload size\nPlan from 2026-12-03T10:00:00Z",
				),
			),
		).toThrow("no longer pending");
		expect(() =>
			check(
				"Approve: Limit upload size\nPlan from 2026-12-03T10:00:00Z",
				said("agent", PLAN, { at: "2026-12-03T10:00:00Z" }),
				said("user", "Not yet: Limit upload size\n\nMake it 200 bytes."),
				said("agent", PLAN, { at: "2026-12-03T10:05:00Z" }),
			),
		).toThrow("no longer pending");
	});
});

describe("planDecision", () => {
	it("reads each decision line the card sends, old and new", () => {
		expect(planDecision("Approve: Limit upload size")?.action).toBe("approve");
		expect(planDecision("Approve & start: Limit")?.action).toBe("approve");
		expect(planDecision("Approve plan")?.action).toBe("approve");
		expect(
			planDecision(
				"Approve & review: Limit upload size\nPlan from 2026-11-26T12:00:00.000Z",
			),
		).toEqual({
			action: "review",
			title: "Limit upload size",
			stamp: "2026-11-26T12:00:00.000Z",
		});
		expect(planDecision("Request changes: Limit\n\nSmaller")?.action).toBe(
			"revise",
		);
		expect(planDecision("Not yet: Limit\n\nSmaller")?.action).toBe("revise");
		expect(planDecision("Looks good")).toBeNull();
	});
});

describe("reviewPending", () => {
	const pending = (...messages: Message[]) => reviewPending({ messages });

	it("holds after Approve & review until the person approves a merge review", () => {
		expect(
			pending(
				said("agent", PLAN),
				said("user", "Approve & review: Limit upload size"),
			),
		).toBe(true);
		expect(
			pending(
				said("agent", PLAN),
				said("user", "Approve & review: Limit upload size"),
				said("user", "[SPLATES MERGE]"),
			),
		).toBe(false);
	});

	it("does not hold after a plain approval, or a review only another agent asked for", () => {
		expect(
			pending(said("agent", PLAN), said("user", "Approve: Limit upload size")),
		).toBe(false);
		expect(
			pending(
				said("agent", PLAN),
				said("user", "Approve & review: Limit upload size", {
					told: SERVER_TOLD,
				}),
			),
		).toBe(false);
	});

	it("follows the latest approval: a new plan approved plainly drops the review", () => {
		expect(
			pending(
				said("agent", PLAN),
				said("user", "Approve & review: Limit upload size"),
				said("agent", PLAN.replace("Limit upload size", "Limit upload count")),
				said("user", "Approve: Limit upload count"),
			),
		).toBe(false);
	});

	it("holds a One-way plan for review even on plain Approve until [SPLATES MERGE]", () => {
		const oneWay = taggedPlan("One-way: deleted rows cannot be recovered");
		expect(
			reviewHold({
				messages: [
					said("agent", oneWay),
					said("user", "Approve: Drop legacy records"),
				],
			}),
		).toBe("one-way");
		expect(
			pending(
				said("agent", oneWay),
				said("user", "Approve: Drop legacy records"),
			),
		).toBe(true);
		expect(
			pending(
				said("agent", oneWay),
				said("user", "Approve: Drop legacy records"),
				said("user", "[SPLATES MERGE]"),
			),
		).toBe(false);
	});

	it("holds a One-way plan even without an Approve message, and handles 'One-way until'", () => {
		const oneWay = taggedPlan(
			"One-way until server ships: drops legacy column",
		);
		expect(pending(said("agent", oneWay))).toBe(true);
		expect(
			pending(said("agent", oneWay), said("user", "[SPLATES MERGE]")),
		).toBe(false);
	});

	it("does not hold Clean revert or Revert + cleanup plans on plain Approve", () => {
		expect(
			pending(
				said("agent", taggedPlan("Clean revert: reverting restores it")),
				said("user", "Approve: Drop legacy records"),
			),
		).toBe(false);
		expect(
			pending(
				said(
					"agent",
					taggedPlan("Revert + cleanup: drop the new table by hand"),
				),
				said("user", "Approve: Drop legacy records"),
			),
		).toBe(false);
	});

	it("drops the One-way hold when a newer plan is Clean revert", () => {
		expect(
			pending(
				said("agent", taggedPlan("One-way: deletes rows")),
				said("user", "Approve: Drop legacy records"),
				said(
					"agent",
					taggedPlan("Clean revert: hides rows instead", "Hide legacy records"),
				),
				said("user", "Approve: Hide legacy records"),
			),
		).toBe(false);
	});

	it("holds an Invasive plan for review even on plain Approve until [SPLATES MERGE]", () => {
		const invasive = taggedPlan(
			"Clean revert: reverting restores it",
			"Rework upload pipeline",
			"Invasive: replaces the core upload flow",
		);
		expect(
			reviewHold({
				messages: [
					said("agent", invasive),
					said("user", "Approve: Rework upload pipeline"),
				],
			}),
		).toBe("invasive");
		expect(
			pending(
				said("agent", invasive),
				said("user", "Approve: Rework upload pipeline"),
			),
		).toBe(true);
		expect(
			pending(
				said("agent", invasive),
				said("user", "Approve: Rework upload pipeline"),
				said("user", "[SPLATES MERGE]"),
			),
		).toBe(false);
	});

	it("does not hold Self-contained or Targeted plans on plain Approve, and drops the Invasive hold when replaced", () => {
		expect(
			pending(
				said(
					"agent",
					taggedPlan(
						"Clean revert: reverting restores it",
						"Add upload metric",
						"Self-contained: adds beside existing handlers",
					),
				),
				said("user", "Approve: Add upload metric"),
			),
		).toBe(false);
		expect(
			pending(
				said(
					"agent",
					taggedPlan(
						"Clean revert: reverting restores it",
						"Tune upload limit",
						"Targeted: updates one handler",
					),
				),
				said("user", "Approve: Tune upload limit"),
			),
		).toBe(false);
		expect(
			pending(
				said(
					"agent",
					taggedPlan(
						"Clean revert: reverting restores it",
						"Rework upload pipeline",
						"Invasive: replaces the core upload flow",
					),
				),
				said("user", "Approve: Rework upload pipeline"),
				said(
					"agent",
					taggedPlan(
						"Clean revert: reverting restores it",
						"Tune upload limit",
						"Targeted: updates one handler",
					),
				),
				said("user", "Approve: Tune upload limit"),
			),
		).toBe(false);
	});
});

function taggedPlan(
	undo: string,
	title = "Drop legacy records",
	invasiveness = "Targeted: updates one migration",
): string {
	return `## 📝 Plan: ${title}

**Goal:** Remove old upload rows.

**Details:**
- Delete rows older than 90 days.

**Tags:**
- ${undo}
- Small: one migration.
- ${invasiveness}
- Database: deletes stored rows.`;
}
