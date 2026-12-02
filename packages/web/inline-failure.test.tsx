import { afterEach, describe, expect, it } from "bun:test";
import { UnplugIcon } from "lucide-react";
import { Button } from "#web/components/ui/button.tsx";
import { InlineFailure } from "./inline-failure";
import { Spinner } from "./pending";
import { cleanup, fireEvent, render, within } from "./testing-library";

afterEach(cleanup);

describe("InlineFailure", () => {
	it("expands a recessed copyable monospace drawer on Details and collapses on Hide", () => {
		const view = render(
			<InlineFailure
				role="alert"
				slot="failed"
				tone="destructive"
				label="The agent stopped"
				actions={
					<Button type="button" size="xs" variant="secondary">
						Retry
					</Button>
				}
				details="ACP exited with code 137 (SIGKILL)"
			/>,
		);
		const row = view.getByRole("alert");
		expect(within(row).getByText("The agent stopped")).toBeTruthy();
		expect(within(row).getByRole("button", { name: "Retry" })).toBeTruthy();
		expect(
			within(row).queryByText("ACP exited with code 137 (SIGKILL)"),
		).toBeNull();

		const detailsToggle = within(row).getByRole("button", { name: "Details" });
		expect(detailsToggle.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(detailsToggle);

		const hideToggle = within(row).getByRole("button", { name: "Hide" });
		expect(hideToggle.getAttribute("aria-expanded")).toBe("true");
		expect(
			within(row).getByText("ACP exited with code 137 (SIGKILL)"),
		).toBeTruthy();
		expect(within(row).getByRole("button", { name: "Copy" })).toBeTruthy();

		fireEvent.click(hideToggle);
		expect(
			within(row).queryByText("ACP exited with code 137 (SIGKILL)"),
		).toBeNull();
	});

	it("renders historical muted failures without recovery buttons while keeping Details", () => {
		const view = render(
			<InlineFailure
				slot="failed"
				tone="muted"
				label="The last turn failed"
				details="rate limit exceeded"
			/>,
		);
		expect(view.getByText("The last turn failed")).toBeTruthy();
		expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
		fireEvent.click(view.getByRole("button", { name: "Details" }));
		expect(view.getByText("rate limit exceeded")).toBeTruthy();
	});

	it("supports auto-reconnecting and manual reconnect connection-lost states", () => {
		const reconnecting = render(
			<InlineFailure
				slot="interrupted"
				tone="warning"
				icon={<Spinner className="size-3.5 animate-spin" />}
				label="Connection lost"
				aside="reconnecting…"
			/>,
		);
		expect(reconnecting.getByText("Connection lost")).toBeTruthy();
		expect(reconnecting.getByText("reconnecting…")).toBeTruthy();
		expect(
			reconnecting.queryByRole("button", { name: "Reconnect" }),
		).toBeNull();
		expect(reconnecting.queryByRole("button", { name: "Details" })).toBeNull();
		cleanup();

		const manual = render(
			<InlineFailure
				slot="interrupted"
				tone="warning"
				icon={<UnplugIcon />}
				label="Connection lost"
				actions={
					<Button type="button" size="xs" variant="secondary">
						Reconnect
					</Button>
				}
			/>,
		);
		expect(manual.getByText("Connection lost")).toBeTruthy();
		expect(manual.getByRole("button", { name: "Reconnect" })).toBeTruthy();
	});
});
