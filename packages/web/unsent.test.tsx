import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, fireEvent, render } from "./testing";
import { SendingLine } from "./unsent";

afterEach(cleanup);

describe("SendingLine", () => {
	it("shows upload percentage, megabyte range, and Cancel button during chunked upload", () => {
		let cancelled = false;
		const view = render(
			<SendingLine
				since={Date.now()}
				upload={{
					uploaded: 120 * 1024 * 1024,
					total: 285 * 1024 * 1024,
				}}
				onCancel={() => {
					cancelled = true;
				}}
			/>,
		);
		expect(view.container.textContent).toContain(
			"Uploading 42% (120 / 285 MB)",
		);
		const cancel = view.getByRole("button", { name: "Cancel" });
		fireEvent.click(cancel);
		expect(cancelled).toBe(true);
	});

	it("formats multi-gigabyte uploads in GB", () => {
		const view = render(
			<SendingLine
				since={Date.now()}
				upload={{
					uploaded: Math.round(0.8 * 1024 * 1024 * 1024),
					total: Math.round(1.5 * 1024 * 1024 * 1024),
				}}
			/>,
		);
		expect(view.container.textContent).toContain(
			"Uploading 53% (0.8 / 1.5 GB)",
		);
	});
});
