import { afterEach, describe, expect, it } from "bun:test";
import { Duration } from "core/time";
import { Opening } from "./add-project";
import { InboxLoading } from "./freshness";
import {
	CardGridSkeleton,
	DetailFeedSkeleton,
	ListRowsSkeleton,
	StackedBlocksSkeleton,
} from "./loading-skeleton";
import { ShipPickLoading } from "./ship-pick-list";
import { SignalIndexLoading } from "./signal-list";
import { cleanup, render, waitFor } from "./testing-library";

describe("shared calm loading skeletons", () => {
	afterEach(cleanup);

	it("renders all four static shapes without pulse or spinner classes", () => {
		const view = render(
			<div>
				<CardGridSkeleton label="Cards" checkbox waiting={false} />
				<StackedBlocksSkeleton label="Metrics" waiting={false} />
				<DetailFeedSkeleton label="Feed" waiting={false} />
				<ListRowsSkeleton label="Rows" waiting={false} />
			</div>,
		);

		expect(view.getByRole("region", { name: "Cards" })).toBeTruthy();
		expect(view.getByRole("region", { name: "Metrics" })).toBeTruthy();
		expect(view.getByRole("region", { name: "Feed" })).toBeTruthy();
		expect(view.getByRole("status", { name: "Rows" })).toBeTruthy();
		expect(
			view.container.querySelectorAll('[data-slot="skeleton"]').length,
		).toBeGreaterThan(0);
		expect(view.container.querySelector(".animate-pulse")).toBeNull();
		expect(view.container.querySelector(".animate-spin")).toBeNull();
	});

	it("shows the slow-load countdown once the quiet share passes", async () => {
		const view = render(
			<CardGridSkeleton
				label="Slow cards"
				waiting={{ within: Duration.ms(300) }}
			/>,
		);

		expect(view.queryByRole("status")).toBeNull();
		await waitFor(() =>
			expect(view.getByRole("status").textContent).toContain("Still loading"),
		);
	});

	it("backs Ships, Signals, Opening, and Inbox with the shared shapes", () => {
		const view = render(
			<div>
				<ShipPickLoading />
				<SignalIndexLoading />
				<Opening missing={null} waiting={true} name="mono" />
				<InboxLoading />
			</div>,
		);

		expect(
			view.getByRole("region", { name: "reading the targets" }),
		).toBeTruthy();
		expect(view.getByRole("region", { name: "reading signals" })).toBeTruthy();
		expect(view.getByText("Opening mono").getAttribute("role")).toBe("status");
		expect(view.getByRole("status", { name: "Loading inbox" })).toBeTruthy();
		expect(
			view.container.querySelectorAll('[data-slot="loading-skeleton"]').length,
		).toBe(4);
		expect(view.container.querySelector(".animate-spin")).toBeNull();
	});

	it("keeps Opening's missing-project and offline states intact", () => {
		const missing = render(
			<Opening missing="no project yet" waiting={true} name="mono" />,
		);
		expect(missing.getByText("No project yet")).toBeTruthy();
		expect(
			missing.container.querySelector('[data-slot="loading-skeleton"]'),
		).toBeNull();
		missing.unmount();

		const offline = render(
			<Opening missing={null} waiting={false} name="mono" />,
		);
		expect(offline.container.innerHTML).toBe("");
	});
});
