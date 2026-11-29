import { describe, expect, it } from "bun:test";
import {
	ATTRIBUTIONS,
	attribute,
	CATEGORIES,
	CATEGORY_LABELS,
	nothingObserved,
	type Observed,
} from "./index";

/** Each rule's fact, in the order the design tries them. */
const FACTS: [keyof Observed, (typeof CATEGORIES)[number]][] = [
	["awaitingPerson", "human"],
	["blocked", "dependency"],
	["rateLimited", "rate-limit"],
	["memoryHeld", "memory"],
	["cpuHeld", "cpu"],
	["mergeQueued", "merge"],
	["checking", "validation"],
	["turnRunning", "inference"],
];

describe("attribute", () => {
	it("covers all eight categories, one rule each, in the design's order", () => {
		expect(FACTS.map(([, category]) => category)).toEqual([...CATEGORIES]);
		expect(
			FACTS.map(([fact]) => attribute({ ...nothingObserved(), [fact]: true })),
		).toEqual([...CATEGORIES]);
	});

	it("gives a second matching no rule to unattributed", () => {
		expect(attribute(nothingObserved())).toBe("unattributed");
	});

	it("lets the first matching rule win over every later one", () => {
		// Each rule and every one after it match: the first still wins.
		const won = FACTS.map((_, at) =>
			attribute({
				...nothingObserved(),
				...Object.fromEntries(FACTS.slice(at).map(([fact]) => [fact, true])),
			}),
		);
		expect(won).toEqual([...CATEGORIES]);
	});

	it("labels every category the page shows", () => {
		expect(ATTRIBUTIONS.map((each) => CATEGORY_LABELS[each])).toEqual([
			"Waiting on you",
			"Blocked by tasks",
			"Rate limits",
			"Memory pressure",
			"CPU contention",
			"Merge queue",
			"Tests and checks",
			"AI thinking",
			"Unattributed",
		]);
	});

	it("keeps higher-priority waits ahead of lower ones for mixed states", () => {
		expect(
			attribute({
				...nothingObserved(),
				blocked: true,
				turnRunning: true,
			}),
		).toBe("dependency");
		expect(
			attribute({
				...nothingObserved(),
				rateLimited: true,
				checking: true,
			}),
		).toBe("rate-limit");
		expect(
			attribute({
				...nothingObserved(),
				checking: true,
				turnRunning: true,
			}),
		).toBe("validation");
	});
});
