import { afterEach, describe, expect, test } from "bun:test";
import { CredsPage } from "./creds";
import { PageReadings, PageReadingsContext } from "./page-readings";
import { cleanup, render, within } from "./testing-library";

const realFetch = globalThis.fetch;

describe("CredsPage", () => {
	afterEach(() => {
		cleanup();
		globalThis.fetch = realFetch;
	});

	test("opens a revisit on the creds last read, and a new project on the skeleton", async () => {
		globalThis.fetch = (async () =>
			Response.json({
				kept: [],
				cleared: [],
				providers: ["system"],
				labels: { system: { device: "This device", project: "This project" } },
			})) as unknown as typeof fetch;
		const shown = (readings: PageReadings) =>
			render(
				<PageReadingsContext value={readings}>
					<CredsPage requests={[]} project="shop" />
				</PageReadingsContext>,
			);
		const readings = new PageReadings();
		const first = shown(readings);
		await within(first.container).findByText(/Nothing kept yet/);
		first.unmount();

		globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
		const again = shown(readings);
		expect(within(again.container).getByText(/Nothing kept yet/)).toBeTruthy();
		again.unmount();

		const fresh = shown(new PageReadings());
		expect(
			within(fresh.container).getByLabelText("reading kept creds"),
		).toBeTruthy();
	});
});
