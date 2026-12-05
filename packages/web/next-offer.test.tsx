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

	it("opens the next waiting conversation on click and dismisses on X", () => {
		const opened: string[] = [];
		const offer = {
			key: "learn",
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

		fireEvent.click(
			view.getByRole("button", { name: "Dismiss next waiting conversation" }),
		);
		expect(view.queryByLabelText("Next waiting conversation")).toBeNull();
	});

	it("shows the other project name before the title when cross-project and reappears when the offer changes", () => {
		const opened: string[] = [];
		const first = {
			key: "/?project=sound2score#c/learn",
			title: "Learn tab lessons",
			project: "sound2score",
			go: () => opened.push("first"),
		};
		const second = {
			key: "/?project=vexml#c/ties",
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
		fireEvent.click(
			view.getByRole("button", { name: "Dismiss next waiting conversation" }),
		);
		expect(view.queryByLabelText("Next waiting conversation")).toBeNull();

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

	it("reappears after clearing when a new ask completes", () => {
		const offer = {
			key: "learn",
			title: "Learn tab lessons",
			project: null,
			go: () => {},
		};
		const view = render(
			<NextOfferContext value={offer}>
				<NextWaitingBar />
			</NextOfferContext>,
		);
		fireEvent.click(
			view.getByRole("button", { name: "Dismiss next waiting conversation" }),
		);
		expect(view.queryByLabelText("Next waiting conversation")).toBeNull();

		view.rerender(
			<NextOfferContext value={null}>
				<NextWaitingBar />
			</NextOfferContext>,
		);
		view.rerender(
			<NextOfferContext value={offer}>
				<NextWaitingBar />
			</NextOfferContext>,
		);
		expect(view.getByLabelText("Next waiting conversation")).not.toBeNull();
	});
});
