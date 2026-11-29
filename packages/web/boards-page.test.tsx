import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import { BoardsPage } from "./boards-page";
import { cleanup, fireEvent, render, snapshot, todo } from "./testing";

describe("BoardsPage", () => {
	afterEach(cleanup);

	it("pins the Queue, with how many it holds, and opens it", () => {
		const opened: string[] = [];
		const view = render(
			<BoardsPage
				snapshot={snapshot({
					todos: [
						todo({ id: 1, subject: "first", stage: "queued" }),
						todo({ id: 2, subject: "second", stage: "available" }),
					],
				})}
				onPick={() => {}}
				onQueue={() => opened.push("queue")}
			/>,
		);

		const builtIn = view.getByRole("region", { name: "Built-in boards" });
		expect(builtIn.textContent).toContain("1 queued");
		fireEvent.click(view.getByRole("button", { name: "Open Queue" }));
		expect(opened).toEqual(["queue"]);
	});
});
