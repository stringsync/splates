import { describe, expect, it } from "bun:test";
import type { Classification } from "./classify";
import { planningHint } from "./hint";

function classified(
	overrides: Partial<
		Pick<Classification, "clarity" | "stakes" | "verification">
	> = {},
): Classification {
	return {
		kinds: { bugfix: 0.8, design: 0.2, open: 0.1, devops: 0.1 },
		depth: { shallow: 0.8, moderate: 0.2, deep: 0.1 },
		...overrides,
	};
}

describe("planningHint", () => {
	it("returns null when no classification ran", () => {
		expect(planningHint(null)).toBeNull();
		expect(planningHint(undefined)).toBeNull();
	});

	it("returns null on older records without context scores", () => {
		expect(planningHint(classified())).toBeNull();
	});

	it("returns null when scores are inconclusive or coin-tosses", () => {
		expect(
			planningHint(
				classified({
					clarity: { settled: 0.5, unresolved: 0.5 },
					stakes: { routine: 0.5, sensitive: 0.5 },
					verification: { automated: 0.5, visual: 0.5 },
				}),
			),
		).toBeNull();
		// High unresolved but small margin over settled is inconclusive.
		expect(
			planningHint(
				classified({
					clarity: { settled: 0.55, unresolved: 0.7 },
					stakes: { routine: 0.6, sensitive: 0.4 },
					verification: { automated: 0.6, visual: 0.4 },
				}),
			),
		).toBeNull();
	});

	it("nudges early alignment with a brief question card when unresolved clearly leads settled", () => {
		const hint = planningHint(
			classified({
				clarity: { settled: 0.2, unresolved: 0.8 },
				stakes: { routine: 0.8, sensitive: 0.1 },
				verification: { automated: 0.2, visual: 0.9 },
			}),
		);
		expect(hint).not.toBeNull();
		expect(hint).toContain("unresolved");
		expect(hint).toContain("question card");
		expect(hint).not.toContain("skip a Plan card");
	});

	it("reminds to prepare before/after mockups when visual is high and ask is not unresolved", () => {
		const hint = planningHint(
			classified({
				clarity: { settled: 0.85, unresolved: 0.15 },
				stakes: { routine: 0.9, sensitive: 0.1 },
				verification: { automated: 0.6, visual: 0.8 },
			}),
		);
		expect(hint).not.toBeNull();
		expect(hint).toContain("visual");
		expect(hint).toContain("before/after mockups");
	});

	it("gives permission to build directly when settled, routine, and automated are high and visual/sensitive are low", () => {
		const hint = planningHint(
			classified({
				clarity: { settled: 0.85, unresolved: 0.15 },
				stakes: { routine: 0.9, sensitive: 0.1 },
				verification: { automated: 0.9, visual: 0.1 },
			}),
		);
		expect(hint).not.toBeNull();
		expect(hint).toContain("settled, routine, and automatically checkable");
		expect(hint).toContain("skip a Plan card and build directly");
	});

	it("does not suggest skipping a Plan card when stakes are sensitive or visual is non-low", () => {
		expect(
			planningHint(
				classified({
					clarity: { settled: 0.9, unresolved: 0.1 },
					stakes: { routine: 0.8, sensitive: 0.5 },
					verification: { automated: 0.9, visual: 0.1 },
				}),
			),
		).toBeNull();
		expect(
			planningHint(
				classified({
					clarity: { settled: 0.9, unresolved: 0.1 },
					stakes: { routine: 0.9, sensitive: 0.1 },
					verification: { automated: 0.8, visual: 0.45 },
				}),
			),
		).toBeNull();
	});
});
