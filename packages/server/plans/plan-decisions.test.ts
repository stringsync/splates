import { describe, expect, it } from "bun:test";
import { decisions } from "./plans";
import { questions } from "./testing";

describe("decisions", () => {
	it("keeps each question's size apart from its line, and what became of its pick", () => {
		const plan = [
			"## Blocked",
			"",
			"- [x] 2. (large) Keep the endpoint? → b",
			"  - (a) Keep (chosen)",
			"  - (b) Drop",
			"- [x] 3. (medium) Name it? → a",
			"  - (a) Mixer (chosen)",
			"- [x] 4. (huge) Which store? → a, and shard it",
			"  - (a) Postgres (chosen)",
			"- [ ] 5. What looks wrong?",
		].join("\n");
		expect(questions(plan)[0]).toMatchObject({
			text: "Keep the endpoint?",
			size: "large",
		});
		expect(decisions(plan)).toEqual([
			{
				number: "2",
				text: "Keep the endpoint?",
				size: "large",
				ended: "overturned",
			},
			{ number: "3", text: "Name it?", size: "medium", ended: "kept" },
			// A word the scheme does not name still reads as the size it was written with.
			{ number: "4", text: "Which store?", size: "huge", ended: "amended" },
			{ number: "5", text: "What looks wrong?", size: null, ended: null },
		]);
	});
});
