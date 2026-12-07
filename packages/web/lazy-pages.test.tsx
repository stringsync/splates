import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Duration } from "core/time";
import { onDemand } from "./lazy-pages";
import { CardGridSkeleton } from "./loading-skeleton";
import { act, cleanup, fireEvent, render, Testing, waitFor } from "./testing";

describe("onDemand's page chunk", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
		testing.loadWithin(Duration.ms(300));
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	it("says a chunk that never came gave up, and loads again on Try again", async () => {
		const loads = [
			() => new Promise<never>(() => {}),
			async () => ({ default: () => <p>the page</p> }),
		];
		const Page = onDemand(() => (loads.shift() as () => Promise<never>)());
		const view = render(<Page />);

		await waitFor(() =>
			expect(view.getByRole("alert").textContent).toContain(
				"Couldn't load this part of the page: no answer in 0.3s",
			),
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Try again" })),
		);

		await waitFor(() => expect(view.getByText("the page")).toBeTruthy());
		expect(view.queryByRole("alert")).toBeNull();
	});

	it("renders a loaded page at once when mounted again", async () => {
		const Page = onDemand(async () => ({ default: () => <p>the page</p> }));
		const first = render(<Page />);
		await waitFor(() => expect(first.getByText("the page")).toBeTruthy());
		first.unmount();

		const second = render(<Page />);

		expect(second.getByText("the page")).toBeTruthy();
		expect(second.queryByRole("status")).toBeNull();
	});

	it("shows the matching skeleton fallback immediately while the chunk loads", () => {
		const Page = onDemand(
			() => new Promise<never>(() => {}),
			<CardGridSkeleton label="Loading ships" waiting={false} />,
		);
		const view = render(<Page />);

		expect(view.getByRole("region", { name: "Loading ships" })).toBeTruthy();
		expect(
			view.container.querySelector('[data-slot="loading-skeleton"]'),
		).toBeTruthy();
	});

	it("says why a chunk that failed did", async () => {
		const Page = onDemand(async () => {
			throw new Error("Failed to fetch dynamically imported module");
		});
		const view = render(<Page />);

		await waitFor(() =>
			expect(view.getByRole("alert").textContent).toContain(
				"Failed to fetch dynamically imported module",
			),
		);
		expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
	});
});
