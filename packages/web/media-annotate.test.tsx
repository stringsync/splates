import { afterEach, describe, expect, test } from "bun:test";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { Position } from "core/geometry";
import { MediaAnnotate } from "./media-annotate-dialog";
import {
	MediaAnnotation,
	type PendingMediaNote,
	PendingMediaNotes,
} from "./media-annotation";
import { MediaMarkupChip, MediaNotesContext } from "./media-note-chips";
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

	test("shows title, Undo, and top-right Close on phone with compact Add button", () => {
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

		expect(page.getByText("Final 9:16 edit · v3")).toBeTruthy();
		expect(page.getByRole("button", { name: "Undo" })).toBeTruthy();
		expect(page.getByRole("button", { name: "close" })).toBeTruthy();
		expect(page.getByRole("button", { name: "Add 1" })).toBeTruthy();
	});

	test("supports video transport (-1f/+1f/Loop), playhead scrub cap in Range mode, range edge resize, right-edge callout flip, and Enter vs Cmd+Enter", async () => {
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
		// Near right edge so desktop callout flips left.
		ann.pressFrame(new Position(0.65, 0.4));
		ann.moveFrame(new Position(0.95, 0.6));
		ann.releaseFrame();
		ann.write(0, "Right-edge caption");

		ann.use("range");
		ann.pressTimeline(18);
		ann.moveTimeline(23);
		ann.releaseTimeline();
		ann.write(1, "Hold drop");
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

		const callout = page.baseElement.querySelector<HTMLElement>(
			'[data-slot="frame-callout"]',
		);
		expect(callout?.dataset.side).toBe("left");

		const beforeStep = ann.currentTime;
		fireEvent.click(page.getByRole("button", { name: "Step forward 1 frame" }));
		expect(ann.currentTime).toBeCloseTo(beforeStep + 1 / 30, 3);
		fireEvent.click(page.getByRole("button", { name: "Step back 1 frame" }));
		expect(ann.currentTime).toBeCloseTo(beforeStep, 3);

		expect(page.queryByRole("button", { name: /Loop/ })).toBeNull();
		fireEvent.click(page.getByRole("button", { name: "Select note 2" }));
		const loopBtn = page.getByRole("button", { name: "Loop 0:18–0:23" });
		expect(loopBtn.getAttribute("aria-pressed")).toBe("false");
		fireEvent.click(loopBtn);
		expect(loopBtn.getAttribute("aria-pressed")).toBe("true");

		const timeline = page.getByRole("slider", { name: "Video timeline" });
		timeline.getBoundingClientRect = () =>
			({
				left: 0,
				top: 0,
				width: 340,
				height: 40,
				right: 340,
				bottom: 40,
				x: 0,
				y: 0,
				toJSON: () => {},
			}) as DOMRect;
		const scrubCap = page.getByRole("slider", { name: "Scrub playhead" });
		fireEvent.pointerDown(scrubCap, { clientX: 100, button: 0, pointerId: 1 });
		fireEvent.pointerMove(scrubCap, { clientX: 100, buttons: 1, pointerId: 1 });
		fireEvent.pointerUp(scrubCap, { pointerId: 1 });
		expect(ann.currentTime).toBeCloseTo(10, 1);
		expect(ann.marks).toHaveLength(2);

		const endHandle = page.getByRole("slider", {
			name: "Adjust end of note 2",
		});
		fireEvent.pointerDown(endHandle, { clientX: 230, button: 0, pointerId: 2 });
		fireEvent.pointerMove(endHandle, {
			clientX: 260,
			buttons: 1,
			pointerId: 2,
		});
		fireEvent.pointerUp(endHandle, { pointerId: 2 });
		expect(ann.marks[1]?.end).toBeCloseTo(26, 1);

		const input = page.getByLabelText("Note on mark 2");
		fireEvent.keyDown(input, { key: "Enter" });
		expect(committed).toHaveLength(0);
		fireEvent.keyDown(input, { key: "Enter", metaKey: true });
		await waitFor(() => expect(committed).toHaveLength(2));
	});

	test("renders single-clip audio full-width with scrub ruler, -5s/+5s transport, numbered range badge, and range handles", () => {
		setNarrow(false);
		const ann = new MediaAnnotation({
			kind: "audio",
			title: "Voiceover mix",
			version: "v2",
			url: "/voiceover.mp3",
			duration: 42,
		});
		ann.use("point");
		ann.pressTimeline(9);
		ann.write(0, "Breath pop");
		ann.use("range");
		ann.pressTimeline(18);
		ann.moveTimeline(26);
		ann.releaseTimeline();
		ann.write(1, "Duck music bed -3 dB");

		const page = render(
			<MediaAnnotate
				annotation={ann}
				onCommit={() => {}}
				onCancel={() => {}}
			/>,
		);

		expect(
			page.getByRole("slider", { name: "Audio waveform timeline" }),
		).toBeTruthy();
		expect(page.getByRole("button", { name: "Note 2 badge" })).toBeTruthy();
		expect(page.getByRole("button", { name: "Loop 0:18–0:26" })).toBeTruthy();

		const ruler = page.getByRole("slider", { name: "Audio scrub ruler" });
		ruler.getBoundingClientRect = () =>
			({
				left: 0,
				top: 0,
				width: 420,
				height: 24,
				right: 420,
				bottom: 24,
				x: 0,
				y: 0,
				toJSON: () => {},
			}) as DOMRect;
		fireEvent.pointerDown(ruler, { clientX: 140, button: 0, pointerId: 1 });
		expect(ann.currentTime).toBeCloseTo(14, 1);
		expect(ann.marks).toHaveLength(2);

		fireEvent.click(page.getByRole("button", { name: "Forward 5 seconds" }));
		expect(ann.currentTime).toBeCloseTo(19, 1);
		fireEvent.click(page.getByRole("button", { name: "Back 5 seconds" }));
		expect(ann.currentTime).toBeCloseTo(14, 1);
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

describe("MediaMarkupChip in composer", () => {
	test("renders an inline Video 1 chip with binary pink dot, opens shared preview popover with notes, and confirms removal", async () => {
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
				target: {
					kind: "video",
					title: "Final 9:16 edit",
					version: "v3",
					url: "/api/file?path=/tmp/edit.mp4",
				},
			},
			{
				id: "n2",
				mediaKind: "video",
				title: "Final 9:16 edit",
				version: "v3",
				time: 18,
				end: 23,
				note: "Hold the drop",
				target: {
					kind: "video",
					title: "Final 9:16 edit",
					version: "v3",
					url: "/api/file?path=/tmp/edit.mp4",
				},
			},
		]);

		const page = render(
			<LexicalComposer
				initialConfig={{
					namespace: "test-media-chip",
					onError: (error) => {
						throw error;
					},
				}}
			>
				<MediaNotesContext value={{ key: "conv-1", store }}>
					<MediaMarkupChip name="Video 1" />
				</MediaNotesContext>
			</LexicalComposer>,
		);

		const trigger = page.getByRole("button", { name: /^Video 1/ });
		expect(trigger.textContent).toBe("Video 1");
		expect(page.getByLabelText("marked up")).toBeTruthy();

		fireEvent.click(trigger);

		const popover = await waitFor(() => {
			const el = page.baseElement.querySelector<HTMLElement>(
				'[data-slot="markup-chip-popover"]',
			);
			if (!el) {
				throw new Error("popover did not open");
			}
			return el;
		});
		expect(popover.textContent).toContain("Final 9:16 edit · v3");
		expect(popover.textContent).toContain("2 marks");
		expect(popover.textContent).toContain("0:12");
		expect(popover.textContent).toContain("Caption still covers the chin");
		expect(popover.textContent).toContain("0:18–0:23");
		expect(popover.textContent).toContain("Hold the drop");

		fireEvent.click(page.getByRole("button", { name: "Remove" }));
		const dialog = await waitFor(() =>
			page.getByRole("dialog", { name: "Remove this video?" }),
		);
		expect(dialog.textContent).toContain("its 2 marks");
		const confirmButtons = page.getAllByRole("button", { name: "Remove" });
		const confirm = confirmButtons[confirmButtons.length - 1];
		if (!confirm) {
			throw new Error("confirm button missing");
		}
		fireEvent.click(confirm);
		await waitFor(() => expect(store.read("conv-1")).toHaveLength(0));
	});
});
