import { afterEach, describe, expect, it } from "bun:test";
import { QuestionSteps, type StepState } from "./question-steps";
import { cleanup, fireEvent, render, within } from "./testing-library";

describe("QuestionSteps", () => {
	afterEach(() => {
		cleanup();
	});

	it("renders color-coded micro-pills in a non-wrapping scrollable rail with Decide, Review, and Show all pinned outside", () => {
		const turned: number[] = [];
		let expanded = false;
		const states: StepState[] = [
			"seen",
			"picked",
			"unanswered",
			"unanswered",
			"unanswered",
			"unanswered",
			"unanswered",
			"unanswered",
		];

		const view = render(
			<QuestionSteps
				states={states}
				page={1}
				ruled
				deciding
				reviewing
				onTurn={(to) => turned.push(to)}
				onWhole={() => {
					expanded = true;
				}}
			/>,
		);

		const nav = view.getByRole("navigation", { name: "question steps" });
		expect(nav.className).not.toContain("flex-wrap");
		expect(nav.className).toContain("rule-t");

		const rail = nav.querySelector("[data-slot='step-rail']") as HTMLElement;
		expect(rail).toBeTruthy();
		expect(rail.className).toContain("overflow-x-auto");
		expect(rail.className).toContain("no-scrollbar");

		const pills = within(rail).getAllByRole("button");
		expect(pills.map((pill) => pill.textContent)).toEqual([
			"1",
			"2",
			"3",
			"4",
			"5",
			"6",
			"7",
			"8",
		]);
		expect(pills[0]?.dataset.state).toBe("seen");
		expect(pills[0]?.className).toContain("text-success");
		expect(pills[1]?.getAttribute("aria-current")).toBe("step");
		expect(pills[1]?.className).toContain("bg-primary");
		expect(pills[2]?.dataset.state).toBe("unanswered");
		expect(pills[2]?.className).toContain("border-dashed");

		const decide = within(nav).getByRole("button", { name: "plan decision" });
		const review = within(nav).getByRole("button", { name: "review and send" });
		const showAll = within(nav).getByRole("button", { name: "Show all" });
		expect(rail.contains(decide)).toBe(false);
		expect(rail.contains(review)).toBe(false);
		expect(rail.contains(showAll)).toBe(false);

		fireEvent.click(pills[5] as HTMLElement);
		fireEvent.click(decide);
		fireEvent.click(review);
		fireEvent.click(showAll);
		expect(turned).toEqual([5, 8, 9]);
		expect(expanded).toBe(true);
	});

	it("omits the question rail when a plan has no questions and keeps Decide, Review, and Show all accessible", () => {
		const view = render(
			<QuestionSteps
				states={[]}
				page={0}
				ruled={false}
				deciding
				reviewing
				onTurn={() => {}}
				onWhole={() => {}}
			/>,
		);

		const nav = view.getByRole("navigation", { name: "question steps" });
		expect(nav.querySelector("[data-slot='step-rail']")).toBeNull();
		expect(
			within(nav)
				.getByRole("button", { name: "plan decision" })
				.getAttribute("aria-current"),
		).toBe("step");
		expect(
			within(nav).getByRole("button", { name: "review and send" }),
		).toBeTruthy();
		expect(within(nav).getByRole("button", { name: "Show all" })).toBeTruthy();
	});

	it("highlights the Review pill on the final review step without rendering a redundant text label", () => {
		const view = render(
			<QuestionSteps
				states={["seen"]}
				page={2}
				ruled={false}
				deciding
				reviewing
				onTurn={() => {}}
			/>,
		);

		const nav = view.getByRole("navigation", { name: "question steps" });
		expect(
			within(nav)
				.getByRole("button", { name: "review and send" })
				.getAttribute("aria-current"),
		).toBe("step");
		expect(nav.textContent).not.toContain("Review & send");
		expect(nav.textContent).not.toContain("Question 1 of 1");
	});
});
