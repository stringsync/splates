import { afterEach, describe, expect, test } from "bun:test";
import type { RunState } from "@splates/server/ship";
import { ShipPastRuns, ShipRunList } from "./ship-past-runs";
import { act, cleanup, fireEvent, render } from "./testing-library";

describe("ShipRunList", () => {
	afterEach(cleanup);

	test("a run waiting on the user says which step", async () => {
		const waiting: RunState = {
			id: "r1",
			started: 1_000,
			status: "running",
			notes: [],
			targets: [
				{
					name: "@stringsync/mdom",
					command: "bin/mdom ship",
					dependencies: [],
					steps: [
						{
							id: "publish",
							does: "Publish to npm",
							dependencies: [],
							status: "waiting",
							output: [],
							prompts: [
								{
									id: "p1",
									at: 2_000,
									prompt: { kind: "confirm", question: "Go?" },
								},
							],
						},
					],
				},
			],
		};
		const view = render(<ShipRunList runs={[waiting]} />);
		expect(
			await view.findByText(/Waiting on you: Publish to npm/),
		).toBeTruthy();
	});
});

describe("ShipPastRuns", () => {
	afterEach(cleanup);

	test("holds a skeleton while reading and reads again on Try again", async () => {
		let reads = 0;
		const read = () => {
			reads += 1;
			return reads === 1
				? Promise.reject(new Error("down"))
				: Promise.resolve<RunState[]>([]);
		};
		const view = render(<ShipPastRuns read={read} />);
		expect(view.getByRole("status", { name: "reading runs" })).toBeTruthy();
		await view.findByText("Could not read the runs.");
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Try again" })),
		);
		expect(await view.findByText("No runs yet.")).toBeTruthy();
		expect(reads).toBe(2);
	});
});
