import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { pendingMediaNotes } from "./media-annotation";
import {
	act,
	cleanup,
	conversation,
	fireEvent,
	message,
	Testing,
	textIn,
	typeAtCaret,
	waitFor,
	within,
} from "./testing";

describe("App's marked-up images", () => {
	let testing: Testing;
	let box: HTMLElement;
	let view: Awaited<ReturnType<Testing["openConversations"]>>;
	let restore: () => void;

	beforeEach(async () => {
		testing = new Testing();
		// happy-dom decodes and draws nothing: stand-ins that keep what they are given.
		const decode = globalThis.createImageBitmap;
		const context = HTMLCanvasElement.prototype.getContext;
		const toBlob = HTMLCanvasElement.prototype.toBlob;
		const path = (globalThis as { Path2D?: unknown }).Path2D;
		globalThis.createImageBitmap = (async () => ({
			width: 100,
			height: 50,
			close() {},
		})) as unknown as typeof createImageBitmap;
		HTMLCanvasElement.prototype.getContext = (() =>
			new Proxy(
				{},
				{ get: () => () => {} },
			)) as unknown as typeof HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.toBlob = (done: BlobCallback) => {
			done(new Blob(["marked"], { type: "image/png" }));
		};
		(globalThis as { Path2D?: unknown }).Path2D = class {
			moveTo() {}
			lineTo() {}
			closePath() {}
			rect() {}
			arc() {}
		};
		restore = () => {
			globalThis.createImageBitmap = decode;
			HTMLCanvasElement.prototype.getContext = context;
			HTMLCanvasElement.prototype.toBlob = toBlob;
			(globalThis as { Path2D?: unknown }).Path2D = path;
		};
		view = await testing.openConversations([
			conversation({ id: "c1", title: "Look" }),
		]);
		box = view.getByRole("textbox", { name: "Message input" });
		await act(async () => box.focus());
		await act(async () =>
			fireEvent.paste(box, {
				clipboardData: {
					files: [new File(["png"], "two.png", { type: "image/png" })],
				},
			}),
		);
		await typeAtCaret(box, "see");
	});

	afterEach(() => {
		restore();
		testing.dispose();
		cleanup();
		pendingMediaNotes.clear("c1");
	});

	it("sends one image with its marks noted on it, not the original beside it, once it is marked up in the composer", async () => {
		const chip = await waitFor(() =>
			within(box).getByRole("button", { name: "Image 1" }),
		);
		await act(async () => fireEvent.click(chip));
		await act(async () =>
			fireEvent.click(view.getByRole("menuitem", { name: "Mark up" })),
		);
		const board = await waitFor(() =>
			view.getByRole("dialog", { name: "Mark up two.png" }),
		);
		const target = within(board).getByLabelText(/^two\.png, with/);
		target.setPointerCapture = () => {};
		target.getBoundingClientRect = () =>
			({ left: 0, top: 0, width: 100, height: 50 }) as DOMRect;
		await act(async () => {
			fireEvent.pointerDown(target, { clientX: 10, clientY: 10, button: 0 });
			fireEvent.pointerUp(target, { clientX: 10, clientY: 10, button: 0 });
		});
		await act(async () =>
			fireEvent.click(within(board).getByRole("button", { name: "close" })),
		);
		await waitFor(() =>
			expect(
				view.queryByRole("dialog", { name: "Mark up two.png" }),
			).toBeNull(),
		);
		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));

		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(1),
		);
		const [sent] = testing.posted("/api/conversations/c1/prompt");
		expect(sent).toMatchObject({
			body: { text: "[Image 1] see\n\nMarks on [Image 1]:\n1. (no note)" },
		});
		expect((sent as { body: { file: File[] } }).body.file).toHaveLength(1);
	});

	it("leaves the composer untouched when thread image markup closes with no marks, and attaches it once marked", async () => {
		await testing.say(
			conversation({
				id: "c1",
				title: "Look",
				messages: [
					{
						...message("user", "earlier"),
						parts: [
							{ type: "image", name: "shot.png", mimeType: "image/png" },
							{ type: "text", text: "earlier" },
						],
					},
				],
			}),
		);
		const thread = view.getByRole("region", { name: "Look" });
		const sentChip = () =>
			within(
				thread.querySelector(".aui-user-message-content") as HTMLElement,
			).getByRole("button", { name: "Image 1" });
		await waitFor(() => expect(sentChip()).toBeTruthy());

		await act(async () => fireEvent.click(sentChip()));
		await act(async () =>
			fireEvent.click(view.getByRole("menuitem", { name: "View" })),
		);
		const lightbox = await waitFor(() =>
			view.getByRole("dialog", { name: "shot.png" }),
		);
		await act(async () =>
			fireEvent.click(
				within(lightbox).getByRole("button", { name: "Mark up" }),
			),
		);
		const emptyBoard = await waitFor(() =>
			view.getByRole("dialog", { name: "Mark up shot.png" }),
		);
		await act(async () =>
			fireEvent.click(
				within(emptyBoard).getByRole("button", { name: "close" }),
			),
		);
		await waitFor(() =>
			expect(
				view.queryByRole("dialog", { name: "Mark up shot.png" }),
			).toBeNull(),
		);
		expect(textIn(box)).toBe("[Image 1] see");

		await act(async () => fireEvent.click(sentChip()));
		await act(async () =>
			fireEvent.click(view.getByRole("menuitem", { name: "Mark up" })),
		);
		const markedBoard = await waitFor(() =>
			view.getByRole("dialog", { name: "Mark up shot.png" }),
		);
		const target = within(markedBoard).getByLabelText(/^shot\.png, with/);
		target.setPointerCapture = () => {};
		target.getBoundingClientRect = () =>
			({ left: 0, top: 0, width: 100, height: 50 }) as DOMRect;
		await act(async () => {
			fireEvent.pointerDown(target, { clientX: 15, clientY: 15, button: 0 });
			fireEvent.pointerUp(target, { clientX: 15, clientY: 15, button: 0 });
		});
		await act(async () =>
			fireEvent.click(
				within(markedBoard).getByRole("button", { name: "Done" }),
			),
		);
		await waitFor(() => expect(textIn(box)).toBe("[Image 1] see [Image 2] "));

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(1),
		);
		const [sent] = testing.posted("/api/conversations/c1/prompt");
		expect(sent).toMatchObject({
			body: {
				text: "[Image 1] see [Image 2]\n\nMarks on [Image 2]:\n1. (no note)",
			},
		});
		expect((sent as { body: { file: File[] } }).body.file).toHaveLength(2);
	});

	it("unifies marked-up images, video, and audio as inline composer chips with one shared preview popover and no top tray", async () => {
		const imageChip = await waitFor(() =>
			within(box).getByRole("button", { name: "Image 1" }),
		);
		await act(async () => fireEvent.click(imageChip));
		await act(async () =>
			fireEvent.click(view.getByRole("menuitem", { name: "Mark up" })),
		);
		const board = await waitFor(() =>
			view.getByRole("dialog", { name: "Mark up two.png" }),
		);
		const target = within(board).getByLabelText(/^two\.png, with/);
		target.setPointerCapture = () => {};
		target.getBoundingClientRect = () =>
			({ left: 0, top: 0, width: 100, height: 50 }) as DOMRect;
		await act(async () => {
			fireEvent.pointerDown(target, { clientX: 10, clientY: 10, button: 0 });
			fireEvent.pointerUp(target, { clientX: 10, clientY: 10, button: 0 });
		});
		const noteInput = await waitFor(() =>
			within(board).getByLabelText("note on mark 1"),
		);
		await act(async () =>
			fireEvent.change(noteInput, { target: { value: "Too much padding" } }),
		);
		await act(async () =>
			fireEvent.click(within(board).getByRole("button", { name: "Done" })),
		);
		await waitFor(() =>
			expect(
				view.queryByRole("dialog", { name: "Mark up two.png" }),
			).toBeNull(),
		);

		await act(async () => {
			pendingMediaNotes.add("c1", [
				{
					id: "v1",
					mediaKind: "video",
					title: "Final 9:16 edit",
					version: "v3",
					time: 12,
					note: "Caption still covers the chin",
					target: {
						kind: "video",
						title: "Final 9:16 edit",
						version: "v3",
						url: "/api/file?path=/tmp/edit.mp4",
					},
				},
				{
					id: "a1",
					mediaKind: "audio",
					title: "Voiceover mix",
					time: 14,
					end: 20,
					note: "Too busy under the hook",
					target: {
						kind: "audio",
						title: "Voiceover mix",
						url: "/api/file?path=/tmp/mix.mp3",
					},
				},
			]);
		});

		expect(
			view.baseElement.querySelector('[data-slot="media-note-chips"]'),
		).toBeNull();
		const markedImageChip = await waitFor(() =>
			within(box).getByRole("button", { name: /^Image 1/ }),
		);
		const videoChip = await waitFor(() =>
			within(box).getByRole("button", { name: /^Video 1/ }),
		);
		const audioChip = await waitFor(() =>
			within(box).getByRole("button", { name: /^Audio 1/ }),
		);
		expect(markedImageChip.textContent).toBe("Image 1");
		expect(videoChip.textContent).toBe("Video 1");
		expect(audioChip.textContent).toBe("Audio 1");
		expect(within(markedImageChip).getByLabelText("marked up")).toBeTruthy();
		expect(within(videoChip).getByLabelText("marked up")).toBeTruthy();
		expect(within(audioChip).getByLabelText("marked up")).toBeTruthy();

		await act(async () => fireEvent.click(markedImageChip));
		const imagePopover = await waitFor(() => {
			const el = view.baseElement.querySelector<HTMLElement>(
				'[data-slot="markup-chip-popover"]',
			);
			if (!el) {
				throw new Error("image popover did not open");
			}
			return el;
		});
		expect(imagePopover.textContent).toContain("two.png");
		expect(imagePopover.textContent).toContain("#1");
		expect(imagePopover.textContent).toContain("Too much padding");
		expect(
			within(imagePopover).getByRole("button", { name: "Edit marks" }),
		).toBeTruthy();
		await act(async () => fireEvent.click(markedImageChip));

		await act(async () => fireEvent.click(videoChip));
		const videoPopover = await waitFor(() => {
			const el = view.baseElement.querySelector<HTMLElement>(
				'[data-slot="markup-chip-popover"]',
			);
			if (!el) {
				throw new Error("video popover did not open");
			}
			return el;
		});
		expect(videoPopover.textContent).toContain("Final 9:16 edit · v3");
		expect(videoPopover.textContent).toContain("0:12");
		expect(videoPopover.textContent).toContain("Caption still covers the chin");

		await act(async () =>
			fireEvent.click(
				within(videoPopover).getByRole("button", { name: "Edit marks" }),
			),
		);
		const mediaDialog = await waitFor(() =>
			view.getByRole("dialog", { name: "Annotate Final 9:16 edit · v3" }),
		);
		const mediaNoteInput = within(mediaDialog).getByLabelText("Note on mark 1");
		expect((mediaNoteInput as HTMLInputElement).value).toBe(
			"Caption still covers the chin",
		);
		await act(async () =>
			fireEvent.change(mediaNoteInput, {
				target: { value: "Move caption higher" },
			}),
		);
		await act(async () =>
			fireEvent.click(
				within(mediaDialog).getByRole("button", { name: /Add 1 note/ }),
			),
		);
		await waitFor(() =>
			expect(
				view.queryByRole("dialog", { name: "Annotate Final 9:16 edit · v3" }),
			).toBeNull(),
		);

		await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(1),
		);
		const [sent] = testing.posted("/api/conversations/c1/prompt");
		expect(sent).toMatchObject({
			body: {
				text: "[Image 1] see [Video 1] [Audio 1]\n\nNotes on [Video 1] (Final 9:16 edit (v3)):\n1. [0:12] [Image 2] Move caption higher\n\nNotes on [Audio 1] (Voiceover mix):\n1. [0:14–0:20] Too busy under the hook\n\nMarks on [Image 1]:\n1. Too much padding",
			},
		});
		expect((sent as { body: { file: File[] } }).body.file).toHaveLength(2);
	});

	it("removes pending media notes and renumbers remaining video chips on popover removal", async () => {
		await act(async () => {
			pendingMediaNotes.add("c1", [
				{
					id: "v1",
					mediaKind: "video",
					title: "First clip",
					time: 4,
					note: "Trim intro",
					target: {
						kind: "video",
						title: "First clip",
						url: "/api/file?path=/tmp/first.mp4",
					},
				},
				{
					id: "v2",
					mediaKind: "video",
					title: "Second clip",
					time: 9,
					note: "Hold end frame",
					target: {
						kind: "video",
						title: "Second clip",
						url: "/api/file?path=/tmp/second.mp4",
					},
				},
			]);
		});

		const video1 = await waitFor(() =>
			within(box).getByRole("button", { name: /^Video 1/ }),
		);
		const video2 = await waitFor(() =>
			within(box).getByRole("button", { name: /^Video 2/ }),
		);
		expect(video1).toBeTruthy();
		expect(video2).toBeTruthy();

		await act(async () => fireEvent.click(video1));
		const popover = await waitFor(() => {
			const el = view.baseElement.querySelector<HTMLElement>(
				'[data-slot="markup-chip-popover"]',
			);
			if (!el) {
				throw new Error("video popover did not open");
			}
			return el;
		});
		await act(async () =>
			fireEvent.click(within(popover).getByRole("button", { name: "Remove" })),
		);
		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "Remove this video?" }),
		);
		await act(async () =>
			fireEvent.click(within(dialog).getByRole("button", { name: "Remove" })),
		);
		await waitFor(() => {
			expect(
				within(box).queryByRole("button", { name: /^Video 2/ }),
			).toBeNull();
			expect(
				within(box).getByRole("button", { name: /^Video 1/ }),
			).toBeTruthy();
		});
		expect(pendingMediaNotes.groups("c1").map((each) => each.title)).toEqual([
			"Second clip",
		]);
	});
});
