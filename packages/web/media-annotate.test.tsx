import { afterEach, describe, expect, test } from "bun:test";
import { Position } from "core/geometry";
import { MediaAnnotate } from "./media-annotate-dialog";
import {
	MediaAnnotation,
	type PendingMediaNote,
	PendingMediaNotes,
} from "./media-annotation";
import { MediaNoteChips, MediaNotesContext } from "./media-note-chips";
import { cleanup, fireEvent, render, waitFor } from "./testing-library";

const ORIGINAL_MATCH_MEDIA = window.matchMedia;

function setNarrow(narrow: boolean): void {
	window.matchMedia = ((query: string) => ({
		matches: narrow && query.includes("max-width"),
		media: query,
		onchange: null,
		addEventListener: () => {},
		removeEventListener: () => {},
		addListener: () => {},
		removeListener: () => {},
		dispatchEvent: () => false,
	})) as typeof window.matchMedia;
}

afterEach(() => {
	cleanup();
	window.matchMedia = ORIGINAL_MATCH_MEDIA;
});

describe("MediaAnnotate UI", () => {
	test("renders video annotator on desktop with Arrow/Box/Range tools and commits notes", async () => {
		setNarrow(false);
		const ann = new MediaAnnotation({
			kind: "video",
			title: "Final 9:16 edit",
			version: "v3",
			url: "/edit-v3.mp4",
			duration: 34,
		});
		ann.seek(12);
		ann.use("box");
		ann.pressFrame(new Position(0.2, 0.55));
		ann.moveFrame(new Position(0.8, 0.72));
		ann.releaseFrame();
		ann.write(0, "Caption still covers the chin");

		ann.use("range");
		ann.pressTimeline(18);
		ann.moveTimeline(23);
		ann.releaseTimeline();
		ann.write(1, "Hold the drop one beat longer");
		ann.select(0);

		let committed: PendingMediaNote[] = [];
		const page = render(
			<MediaAnnotate
				annotation={ann}
				onCommit={(notes) => {
					committed = notes;
				}}
				onCancel={() => {}}
			/>,
		);

		expect(page.getByText("Final 9:16 edit · v3")).toBeTruthy();
		expect(page.getByRole("button", { name: "Arrow" })).toBeTruthy();
		expect(page.getByRole("button", { name: "Box" })).toBeTruthy();
		expect(page.getByRole("button", { name: "Range" })).toBeTruthy();
		expect(page.getByText("0:12 · Caption still covers the chin")).toBeTruthy();
		expect(
			page.getByText("0:18–0:23 · Hold the drop one beat longer"),
		).toBeTruthy();

		fireEvent.click(page.getByRole("button", { name: "Add 2 notes" }));
		await waitFor(() => expect(committed).toHaveLength(2));
		expect(committed[0]?.note).toBe("Caption still covers the chin");
		expect(committed[1]?.end).toBe(23);
	});

	test("uses compact phone Add button and hides desktop title on narrow screens", () => {
		setNarrow(true);
		const ann = new MediaAnnotation({
			kind: "video",
			title: "Final 9:16 edit",
			version: "v3",
			url: "/edit-v3.mp4",
			duration: 34,
		});
		ann.seek(12);
		ann.use("box");
		ann.pressFrame(new Position(0.2, 0.5));
		ann.moveFrame(new Position(0.8, 0.65));
		ann.releaseFrame();
		ann.write(0, "Caption still covers the chin");

		const page = render(
			<MediaAnnotate
				annotation={ann}
				onCommit={() => {}}
				onCancel={() => {}}
			/>,
		);

		expect(page.queryByText("Final 9:16 edit · v3")).toBeNull();
		expect(page.getByRole("button", { name: "Add 1" })).toBeTruthy();
	});

	test("renders audio annotator with Point/Range tools and one row per stem", () => {
		setNarrow(false);
		const stems = [
			{ id: "vocals", label: "Vocals", url: "/vocals.wav" },
			{ id: "drums", label: "Drums", url: "/drums.wav" },
			{ id: "bass", label: "Bass", url: "/bass.wav" },
			{ id: "other", label: "Other", url: "/other.wav" },
		];
		const ann = new MediaAnnotation({
			kind: "audio",
			title: "Suno backing track",
			version: "v2",
			url: "/mix.wav",
			stems,
			duration: 34,
		});
		ann.use("range");
		ann.pressTimeline(14, stems[1]);
		ann.moveTimeline(20);
		ann.releaseTimeline();
		ann.write(0, "Too busy under the hook");

		ann.use("point");
		ann.pressTimeline(24, stems[3]);
		ann.write(1, "Pad comes in late");

		const page = render(
			<MediaAnnotate
				annotation={ann}
				onCommit={() => {}}
				onCancel={() => {}}
			/>,
		);

		expect(page.getByText("Suno backing track · v2")).toBeTruthy();
		expect(page.getByRole("button", { name: "Point" })).toBeTruthy();
		expect(page.getByRole("button", { name: "Range" })).toBeTruthy();
		expect(page.getByText("Vocals")).toBeTruthy();
		expect(page.getByText("Drums")).toBeTruthy();
		expect(page.getByText("Bass")).toBeTruthy();
		expect(page.getByText("Other")).toBeTruthy();
		expect(
			page.getByText("Drums 0:14–0:20 · Too busy under the hook"),
		).toBeTruthy();
		expect(page.getByText("Other 0:24 · Pad comes in late")).toBeTruthy();
	});
});

describe("MediaNoteChips in composer", () => {
	test("renders pending note chips with version, time, and note text and removes on click", () => {
		const store = new PendingMediaNotes();
		store.add("conv-1", [
			{
				id: "n1",
				mediaKind: "video",
				title: "Final 9:16 edit",
				version: "v3",
				time: 12,
				note: "Caption still covers the chin",
				thumbnailUrl: "data:image/png;base64,iVBORw0KGgo=",
			},
			{
				id: "n2",
				mediaKind: "video",
				title: "Final 9:16 edit",
				version: "v3",
				time: 18,
				end: 23,
				note: "Hold the drop",
			},
		]);

		const page = render(
			<MediaNotesContext value={{ key: "conv-1", store }}>
				<MediaNoteChips />
			</MediaNotesContext>,
		);

		expect(page.getByText("v3 · 0:12")).toBeTruthy();
		expect(page.getByText("Caption still covers the chin")).toBeTruthy();
		expect(page.getByText("v3 · 0:18–0:23")).toBeTruthy();
		expect(page.getByText("Hold the drop")).toBeTruthy();

		fireEvent.click(
			page.getByRole("button", { name: "Remove note v3 · 0:12" }),
		);
		expect(store.read("conv-1")).toHaveLength(1);
		expect(page.queryByText("v3 · 0:12")).toBeNull();
	});
});
