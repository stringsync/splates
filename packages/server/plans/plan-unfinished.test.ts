import { describe, expect, it } from "bun:test";
import { ready, unfinished, whatIsLeft } from "./plans";

const GOOD = `# alpha

## Goal
Teach show to check the plan.

## Next
- [x] wrote the checker
- [ ] wire it up

## Notes
- lives in plan.ts
`;

describe("unfinished", () => {
	it("finds the unchecked questions a merge waits on and ignores ## Next", () => {
		const plan = `${GOOD}\n## Blocked\n- [x] 1. Keep it? → yes\n- [ ] 2. Rename it?\n- [ ] 3. Drop it? → yes\n`;
		const left = unfinished(plan);
		expect(left).toEqual({ questions: ["2", "3"] });
		expect(ready(left)).toBe(false);
		expect(whatIsLeft(left)).toBe(
			"questions 2, 3 unanswered in the conversation or task plan",
		);
	});

	it("ignores unchecked boxes under legacy ## Next", () => {
		const plan =
			"## Next\n- [ ] wire it up\n- [ ] Show the user before merging\n";
		expect(unfinished(plan)).toEqual({ questions: [] });
		expect(ready(unfinished(plan))).toBe(true);
		expect(whatIsLeft(unfinished(plan))).toBe("");
	});

	it("leaves nothing when no questions remain, or with no plan at all", () => {
		expect(ready(unfinished(GOOD))).toBe(true);
		expect(ready(unfinished(""))).toBe(true);
	});
});
