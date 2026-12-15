import { describe, expect, test } from "bun:test";
import { stretches } from "./asked";
import {
	formatOverruleReply,
	overruleMatches,
	overruleOf,
} from "./decided-card";
import { shapeProblems } from "./shape";
import { openCards } from "./unanswered";

const DECIDED = `Followed prior precedent and kept building.

## 🧭 Decided: Start collapsed on mobile

**Precedent:** 2026-12-13 · \`plan-decision-card\`: Kept settled cards folded to one quiet row until opened.

1. Should decision-skip cards start collapsed or expanded on mobile?
   - (a) Start collapsed as a one-line bar, opening details on tap (chosen)
   - (b) Expand inline by default like a live question card

Continuing with the rest of the implementation.`;

describe("DecidedCard parsing", () => {
	test("stretches parses a Decided card and leaves surrounding prose intact", () => {
		const found = stretches(DECIDED);
		expect(found.map((each) => each.type)).toEqual(["text", "decided", "text"]);
		const card = found[1];
		expect(card?.type).toBe("decided");
		if (card?.type !== "decided") {
			return;
		}
		expect(card.decided.title).toBe("Start collapsed on mobile");
		expect(card.decided.precedent).toBe(
			"2026-12-13 · `plan-decision-card`: Kept settled cards folded to one quiet row until opened.",
		);
		expect(card.decided.questions).toHaveLength(1);
		expect(card.decided.questions[0]?.text).toBe(
			"Should decision-skip cards start collapsed or expanded on mobile?",
		);
		expect(card.decided.questions[0]?.choices).toHaveLength(2);
		expect(card.decided.questions[0]?.choices[0]?.chosen).toBe(true);
		expect(found[0]).toEqual({
			type: "text",
			text: "Followed prior precedent and kept building.",
		});
		expect(found[2]).toEqual({
			type: "text",
			text: "Continuing with the rest of the implementation.",
		});
	});

	test("Decided card is non-blocking for openCards", () => {
		const messages = [
			{
				role: "agent" as const,
				parts: [{ type: "text" as const, text: DECIDED }],
				plan: null,
				at: null,
				until: null,
			},
		];
		expect(openCards(messages)).toEqual([]);
	});

	test("shapeProblems accepts valid Decided cards and flags malformed ones", () => {
		expect(shapeProblems(DECIDED)).toEqual([]);
		const badTitle = shapeProblems(
			"## Decided: Start collapsed\n\n**Precedent:** 2026-12-13\n\n1. Collapsed?\n   - (a) Yes (chosen)\n   - (b) No",
		);
		expect(badTitle.some((line) => line.includes("## 🧭 Decided:"))).toBe(true);
		const noPrecedent = shapeProblems(
			"## 🧭 Decided: Start collapsed\n\n1. Collapsed?\n   - (a) Yes (chosen)\n   - (b) No",
		);
		expect(noPrecedent.some((line) => line.includes("**Precedent:**"))).toBe(
			true,
		);
	});

	test("formatOverruleReply, overruleOf, and overruleMatches round-trip cleanly", () => {
		const found = stretches(DECIDED);
		const stretch = found[1];
		expect(stretch?.type).toBe("decided");
		if (stretch?.type !== "decided") {
			return;
		}
		const reply = formatOverruleReply(
			stretch.decided,
			[{ picks: ["b"], words: "" }],
			"Prefer seeing the evidence immediately.",
		);
		const parsed = overruleOf(reply);
		expect(parsed).not.toBeNull();
		expect(parsed?.title).toBe("Start collapsed on mobile");
		expect(overruleMatches(stretch.decided, reply)).toBe(true);
		expect(
			overruleMatches(
				{ ...stretch.decided, title: "Different title", questions: [] },
				reply,
			),
		).toBe(false);
	});
});
