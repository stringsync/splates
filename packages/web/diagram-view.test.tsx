import { afterEach, describe, expect, it } from "bun:test";
import { ApiError } from "./api";
import { D2Draw, type D2Transport } from "./d2-draw";
import { DiagramView } from "./diagram-view";
import { cleanup, render, waitFor } from "./testing-library";

afterEach(cleanup);

describe("DiagramView", () => {
	it("shows raw source while loading and renders the SVG once compiled", async () => {
		const pending = Promise.withResolvers<string>();
		const transport: D2Transport = {
			render: () => pending.promise,
		};
		const drawer = new D2Draw(transport);
		const view = render(<DiagramView source="a -> b" drawer={drawer} />);

		expect(view.queryByRole("alert")).toBeNull();
		expect(view.container.querySelector("pre.border")?.textContent).toBe(
			"a -> b",
		);

		pending.resolve("<svg><text>ok</text></svg>");
		await waitFor(() => {
			expect(view.getByRole("button", { name: "diagram" })).toBeTruthy();
		});
		expect(view.queryByRole("alert")).toBeNull();
	});

	it("shows the compile error above raw source when D2 rejects a diagram, and clears it when fixed", async () => {
		const transport: D2Transport = {
			async render(source) {
				if (source.includes("-> Near")) {
					throw new ApiError(
						"invalid_d2",
						'line 2:1: reserved field "Near" must have a value',
					);
				}
				return "<svg><text>fixed</text></svg>";
			},
		};
		const drawer = new D2Draw(transport);
		const badSource = 'direction: right\nGreen -> Near: ">= 75%"';
		const view = render(<DiagramView source={badSource} drawer={drawer} />);

		const alert = await waitFor(() => view.getByRole("alert"));
		expect(alert.textContent).toContain("D2 diagram failed to render:");
		expect(alert.textContent).toContain(
			'line 2:1: reserved field "Near" must have a value',
		);
		expect(view.container.querySelector("pre code")?.textContent).toBe(
			badSource,
		);

		view.rerender(
			<DiagramView
				source='direction: right\nGreen -> "Near": ">= 75%"'
				drawer={drawer}
			/>,
		);
		await waitFor(() => {
			expect(view.getByRole("button", { name: "diagram" })).toBeTruthy();
		});
		expect(view.queryByRole("alert")).toBeNull();
	});
});
