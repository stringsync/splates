import { afterEach, describe, expect, it } from "bun:test";
import { PlusIcon, RefreshCwIcon } from "lucide-react";
import { PageHeader, PageHeaderCta, PageHeaderIconButton } from "./page-header";
import { cleanup, fireEvent, render } from "./testing-library";

afterEach(cleanup);

describe("PageHeader", () => {
	it("renders a 22px semibold h1 title, 1-line muted subtitle, utility icon, and pill CTA", () => {
		let refreshes = 0;
		let creates = 0;

		const view = render(
			<PageHeader
				title="Signals"
				description="Named events and poll scripts that wake waiting agents."
				utility={
					<PageHeaderIconButton
						label="Refresh"
						onClick={() => {
							refreshes += 1;
						}}
					>
						<RefreshCwIcon />
					</PageHeaderIconButton>
				}
				primaryAction={
					<PageHeaderCta
						onClick={() => {
							creates += 1;
						}}
					>
						<PlusIcon />
						Poll script
					</PageHeaderCta>
				}
			>
				<div data-testid="filters">Filters</div>
			</PageHeader>,
		);

		const heading = view.getByRole("heading", { level: 1, name: "Signals" });
		expect(heading.className).toContain("text-[22px]");
		expect(heading.className).toContain("font-semibold");

		const desc = view.container.querySelector(
			'[data-slot="page-header-description"]',
		);
		expect(desc?.textContent).toBe(
			"Named events and poll scripts that wake waiting agents.",
		);
		expect(desc?.className).toContain("truncate");

		const refresh = view.getByRole("button", { name: "Refresh" });
		fireEvent.click(refresh);
		expect(refreshes).toBe(1);

		const cta = view.getByRole("button", { name: "Poll script" });
		expect(cta.className).toContain("rounded-full");
		fireEvent.click(cta);
		expect(creates).toBe(1);

		expect(view.getByTestId("filters")).toBeDefined();
	});

	it("omits description and actions containers when not provided", () => {
		const view = render(<PageHeader title="Boards" />);
		expect(
			view.container.querySelector('[data-slot="page-header-description"]'),
		).toBeNull();
		expect(
			view.container.querySelector('[data-slot="page-header-actions"]'),
		).toBeNull();
	});
});
