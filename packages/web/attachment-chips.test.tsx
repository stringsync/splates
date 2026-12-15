import { afterEach, expect, test } from "bun:test";
import {
	ChipFace,
	linkAttachments,
	MediaChipFace,
	mediaMarkupIn,
	mediaMarkupNumber,
} from "./attachment-chips";
import { cleanup, render } from "./testing-library";

afterEach(cleanup);

test("a marked-up image chip shows its dot", () => {
	const { queryByLabelText } = render(<ChipFace shelf="image" at={2} marked />);
	expect(queryByLabelText("marked up")).not.toBeNull();
});

test("a plain image chip shows no dot", () => {
	const { queryByLabelText } = render(<ChipFace shelf="image" at={2} />);
	expect(queryByLabelText("marked up")).toBeNull();
});

test("video and audio markup chips show a binary dot only when marked", () => {
	const video = render(<MediaChipFace kind="video" at={1} marked />);
	expect(video.container.textContent).toBe("Video 1");
	expect(video.queryByLabelText("marked up")).not.toBeNull();
	cleanup();

	const audio = render(<MediaChipFace kind="audio" at={2} />);
	expect(audio.container.textContent).toBe("Audio 2");
	expect(audio.queryByLabelText("marked up")).toBeNull();
});

test("linkAttachments links [Video N] and [Audio N] outside code and reads them back", () => {
	expect(mediaMarkupNumber("Video 2")).toEqual({ kind: "video", at: 2 });
	expect(mediaMarkupNumber("Audio 1")).toEqual({ kind: "audio", at: 1 });
	expect(mediaMarkupNumber("Image 1")).toBeNull();

	const linked = linkAttachments(
		"Compare [Image 1] with [Video 1] and [Audio 2], not `[Video 3]`",
	);
	expect(linked).toBe(
		"Compare [Image 1](#attached-image=1) with [Video 1](#media-markup-video=1) and [Audio 2](#media-markup-audio=2), not `[Video 3]`",
	);
	expect(mediaMarkupIn("#media-markup-video=1")).toEqual({
		kind: "video",
		at: 1,
	});
	expect(mediaMarkupIn("#media-markup-audio=2")).toEqual({
		kind: "audio",
		at: 2,
	});
});
