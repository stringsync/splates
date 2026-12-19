import "./testing-dom";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Steps } from "@splates/server/plans/browser";
import type { JSX } from "react";
import { ReplyContext } from "./card-reply";
import { typeIn } from "./drivers-testing";
import { StepsCard } from "./steps-card";
import { act, cleanup, fireEvent, render, within } from "./testing-library";

const STEPS: Steps = {
	title: "Rotate the secret",
	intro: "Only you can reach it.",
	steps: ["Open the dashboard.", "Copy the secret.", "Store it."],
	outro: "",
};

function current(container: HTMLElement): string | null {
	return container.querySelector('[aria-current="step"]')?.textContent ?? null;
}

describe("StepsCard", () => {
	beforeEach(() => localStorage.clear());
	afterEach(cleanup);

	it("starts on the first step and moves its place on with the step's circle", async () => {
		const view = render(<StepsCard steps={STEPS} />);
		const card = within(view.container);
		expect(current(view.container)).toContain("Open the dashboard.");
		expect(view.container.textContent).toContain("0 of 3");

		await act(async () =>
			fireEvent.click(card.getByRole("button", { name: "Mark step 1 done" })),
		);

		expect(current(view.container)).toContain("Copy the secret.");
		expect(view.container.textContent).toContain("1 of 3");
	});

	it("copies a step's shell command from its code block", async () => {
		const written: string[] = [];
		Object.defineProperty(window.navigator, "clipboard", {
			configurable: true,
			value: { writeText: async (text: string) => void written.push(text) },
		});
		const steps: Steps = {
			...STEPS,
			steps: ["Store it:\n```\nsplates creds set SECRET\n```"],
		};
		const view = render(<StepsCard steps={steps} />);
		await act(async () =>
			fireEvent.click(
				within(view.container).getByRole("button", { name: "Copy command" }),
			),
		);
		expect(written).toEqual(["splates creds set SECRET"]);
	});

	it("previews a future step, and a completed one from its title, without moving progress", async () => {
		const view = render(<StepsCard steps={STEPS} />);
		const card = within(view.container);
		await act(async () =>
			fireEvent.click(card.getByRole("button", { name: "Mark step 1 done" })),
		);
		const future = card.getByRole("button", { name: "Preview step 3" });
		const past = card.getByRole("button", { name: "Undo step 1, done" });

		await act(async () => fireEvent.click(future));
		expect(future.getAttribute("aria-expanded")).toBe("true");
		expect(future.closest("li")?.textContent).toContain("Preview");

		await act(async () =>
			fireEvent.click(card.getByText("Open the dashboard.")),
		);
		expect(future.getAttribute("aria-expanded")).toBe("false");
		expect(past.closest("li")?.textContent).toContain("Preview");
		expect(current(view.container)).toContain("Copy the secret.");
		expect(view.container.textContent).toContain("1 of 3");
	});

	it("undoes a completed step from its check", async () => {
		const view = render(<StepsCard steps={STEPS} />);
		const card = within(view.container);
		await act(async () =>
			fireEvent.click(card.getByRole("button", { name: "Mark step 1 done" })),
		);
		expect(view.container.textContent).toContain("1 of 3");

		await act(async () =>
			fireEvent.click(card.getByRole("button", { name: "Undo step 1, done" })),
		);
		expect(view.container.textContent).toContain("0 of 3");
		expect(card.getByRole("button", { name: "Mark step 1 done" })).toBeTruthy();
	});

	it("expands a step from its title and closes the preview when progress moves", async () => {
		const view = render(<StepsCard steps={STEPS} />);
		const card = within(view.container);
		const future = card.getByRole("button", { name: "Preview step 3" });
		await act(async () => fireEvent.click(card.getByText("Store it.")));
		expect(future.getAttribute("aria-expanded")).toBe("true");
		expect(view.container.textContent).toContain("0 of 3");

		await act(async () =>
			fireEvent.click(card.getByRole("button", { name: "Mark step 1 done" })),
		);
		expect(future.getAttribute("aria-expanded")).toBe("false");
		expect(view.container.textContent).toContain("1 of 3");
	});

	it("keeps its place in this browser, for the card drawn again", async () => {
		const first = render(<StepsCard steps={STEPS} />);
		await act(async () =>
			fireEvent.click(
				within(first.container).getByRole("button", {
					name: "Mark step 1 done",
				}),
			),
		);
		cleanup();

		const again = render(<StepsCard steps={STEPS} />);

		expect(current(again.container)).toContain("Copy the secret.");
	});

	it("moves its place with Space and Backspace", async () => {
		const view = render(<StepsCard steps={STEPS} />);
		const list = view.container.querySelector("[tabindex]") as HTMLElement;
		await act(async () => fireEvent.keyDown(list, { key: " " }));
		expect(current(view.container)).toContain("Copy the secret.");
		await act(async () => fireEvent.keyDown(list, { key: "Backspace" }));
		expect(current(view.container)).toContain("Open the dashboard.");
	});

	it("ends on All done with Start over, and nothing to send", async () => {
		const view = render(<StepsCard steps={STEPS} />);
		const card = within(view.container);
		const mark = (step: number) =>
			act(async () =>
				fireEvent.click(
					card.getByRole("button", { name: `Mark step ${step} done` }),
				),
			);
		await mark(1);
		await mark(2);
		await mark(3);

		expect(view.container.textContent).toContain("All done");
		expect(card.queryByRole("button", { name: "Tell the agent" })).toBeNull();
		await act(async () =>
			fireEvent.click(card.getByRole("button", { name: "Start over" })),
		);
		expect(current(view.container)).toContain("Open the dashboard.");
	});

	it("shows only a newer version's words for a changed step, keeping the place", async () => {
		localStorage.clear();
		const first = render(<StepsCard steps={STEPS} />);
		await act(async () =>
			fireEvent.click(
				within(first.container).getByRole("button", {
					name: "Mark step 1 done",
				}),
			),
		);
		cleanup();
		const fixed = {
			...STEPS,
			steps: ["Open the dashboard.", "Copy it from the ⋯ menu.", "Store it."],
		};

		const view = render(<StepsCard steps={fixed} versions={[STEPS, fixed]} />);

		const here = view.container.querySelector('[aria-current="step"]');
		expect(here?.textContent).toContain("Copy it from the ⋯ menu.");
		expect(here?.textContent).not.toContain("Copy the secret.");
		expect(here?.textContent).not.toContain("Updated");
	});

	it("folds a version a newer one replaced", () => {
		const view = render(<StepsCard steps={STEPS} replaced />);

		expect(view.container.textContent).toContain("Replaced by a newer version");
		expect(view.container.querySelector('[aria-current="step"]')).toBeNull();
	});

	it("offers no pop-out where the browser has no picture-in-picture", () => {
		const view = render(<StepsCard steps={STEPS} />);

		expect(
			within(view.container).queryByRole("button", { name: "Pop out" }),
		).toBeNull();
	});
	it("opens step links without changing progress, including code-formatted URLs", async () => {
		const view = render(
			<StepsCard
				steps={{
					...STEPS,
					steps: [
						"Start here.",
						"Open `https://example.com/setup` or [docs](https://example.com/docs).",
					],
				}}
			/>,
		);
		const links = within(view.container).getAllByRole("link");
		const address = within(view.container).getByRole("link", {
			name: "https://example.com/setup",
		});
		expect(links.map((link) => link.getAttribute("href"))).toEqual([
			"https://example.com/setup",
			"https://example.com/docs",
		]);
		address.addEventListener("click", (event) => event.preventDefault(), {
			once: true,
		});
		await act(async () => {
			fireEvent.click(address);
			fireEvent.keyDown(
				within(view.container).getByRole("link", { name: "docs" }),
				{ key: "Enter" },
			);
		});
		expect(current(view.container)).toContain("Start here.");
		expect(
			within(view.container)
				.getByRole("button", { name: "Preview step 2" })
				.getAttribute("aria-expanded"),
		).toBe("false");
		expect(links.map((link) => link.getAttribute("target"))).toEqual([
			"_blank",
			"_blank",
		]);
	});

	function sending(card: JSX.Element): {
		sent: string[];
		files: (readonly File[])[];
		card: JSX.Element;
	} {
		const sent: string[] = [];
		const files: (readonly File[])[] = [];
		return {
			sent,
			files,
			card: (
				<ReplyContext
					value={{
						send: async (text, attached = []) => {
							sent.push(text);
							if (attached.length > 0) {
								files.push(attached);
							}
						},
						drafts: { read: () => "", write: () => {} },
					}}
				>
					{card}
				</ReplyContext>
			),
		};
	}

	it("tells the agent at once with steps unchecked, then stays finished", async () => {
		const { sent, card } = sending(<StepsCard steps={STEPS} />);
		const view = within(render(card).container);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Mark step 1 done" })),
		);

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Done" })),
		);

		expect(sent).toEqual([
			'(Done with the steps "Rotate the secret": 1 of 3 checked off)',
		]);
		expect(view.queryByRole("button", { name: "Done" })).toBeNull();
		expect(view.getByRole("status").textContent).toBe("Done");
	});

	it("sends the note written beside Done, and shows it once finished", async () => {
		const { sent, card } = sending(<StepsCard steps={STEPS} />);
		const view = within(render(card).container);

		await typeIn(
			view.getByRole("textbox", { name: "Note for the agent" }),
			"Skipped step 3, no access.",
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Done" })),
		);

		expect(sent).toEqual([
			'(Done with the steps "Rotate the secret": 0 of 3 checked off)\n\nSkipped step 3, no access.',
		]);
		expect(view.getByText("Skipped step 3, no access.")).toBeDefined();
	});

	it("sends the files attached to the note with Done", async () => {
		const { sent, files, card } = sending(<StepsCard steps={STEPS} />);
		const view = within(render(card).container);
		const shot = new File(["png bytes"], "shot.png", { type: "image/png" });
		const note = view.getByRole("textbox", { name: "Note for the agent" });
		await typeIn(note, "Here it is");

		await act(async () =>
			fireEvent.paste(note, { clipboardData: { files: [shot] } }),
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Done" })),
		);

		expect(sent).toEqual([
			'(Done with the steps "Rotate the secret": 0 of 3 checked off)\n\nHere it is [Image 1]',
		]);
		expect(files).toEqual([[shot]]);
	});

	it("sends at once with every step checked off", async () => {
		const { sent, card } = sending(<StepsCard steps={STEPS} />);
		const view = within(render(card).container);
		const mark = (step: number) =>
			act(async () =>
				fireEvent.click(
					view.getByRole("button", { name: `Mark step ${step} done` }),
				),
			);
		await mark(1);
		await mark(2);
		await mark(3);

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Done" })),
		);

		expect(sent).toEqual([
			'(Done with the steps "Rotate the secret": 3 of 3 checked off)',
		]);
	});

	it("shows a Done the thread already holds as finished, with no button", () => {
		const { card } = sending(
			<StepsCard
				steps={STEPS}
				finished={{
					title: STEPS.title,
					checked: 2,
					count: 3,
					note: "Left one for later",
				}}
			/>,
		);
		const view = within(render(card).container);

		expect(view.queryByRole("button", { name: "Done" })).toBeNull();
		expect(view.getByRole("status").textContent).toContain("Done");
		expect(view.getByText("2 of 3 checked")).toBeDefined();
		expect(view.getByText("Left one for later")).toBeDefined();
	});
});
