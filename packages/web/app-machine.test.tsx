import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { MachineStatus } from "./api";
import { details } from "./fixtures";
import { act, cleanup, fireEvent, Testing, waitFor, within } from "./testing";

describe("App's system status", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	it("shows the Mac's CPU and memory inside the System dialog and not in the page menu", async () => {
		testing.machine = reading();
		const view = await testing.open();

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "More" })),
		);
		await waitFor(() => view.getByRole("menuitem", { name: "Settings" }));
		expect(view.queryByRole("region", { name: "This Mac" })).toBeNull();

		const trigger = await waitFor(() =>
			view.getByRole("button", { name: /System status/ }),
		);
		await act(async () => fireEvent.click(trigger));

		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "System" }),
		);
		const stats = within(dialog).getByRole("region", { name: "This Mac" });
		expect(within(stats).getByLabelText("CPU").textContent).toContain("23%");
		expect(within(stats).getByLabelText("Memory").textContent).toContain("61%");
		// No sensor to read on a Mac.
		expect(within(stats).queryByLabelText("Temp")).toBeNull();
	});

	it("shows how much of the CPU and memory splates' own processes take", async () => {
		testing.machine = reading({
			splates: { cpu: 0.12, memory: 0.075, bytes: 4.8 * 2 ** 30 },
		});
		const view = await testing.open();
		const trigger = await waitFor(() =>
			view.getByRole("button", { name: /System status/ }),
		);
		await act(async () => fireEvent.click(trigger));

		const stats = await waitFor(() =>
			view.getByRole("region", { name: "This Mac" }),
		);
		expect(within(stats).getByLabelText("splates").textContent).toBe(
			"splates 12% CPU, 4.8 GB",
		);
	});

	it("shows the temperature where a sensor reads one", async () => {
		testing.machine = reading({ kind: "machine", temperature: 52.4 });
		const view = await testing.open();
		const trigger = await waitFor(() =>
			view.getByRole("button", { name: /System status/ }),
		);
		await act(async () => fireEvent.click(trigger));

		const stats = await waitFor(() =>
			view.getByRole("region", { name: "This machine" }),
		);
		expect(within(stats).getByLabelText("Temp").textContent).toContain("52°");
	});

	it("marks the System dialog busy with load details while the Mac is strained", async () => {
		testing.machine = reading({ cpu: 0.94, load: 15.1 });
		const view = await testing.open();

		const trigger = await waitFor(() =>
			view.getByRole("button", { name: /machine busy/ }),
		);
		await act(async () => fireEvent.click(trigger));

		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "System" }),
		);
		expect(within(dialog).getByText(/Busy · load 15\.1 \/ 16/)).toBeTruthy();
		expect(within(dialog).getByLabelText("CPU").textContent).toContain("94%");
	});

	it("does not show a start-queue header badge or section even while agents wait", async () => {
		const since = new Date(Date.now() - 4 * 60_000).toISOString();
		testing.machine = reading({
			queue: [
				{
					id: "c1",
					project: "/code/app",
					task: "login",
					position: 1,
					since,
					reason: "paused",
				},
			],
		});
		const view = await testing.open();

		const trigger = await waitFor(() =>
			view.getByRole("button", { name: /System status/ }),
		);
		expect(view.queryByText(/queued$/)).toBeNull();
		await act(async () => fireEvent.click(trigger));

		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "System" }),
		);
		expect(within(dialog).queryByText("Waiting to start")).toBeNull();
	});

	it("shows nothing of the machine while the server does not say", async () => {
		const view = await testing.open();
		await waitFor(() => view.getByRole("button", { name: "More" }));
		expect(
			view.container.querySelector('[data-slot="system-status-pill"]'),
		).toBeNull();
	});

	it("surfaces critical server alerts in one unified top-bar indicator without a sidebar footer pill", async () => {
		testing.machine = reading({ cpu: 0.94, load: 12.4 });
		const view = await testing.open({
			unbuilt: true,
			tasks: [
				details({
					task: "alpha",
					status: "merging",
					gate: "running",
					mergeSince: new Date(Date.now() - 2 * 60_000).toISOString(),
					takenBy: "c-alpha",
				}),
			],
		});

		const trigger = await waitFor(() => view.getByText("Build failed"));
		const header = view.container.querySelector("header[data-page-area]");
		expect(header?.textContent).toContain("Build failed");
		expect(header?.textContent).not.toContain("Busy");
		expect(
			view.container.querySelector('[data-slot="sidebar-status-pill"]'),
		).toBeNull();

		await act(async () => fireEvent.click(trigger));
		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "System" }),
		);
		expect(within(dialog).getByRole("alert").textContent).toContain(
			"Web build failed",
		);
		expect(within(dialog).getByText(/Busy · load 12\.4 \/ 16/)).toBeTruthy();
		expect(within(dialog).getByLabelText("CPU").textContent).toContain("94%");
	});
});

/** A Mac of 16 cores, coping. */
function reading(over: Partial<MachineStatus> = {}): MachineStatus {
	return {
		kind: "Mac",
		cpu: 0.23,
		memory: 0.61,
		load: 3.2,
		cores: 16,
		temperature: null,
		splates: null,
		queue: [],
		...over,
	};
}
