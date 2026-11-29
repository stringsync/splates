import "./register-dom";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { BoardRecord } from "@splates/server/board/browser";
import { type BoardActions, BoardSwitcher } from "./board-switcher";
import { cleanup, fireEvent, render, waitFor, within } from "./testing-library";

describe("Board index and board header", () => {
	afterEach(cleanup);
	const boards: BoardRecord[] = [
		{ id: 1, name: "Default", position: 1 },
		{ id: 2, name: "Website", position: 2 },
	];
	const renamed: string[] = [];
	const actions: BoardActions = {
		addBoard: async () => {},
		renameBoard: async (id, name) => {
			renamed.push(`${id}: ${name}`);
		},
		dropBoard: async () => {},
		moveBoard: async () => {},
		moveLaneToBoard: async () => {},
	};
	beforeEach(() => {
		renamed.length = 0;
	});

	it("opens management directly from the current board's ellipsis and saves a rename", async () => {
		const view = render(
			<BoardSwitcher
				mode="current"
				boards={boards}
				current={2}
				tasks={[]}
				onPick={() => {}}
				actions={actions}
			/>,
		);
		fireEvent.click(view.getByRole("button", { name: "Website actions" }));
		fireEvent.click(await view.findByRole("menuitem", { name: "Rename" }));
		const field = await view.findByRole("textbox", { name: "Board name" });
		fireEvent.change(field, { target: { value: "Storefront" } });
		fireEvent.click(view.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(renamed).toEqual(["2: Storefront"]));
	});
	it("lists boards and their ellipsis controls without a search field", () => {
		const view = render(
			<BoardSwitcher
				mode="index"
				boards={boards}
				current={1}
				tasks={[]}
				onPick={() => {}}
			/>,
		);
		expect(view.queryByRole("textbox", { name: "Find a board" })).toBeNull();
		expect(view.queryByRole("img", { name: "Permanent board" })).toBeNull();
		const builtIn = view.getByRole("region", { name: "Built-in boards" });
		expect(builtIn.textContent).toContain("Default");
		expect(builtIn.textContent).not.toContain("Website");
		expect(view.queryByRole("button", { name: "Drag Default" })).toBeNull();
		expect(view.queryByRole("button", { name: "Add board" })).toBeNull();
		expect(
			view.getByRole("region", { name: "Your boards" }).textContent,
		).toContain("1");
		expect(view.getByRole("button", { name: "Website actions" })).toBeTruthy();
		expect(view.getByRole("button", { name: "Default actions" })).toBeTruthy();
	});
	it("names a new board in a card at the end of Your boards, started from the header", async () => {
		const added: string[] = [];
		const view = render(
			<BoardSwitcher
				mode="index"
				boards={boards}
				current={1}
				tasks={[]}
				onPick={() => {}}
				header={(newBoard) => (
					<button type="button" onClick={newBoard}>
						New board
					</button>
				)}
				actions={{
					...actions,
					addBoard: async (name) => {
						added.push(name);
					},
				}}
			/>,
		);
		fireEvent.click(view.getByRole("button", { name: "New board" }));
		const field = view.getByRole("textbox", { name: "Board name" });
		expect(
			within(view.getByRole("region", { name: "Your boards" })).getByRole(
				"textbox",
				{ name: "Board name" },
			),
		).toBe(field);
		fireEvent.change(field, { target: { value: "Roadmap" } });
		fireEvent.click(view.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(added).toEqual(["Roadmap"]));
	});
});
