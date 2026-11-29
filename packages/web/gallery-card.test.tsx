import { afterEach, describe, expect, it } from "bun:test";
import { PlayIcon, RadioIcon } from "lucide-react";
import {
	GalleryCard,
	GalleryCardAction,
	GalleryGrid,
	IconBadge,
} from "./gallery-card";
import { cleanup, fireEvent, render } from "./testing-library";

afterEach(cleanup);

describe("GalleryCard primitives", () => {
	it("renders a 2-column responsive gallery grid with icon badge, clamped description, action, and desktop hover cues", () => {
		let starts = 0;
		const view = render(
			<GalleryGrid>
				<GalleryCard
					icon={<PlayIcon />}
					tone="blue"
					title="Playground"
					description="Vite serving the playground, with its perf page"
					hoverCue={<button type="button">Options</button>}
					trailing={
						<GalleryCardAction
							onClick={() => {
								starts += 1;
							}}
						>
							Start
						</GalleryCardAction>
					}
				/>
			</GalleryGrid>,
		);

		const grid = view.container.querySelector('[data-slot="gallery-grid"]');
		expect(grid?.className).toContain("grid-cols-1");
		expect(grid?.className).toContain("sm:grid-cols-2");

		const card = view.container.querySelector('[data-slot="gallery-card"]');
		expect(card?.className).toContain("interactive-surface");

		const badge = view.container.querySelector('[data-slot="icon-badge"]');
		expect(badge?.getAttribute("data-tone")).toBe("blue");

		const desc = view.container.querySelector(
			'[data-slot="gallery-card-description"]',
		);
		expect(desc?.className).toContain("truncate");

		const hoverCue = view.container.querySelector(
			'[data-slot="gallery-card-hover-cue"]',
		);
		expect(hoverCue?.className).toContain("hidden");
		expect(hoverCue?.className).toContain("sm:inline-flex");

		fireEvent.click(view.getByRole("button", { name: "Start" }));
		expect(starts).toBe(1);
	});

	it("renders link and clickable cards with desktop-only corner cues", () => {
		let opens = 0;
		const view = render(
			<>
				<GalleryCard
					href="#signals/vexml.perf-due"
					icon={<RadioIcon />}
					tone="green"
					title="vexml.perf-due"
					description="Fired by task.done · 9h ago"
					cornerCue="Inspect ↗"
				/>
				<GalleryCard
					onClick={() => {
						opens += 1;
					}}
					title="splates"
					description="12 tasks · 9 queued"
				/>
			</>,
		);

		const link = view.getByRole("link", { name: /vexml\.perf-due/ });
		expect(link.getAttribute("href")).toBe("#signals/vexml.perf-due");
		const cornerCue = link.querySelector(
			'[data-slot="gallery-card-corner-cue"]',
		);
		expect(cornerCue?.textContent).toBe("Inspect ↗");
		expect(cornerCue?.className).toContain("hidden");
		expect(cornerCue?.className).toContain("sm:inline-flex");

		fireEvent.click(view.getByRole("button", { name: /splates/ }));
		expect(opens).toBe(1);
	});

	it("renders IconBadge with neutral default tone", () => {
		const view = render(
			<IconBadge>
				<PlayIcon />
			</IconBadge>,
		);
		const badge = view.container.querySelector('[data-slot="icon-badge"]');
		expect(badge?.getAttribute("data-tone")).toBe("neutral");
	});
});
