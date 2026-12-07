import { afterEach, describe, expect, it } from "bun:test";
import { NextOfferContext, NextWaitingBar } from "./next-offer";
import { cleanup, fireEvent, render } from "./testing";

describe("NextWaitingBar", () => {
	afterEach(cleanup);

	it("renders nothing when no next conversation is offered", () => {
		const view = render(
			<NextOfferContext value={null}>
				<NextWaitingBar />
			</NextOfferContext>,
		);
		expect(view.container.firstChild).toBeNull();
	});

	it("opens the next waiting conversation from a single navigation button", () => {
		const opened: string[] = [];
		const offer = {
			title: "Learn tab lessons",
			project: null,
			go: () => opened.push("learn"),
		};
		const view = render(
			<NextOfferContext value={offer}>
				<NextWaitingBar />
			</NextOfferContext>,
		);
		fireEvent.click(
			view.getByRole("button", { name: /Learn tab lessons.*Next/ }),
		);
		expect(opened).toEqual(["learn"]);
		expect(view.getAllByRole("button")).toHaveLength(1);
	});

	it("shows the other project name before the title when cross-project and opens the current offer", () => {
		const opened: string[] = [];
		const first = {
			title: "Learn tab lessons",
			project: "sound2score",
			go: () => opened.push("first"),
		};
		const second = {
			title: "Fix barline ties",
			project: "vexml",
			go: () => opened.push("second"),
		};
		const view = render(
			<NextOfferContext value={first}>
				<NextWaitingBar />
			</NextOfferContext>,
		);
		expect(
			view.getByLabelText("Next waiting conversation").textContent,
		).toContain("sound2score · Learn tab lessons");

		view.rerender(
			<NextOfferContext value={second}>
				<NextWaitingBar />
			</NextOfferContext>,
		);
		fireEvent.click(
			view.getByRole("button", { name: /vexml · Fix barline ties/ }),
		);
		expect(opened).toEqual(["second"]);
	});
});
