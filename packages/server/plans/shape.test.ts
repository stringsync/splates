import { describe, expect, it } from "bun:test";
import { shapeBounce, shapeProblems } from "./shape";

const PLAN = `## 📝 Plan: Retry uploads

**Goal:** Uploads survive a flaky network.

**Details:**
- **Retry three times:** with backoff.

**Tags:**
- Reversible: a revert undoes it.
- Small: one function.`;

const QUESTION = `1. Should the old endpoint stay?
   The mobile app still calls it.
   - (a) Keep it for a release (chosen)
   - (b) Remove it now`;

describe("shapeProblems", () => {
	it("passes well-formed cards and plain prose", () => {
		expect(shapeProblems(PLAN)).toEqual([]);
		expect(shapeProblems(QUESTION)).toEqual([]);
		expect(
			shapeProblems("## 📋 Steps: Roll the secret\n\n1. Open Webhooks."),
		).toEqual([]);
		expect(shapeProblems("## Steps to reproduce\n\nThe build ran.")).toEqual(
			[],
		);
		expect(shapeProblems("```\n### Plan\nWhich one?\n```")).toEqual([]);
		expect(
			shapeProblems(
				"### 1. Does shipping run the full `sound2score` test suite?\n\nNo. Neither staging nor prod runs it.\n\n### 2. What changed?\n\n- Fixed the check\n- Kept merges fast",
			),
		).toEqual([]);
		expect(
			shapeProblems(
				"**Why does this happen?**\n\nBecause the regex matched headings ending in a question mark.",
			),
		).toEqual([]);
		expect(
			shapeProblems(
				"Details: the server restarts on SIGHUP.\n\n## Permission model\n\nTokens are scoped per project.",
			),
		).toEqual([]);
		expect(shapeProblems(`### Questions?\n\n${QUESTION}`)).toEqual([]);
	});

	it("names card titles that will not draw", () => {
		expect(shapeProblems("### Plan: Retry uploads")[0]).toContain(
			"`## 📝 Plan: <title>`",
		);
		expect(shapeProblems("## Merged retry-uploads")[0]).toContain(
			"`## ✅ Merged <task> onto <base>`",
		);
		expect(shapeProblems("**Steps:**")[0]).toContain("`## 📋 Steps:");
	});

	it("names plan fields, details bullets and tags that will not draw", () => {
		const bad = PLAN.replace("**Goal:**", "**Goal**:")
			.replace("- **Retry three times:** with backoff.", "- Retry three times.")
			.replace("- Reversible:", "- **Reversible**:")
			.replace("- Small:", "- Undo:");
		const problems = shapeProblems(bad).join("\n");
		expect(problems).toContain("`**Goal:**`, colon inside the bold");
		expect(problems).toContain("Details bullet");
		expect(problems).toContain("with no bold");
		expect(problems).toContain('Tag "Undo" is not a tag name');
		expect(
			shapeProblems("### Plan: Retry uploads\n\nGoal: survive flakes.").join(
				"\n",
			),
		).toContain("`**Goal:**`, colon inside the bold");
	});

	it("names questions asked outside a question card", () => {
		expect(shapeProblems("**Which layout should we use?**")[0]).toContain(
			"numbered item",
		);
		expect(
			shapeProblems(
				"### 1. Which layout should we use?\nThe bar is crowded.\n- (a) Single row\n- (b) Two rows",
			).join("\n"),
		).toContain("numbered item");
		expect(shapeProblems("- **B (recommended):** a two-row bar")[0]).toContain(
			"offers options in prose",
		);
		expect(shapeProblems("Renamed it. Anything else?")).toEqual([]);
		expect(shapeProblems("- (a) Top\n- (b) Middle")[0]).toContain(
			"choice outside a question card",
		);
		expect(shapeProblems(QUESTION.replace(" (chosen)", ""))[0]).toContain(
			"`(chosen)`",
		);
	});

	it("names a queue asked for in prose", () => {
		expect(
			shapeProblems("Run `splates queue add 1,2` to start them.")[0],
		).toContain("## 🔐 Permission: queue");
	});
});

describe("shapeBounce", () => {
	it("leads with the directive and lists each fix, or is null when all draws", () => {
		expect(shapeBounce(PLAN, "[X]")).toBeNull();
		const bounce = shapeBounce("### Plan: Retry", "[X]") ?? "";
		expect(bounce).toStartWith("[X]\n");
		expect(bounce).toContain('- "### Plan: Retry"');
	});
});
