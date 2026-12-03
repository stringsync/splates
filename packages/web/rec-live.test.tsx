import { afterEach, describe, expect, test } from "bun:test";
import { Live } from "./rec-live";
import { cleanup, fireEvent, render, waitFor, within } from "./testing-library";

const realFetch = globalThis.fetch;
const STATUS = { running: true, name: "brave-copper-otter" };

describe("Live", () => {
	afterEach(() => {
		cleanup();
		globalThis.fetch = realFetch;
	});

	test("Finalize session asks the server to close, then says it closed", async () => {
		const posted: string[] = [];
		globalThis.fetch = (async (url: string) => {
			posted.push(String(url));
			return new Response(null, { status: 204 });
		}) as unknown as typeof fetch;
		let closed = 0;
		const view = render(
			<Live status={STATUS} host="here" onClosed={() => closed++} />,
		);

		fireEvent.click(
			within(view.container).getByRole("button", { name: "Finalize session" }),
		);

		await waitFor(() => expect(closed).toBe(1));
		expect(posted).toEqual(["/api/rec/close"]);
	});

	test("shows the mic and timer but no laser chip", () => {
		const view = render(
			<Live
				status={{
					...STATUS,
					recording: true,
					startedAt: Date.now() - 5_000,
					mic: "on",
					laser: true,
				}}
				host="studio"
				onClosed={() => {}}
			/>,
		);
		const page = within(view.container);

		expect(page.getByText("Mic on")).toBeTruthy();
		expect(page.getByText(/^0:0\d$/)).toBeTruthy();
		expect(page.queryByText(/Laser/)).toBeNull();
	});

	test("swaps status text in place and holds the elapsed timer steady while finalizing", async () => {
		const pending = Promise.withResolvers<Response>();
		globalThis.fetch = (() => pending.promise) as unknown as typeof fetch;
		const startedAt = Date.now() - 84_000;
		const view = render(
			<Live
				status={{
					...STATUS,
					recording: true,
					startedAt,
					mic: "on",
					laser: false,
				}}
				host="studio"
				onClosed={() => {}}
			/>,
		);
		const page = within(view.container);
		const timerBefore = page.getByText(/^1:2\d$/).textContent ?? "";
		const statusBefore = page.getByRole("status");

		fireEvent.click(page.getByRole("button", { name: "Finalize session" }));

		expect(
			page.getByRole("button", { name: "Finalizing session…" }),
		).toBeTruthy();
		expect(page.getByRole("status")).toBe(statusBefore);
		expect(statusBefore.textContent).toContain(
			"Closing Chrome and finalizing session…",
		);

		view.rerender(
			<Live
				status={{
					...STATUS,
					recording: false,
					startedAt,
					mic: "on",
					laser: false,
					processing: ["brave-copper-otter"],
				}}
				host="studio"
				onClosed={() => {}}
			/>,
		);

		expect(page.getByText(timerBefore)).toBeTruthy();
		expect(page.getByRole("status")).toBe(statusBefore);
		expect(statusBefore.textContent).toContain(
			"Closing Chrome and finishing brave-copper-otter…",
		);
		pending.resolve(new Response(null, { status: 204 }));
	});

	test("a failed close shows why and leaves the button to try again", async () => {
		globalThis.fetch = (async () =>
			Response.json(
				{ reason: "no_rec", message: "no running rec was found to close" },
				{ status: 409 },
			)) as unknown as typeof fetch;
		let closed = 0;
		const view = render(
			<Live status={STATUS} host="here" onClosed={() => closed++} />,
		);

		fireEvent.click(
			within(view.container).getByRole("button", { name: "Finalize session" }),
		);

		await waitFor(() =>
			expect(within(view.container).getByRole("alert").textContent).toContain(
				"no running rec",
			),
		);
		expect(closed).toBe(0);
		expect(
			within(view.container).getByRole("button", { name: "Finalize session" }),
		).toBeTruthy();
	});

	test("shows auto-send checkbox and Cancel send row while a clip is processing", () => {
		const cancelled: string[] = [];
		const toggled: boolean[] = [];
		const view = render(
			<Live
				status={{
					...STATUS,
					recording: false,
					processing: ["brave-copper-otter"],
				}}
				host="studio"
				onClosed={() => {}}
				autoSend={{
					enabled: true,
					agent: null,
					cancelled: [],
					dispatched: [],
					onToggle: (next) => toggled.push(next),
					onPickAgent: () => {},
					onCancelClip: (name) => cancelled.push(name),
				}}
			/>,
		);
		const page = within(view.container);

		const checkbox = page.getByRole("checkbox", {
			name: "Send to an agent when saved",
		});
		expect(checkbox.getAttribute("aria-checked")).toBe("true");
		expect(page.getByText(/will send when saved/)).toBeTruthy();

		fireEvent.click(page.getByRole("button", { name: "Cancel send" }));
		expect(cancelled).toEqual(["brave-copper-otter"]);

		fireEvent.click(checkbox);
		expect(toggled).toEqual([false]);
	});
});
