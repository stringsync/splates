import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import { BoardTile, coverOf, toneOf } from "./board-tile";
import { cleanup, fireEvent, render, todo } from "./testing";

describe("BoardTile", () => {
	afterEach(cleanup);

	it("names the board, counts its tasks and opens it", () => {
		const opened: string[] = [];
		const view = render(
			<BoardTile
				id={2}
				name="prod"
				tasks={[
					todo({ id: 1, stage: "running" }),
					todo({ id: 2, stage: "queued" }),
					todo({ id: 3 }),
				]}
				onOpen={() => opened.push("prod")}
			/>,
		);
		expect(view.container.textContent).toContain("prod");
		expect(view.container.textContent).toContain("3 tasks · 1 queued");
		fireEvent.click(view.getByRole("button", { name: "Open prod" }));
		expect(opened).toEqual(["prod"]);
	});

	it("keeps a board's color by its id, and the Queue neutral", () => {
		expect(toneOf(2)).toBe(toneOf(9));
		expect(toneOf(2)).not.toBe(toneOf(3));
		expect(toneOf(0)).toBe("neutral");
		expect(coverOf(0).className).toContain("slate");
	});

	it("puts the summary after the counts", () => {
		const view = render(
			<BoardTile
				id={2}
				name="prod"
				tasks={[]}
				summary="web, api"
				onOpen={() => {}}
			/>,
		);
		expect(view.container.textContent).toContain(
			"0 tasks · 0 queued · web, api",
		);
	});
});
