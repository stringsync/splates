import { afterEach, describe, expect, it } from "bun:test";
import { ChoiceBody } from "./choice-body";
import { Composing } from "./composing";
import { ImagePreviewsContext } from "./image-previews";
import { Markdown } from "./markdown";
import type { PendingMediaNote } from "./media-annotation";
import { ServerHost } from "./server-host";
import { cleanup, fireEvent, render, waitFor, within } from "./testing-library";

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

describe("Inline agent media cards", () => {
	it("always renders video (.mp4/.m4v/.mkv) and audio (.mp3/.wav/.m4a/.ogg) inline even when image previews are collapsed", () => {
		setNarrow(false);
		const page = render(
			<ImagePreviewsContext value={false}>
				<Markdown
					text={
						"![Final 9:16 edit](/abs/edit.m4v)\n\n![Voiceover mix](/abs/voice.mp3)\n\n![Music stem](/abs/stem.ogg)"
					}
				/>
			</ImagePreviewsContext>,
		);

		expect(
			page.container.querySelectorAll('[data-slot="inline-video"]'),
		).toHaveLength(1);
		expect(
			page.container.querySelectorAll('[data-slot="inline-audio"]'),
		).toHaveLength(2);
		expect(page.getByText("Final 9:16 edit")).toBeTruthy();
		expect(page.getByText("Voiceover mix")).toBeTruthy();
		expect(page.getByText("Music stem")).toBeTruthy();
		expect(
			page.container
				.querySelector("video")
				?.className.includes("max-h-[300px]"),
		).toBe(true);
	});

	it("uses compact video height (max-h-[190px]) inside question choice bodies", () => {
		setNarrow(false);
		const page = render(
			<ChoiceBody body={"![Cut A · 0:04 hook](/abs/cut-a.mp4)"} />,
		);
		expect(
			page.container
				.querySelector("video")
				?.className.includes("max-h-[190px]"),
		).toBe(true);
	});

	it("shows OS-aware Reveal in overflow menu only when local, and includes Fullscreen on phone", async () => {
		setNarrow(false);
		const localPage = render(
			<ServerHost value={{ local: true, platform: "darwin" }}>
				<Markdown text={"![Voiceover mix](/abs/voice.mp3)"} />
			</ServerHost>,
		);
		fireEvent.click(
			localPage.getByRole("button", { name: "More actions for Voiceover mix" }),
		);
		await waitFor(() => {
			expect(localPage.getByText("Download")).toBeTruthy();
			expect(localPage.getByText("Reveal in Finder")).toBeTruthy();
		});
		cleanup();

		setNarrow(true);
		const remotePage = render(
			<ServerHost value={{ local: false, platform: "darwin" }}>
				<Markdown text={"![Final 9:16 edit](/abs/edit.mp4)"} />
			</ServerHost>,
		);
		expect(
			remotePage.queryByRole("button", { name: "Fullscreen Final 9:16 edit" }),
		).toBeNull();
		fireEvent.click(
			remotePage.getByRole("button", {
				name: "More actions for Final 9:16 edit",
			}),
		);
		await waitFor(() => {
			expect(remotePage.getByText("Fullscreen")).toBeTruthy();
			expect(remotePage.getByText("Download")).toBeTruthy();
			expect(remotePage.queryByText("Reveal in Finder")).toBeNull();
		});
	});

	it("opens the audio annotator directly from an inline audio card and returns PendingMediaNote chips to the composer", async () => {
		setNarrow(false);
		const received: PendingMediaNote[][] = [];
		const page = render(
			<Composing.Provider
				value={{
					addAttachment: async () => {},
					addMediaNotes: (notes) => {
						received.push([...notes]);
					},
				}}
			>
				<Markdown text={"![Voiceover mix](/abs/voice.wav)"} />
			</Composing.Provider>,
		);

		fireEvent.click(
			page.getByRole("button", { name: "Annotate Voiceover mix" }),
		);
		const annotator = await waitFor(() => {
			const el = page.baseElement.querySelector<HTMLElement>(
				'[data-slot="media-annotate"]',
			);
			if (!el) {
				throw new Error("audio annotator did not open");
			}
			return el;
		});

		fireEvent.click(within(annotator).getByRole("button", { name: "Point" }));
		const track = within(annotator).getByRole("slider", {
			name: "Audio waveform timeline",
		});
		track.getBoundingClientRect = () =>
			({
				left: 0,
				top: 0,
				width: 400,
				height: 112,
				right: 400,
				bottom: 112,
				x: 0,
				y: 0,
				toJSON: () => {},
			}) as DOMRect;
		fireEvent.pointerDown(track, { clientX: 100, button: 0, pointerId: 1 });
		fireEvent.pointerUp(track, { pointerId: 1 });

		const input = within(annotator).getByLabelText("Note on mark 1");
		fireEvent.change(input, { target: { value: "Soften sibilance" } });
		fireEvent.click(
			within(annotator).getByRole("button", { name: "Add 1 note" }),
		);

		await waitFor(() => expect(received).toHaveLength(1));
		expect(received[0]?.[0]?.mediaKind).toBe("audio");
		expect(received[0]?.[0]?.note).toBe("Soften sibilance");
	});
});
