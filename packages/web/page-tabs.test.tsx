import { afterEach, describe, expect, it } from "bun:test";
import { FilterPill, FilterPills, TopBarTab, TopBarTabs } from "./page-tabs";
import { cleanup, fireEvent, render } from "./testing-library";

afterEach(cleanup);

describe("TopBarTabs and FilterPills", () => {
	it("renders zero-animation top-bar underline tabs with active state and counts", () => {
		let clicks = 0;
		const view = render(
			<TopBarTabs label="Signals views">
				<TopBarTab href="#signals" active>
					All signals
				</TopBarTab>
				<TopBarTab href="#signals/subscriptions" active={false} count={4}>
					Subscriptions
				</TopBarTab>
				<TopBarTab
					active={false}
					onClick={() => {
						clicks += 1;
					}}
				>
					Custom
				</TopBarTab>
			</TopBarTabs>,
		);

		const allLink = view.getByRole("link", { name: "All signals" });
		expect(allLink.getAttribute("aria-current")).toBe("page");
		expect(allLink.className).toContain("transition-none");

		const subsLink = view.getByRole("link", { name: /Subscriptions/ });
		expect(subsLink.getAttribute("aria-current")).toBeNull();
		expect(subsLink.textContent).toContain("4");

		const customBtn = view.getByRole("button", { name: "Custom" });
		fireEvent.click(customBtn);
		expect(clicks).toBe(1);
	});

	it("renders zero-animation inline filter pills and triggers selection immediately", () => {
		const picked: string[] = [];
		const view = render(
			<FilterPills label="Projects">
				<FilterPill active onClick={() => picked.push("all")}>
					All
				</FilterPill>
				<FilterPill
					active={false}
					count={4}
					onClick={() => picked.push("vexml")}
				>
					vexml
				</FilterPill>
			</FilterPills>,
		);

		const allTab = view.getByRole("tab", { name: "All" });
		expect(allTab.getAttribute("aria-selected")).toBe("true");
		expect(allTab.className).toContain("transition-none");

		const vexmlTab = view.getByRole("tab", { name: /vexml/ });
		expect(vexmlTab.getAttribute("aria-selected")).toBe("false");
		fireEvent.click(vexmlTab);
		expect(picked).toEqual(["vexml"]);
	});
});
