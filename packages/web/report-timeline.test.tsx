import { afterEach, describe, expect, it } from "bun:test";
import { GROUP, gallery, ITEM } from "./lightbox";
import { TerminalBody, terminalContent } from "./report-timeline";
import { cleanup, fireEvent, render, within } from "./testing-library";

afterEach(cleanup);

describe("TerminalBody", () => {
	it("groups Before and After media into one shared lightbox gallery", () => {
		const { container } = render(
			<TerminalBody
				content={terminalContent({
					reason: null,
					body: [
						"Headers stay on one row.",
						"",
						"**Timeline:**",
						"- Pivot: **Moved actions to a menu.** Fixed wrapping at 390px.",
					].join("\n"),
					record: {
						before:
							"Wrapped onto two rows.\n\n![Before capture](/abs/before.webm)",
						after: "Fits on one row.\n\n![After capture](/abs/after.webm)",
					},
				})}
			/>,
		);

		const groups = container.querySelectorAll(`[${GROUP}]`);
		expect(groups).toHaveLength(1);
		const items = container.querySelectorAll(`[${ITEM}]`);
		expect(items).toHaveLength(2);
		const first = items[0];
		expect(first).toBeDefined();
		expect(gallery(first as Element).map((each) => each.alt)).toEqual([
			"Before capture",
			"After capture",
		]);
		expect(
			container.querySelectorAll('button[aria-label^="Fullscreen "]'),
		).toHaveLength(2);
	});

	it("switches between Expected and Actual inside the After timeline node", () => {
		const view = render(
			<TerminalBody
				content={terminalContent({
					reason: null,
					body: "Done.",
					record: {
						before: "Old layout.",
						after: "*Expected:* Mocked layout.\n\n*Actual:* Shipped layout.",
					},
				})}
			/>,
		);

		const after = view.getByRole("listitem", { name: "after" });
		expect(within(after).getByText("Shipped layout.")).not.toBeNull();
		expect(within(after).queryByText("Mocked layout.")).toBeNull();

		fireEvent.click(within(after).getByRole("button", { name: "Expected" }));
		expect(within(after).getByText("Mocked layout.")).not.toBeNull();
		expect(within(after).queryByText("Shipped layout.")).toBeNull();
	});

	it("renders Removed and Done cards with Summary and Timeline without empty bookends", () => {
		const view = render(
			<TerminalBody
				content={terminalContent({
					reason: "superseded by a fix on main",
					body: [
						"No remaining diff to land.",
						"",
						"**Timeline:**",
						"- **Reproduced 413 retries.** Confirmed payloads retried forever.",
						"- Decision: **Dropped the branch.** Rebase pulled in the fix from main.",
						"- Caveat: **Old clients still retry.** Clears on next refresh.",
					].join("\n"),
					record: null,
				})}
			/>,
		);

		expect(view.getByText("superseded by a fix on main")).not.toBeNull();
		expect(view.getByText("No remaining diff to land.")).not.toBeNull();
		const list = view.getByRole("list", { name: "timeline" });
		const rows = within(list).getAllByRole("listitem");
		expect(rows).toHaveLength(3);
		expect(view.queryByRole("listitem", { name: "before" })).toBeNull();
		expect(view.queryByRole("listitem", { name: "after" })).toBeNull();
	});

	it("deduplicates Before and After images captured under different storage paths", () => {
		const content = terminalContent({
			reason: null,
			body: [
				"Time signatures render after cut time.",
				"",
				"#### Before",
				"",
				"![before: no C at m. 6](/home/.splates/conversations/c1/attached/time-fix/a1b2c3d4e5f60708-before.webm)",
				"",
				"#### After",
				"",
				"![after: C at m. 6](/home/.splates/conversations/c1/attached/time-fix/9988776655443322-after.webm)",
			].join("\n"),
			record: {
				before: [
					"A meter change drew no time signature.",
					"",
					"![before: no C at m. 6](/home/.splates/finished/time-fix/before.webm)",
				].join("\n"),
				after: [
					"Draws common time at m. 6.",
					"",
					"![after: C at m. 6](/home/.splates/finished/time-fix/9988776655443322-after.webm)",
				].join("\n"),
			},
		});

		const { container } = render(<TerminalBody content={content} />);
		const items = container.querySelectorAll(`[${ITEM}]`);
		expect(items).toHaveLength(2);
		expect(
			container.querySelectorAll('button[aria-label^="Fullscreen "]'),
		).toHaveLength(2);
	});

	it("keeps distinct Before images when both have different content hashes", () => {
		const content = terminalContent({
			reason: null,
			body: [
				"Fixed layout.",
				"",
				"#### Before",
				"",
				"![before mobile](/home/.splates/conversations/c1/attached/fix/2222222222222222-before.webm)",
			].join("\n"),
			record: {
				before: [
					"Wrapped on desktop and mobile.",
					"",
					"![before desktop](/home/.splates/finished/fix/1111111111111111-before.webm)",
				].join("\n"),
				after: "Fixed.",
			},
		});

		const { container } = render(<TerminalBody content={content} />);
		const items = container.querySelectorAll(`[${ITEM}]`);
		expect(items).toHaveLength(2);
	});
});
