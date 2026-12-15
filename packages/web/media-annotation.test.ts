import { describe, expect, test } from "bun:test";
import { Position } from "core/geometry";
import {
	formatMediaNotesForMessage,
	formatMediaRange,
	formatMediaTime,
	formatNoteChipMeta,
	MediaAnnotation,
	PendingMediaNotes,
} from "./media-annotation";

describe("MediaAnnotation", () => {
	test("pins a box or arrow to the paused video timestamp", () => {
		const ann = new MediaAnnotation({
			kind: "video",
			title: "Final 9:16 edit",
			version: "v3",
			url: "/edit-v3.mp4",
			duration: 34,
		});
		ann.setPlaying(true);
		ann.seek(12.4);

		ann.use("box");
		ann.pressFrame(new Position(0.2, 0.5));
		expect(ann.playing).toBe(false);
		ann.moveFrame(new Position(0.8, 0.65));
		const index = ann.releaseFrame();

		expect(index).toBe(0);
		expect(ann.marks).toHaveLength(1);
		expect(ann.marks[0]?.shape).toBe("box");
		expect(ann.marks[0]?.time).toBe(12.4);
		expect(ann.selected).toBe(0);

		ann.write(0, "Caption still covers the chin");
		expect(ann.marks[0]?.note).toBe("Caption still covers the chin");
	});

	test("turns a tiny frame drag into a pin and records timeline ranges", () => {
		const ann = new MediaAnnotation({
			kind: "video",
			title: "Final 9:16 edit",
			version: "v3",
			url: "/edit-v3.mp4",
			duration: 34,
		});
		ann.seek(5);
		ann.use("arrow");
		ann.pressFrame(new Position(0.4, 0.4));
		ann.moveFrame(new Position(0.405, 0.405));
		ann.releaseFrame();
		expect(ann.marks[0]?.shape).toBe("pin");

		ann.use("range");
		ann.pressTimeline(23);
		ann.moveTimeline(18);
		const rangeIndex = ann.releaseTimeline();
		expect(rangeIndex).toBe(1);
		expect(ann.marks[1]?.shape).toBe("range");
		expect(ann.marks[1]?.time).toBe(18);
		expect(ann.marks[1]?.end).toBe(23);
	});

	test("supports multi-stem audio points and ranges, and single-row fallback", () => {
		const stems = [
			{ id: "vocals", label: "Vocals", url: "/vocals.wav" },
			{ id: "drums", label: "Drums", url: "/drums.wav" },
			{ id: "bass", label: "Bass", url: "/bass.wav" },
			{ id: "other", label: "Other", url: "/other.wav" },
		];
		const multi = new MediaAnnotation({
			kind: "audio",
			title: "Suno backing track",
			version: "v2",
			url: "/mix.wav",
			stems,
			duration: 34,
		});
		expect(multi.stems).toHaveLength(4);
		expect(multi.hasNamedStems).toBe(true);

		multi.use("range");
		multi.pressTimeline(14, stems[1]);
		multi.moveTimeline(20);
		multi.releaseTimeline();
		multi.write(0, "Too busy under the hook");

		multi.use("point");
		multi.pressTimeline(24, stems[3]);
		multi.write(1, "Pad comes in late");

		expect(multi.marks[0]).toMatchObject({
			shape: "range",
			stem: "Drums",
			time: 14,
			end: 20,
		});
		expect(multi.marks[1]).toMatchObject({
			shape: "point",
			stem: "Other",
			time: 24,
		});

		const single = new MediaAnnotation({
			kind: "audio",
			title: "voiceover.wav",
			url: "/voiceover.wav",
			duration: 20,
		});
		expect(single.stems).toHaveLength(1);
		expect(single.stems[0]?.label).toBe("voiceover");
		expect(single.hasNamedStems).toBe(false);
		single.use("point");
		single.pressTimeline(6, single.stems[0]);
		expect(single.marks[0]?.stem).toBeUndefined();
	});

	test("seeks to a mark's timestamp when selected and adjusts selection when removed", () => {
		const ann = new MediaAnnotation({
			kind: "video",
			title: "Clip",
			url: "/clip.mp4",
			duration: 30,
		});
		ann.use("range");
		ann.pressTimeline(4);
		ann.moveTimeline(8);
		ann.releaseTimeline();
		ann.pressTimeline(15);
		ann.moveTimeline(20);
		ann.releaseTimeline();

		ann.select(0);
		expect(ann.currentTime).toBe(4);
		ann.remove(0);
		expect(ann.marks).toHaveLength(1);
		expect(ann.selected).toBe(0);
	});
});

describe("media note formatting and PendingMediaNotes", () => {
	test("formats timestamps, ranges, chip metadata, and agent message text with image refs", () => {
		expect(formatMediaTime(0)).toBe("0:00");
		expect(formatMediaTime(12)).toBe("0:12");
		expect(formatMediaTime(65)).toBe("1:05");
		expect(formatMediaRange(12)).toBe("0:12");
		expect(formatMediaRange(18, 23)).toBe("0:18–0:23");

		expect(formatNoteChipMeta({ version: "v3", time: 12 })).toBe("v3 · 0:12");
		expect(
			formatNoteChipMeta({ version: "v2", stem: "Drums", time: 14, end: 20 }),
		).toBe("v2 · Drums 0:14–0:20");

		const frame = new File([new Uint8Array([1, 2, 3])], "frame-0-12.png", {
			type: "image/png",
		});
		const formatted = formatMediaNotesForMessage(
			[
				{
					id: "n1",
					mediaKind: "video",
					title: "Final 9:16 edit",
					version: "v3",
					time: 12,
					note: "Caption still covers the chin",
					frameFile: frame,
				},
				{
					id: "n2",
					mediaKind: "video",
					title: "Final 9:16 edit",
					version: "v3",
					time: 18,
					end: 23,
					note: "Hold the drop one beat longer",
				},
			],
			1,
		);
		expect(formatted.files).toEqual([frame]);
		expect(formatted.text).toBe(
			"Notes on Final 9:16 edit (v3):\n1. [0:12] [Image 2] Caption still covers the chin\n2. [0:18–0:23] Hold the drop one beat longer",
		);
	});

	test("keeps pending notes scoped per conversation key and supports take/restore", () => {
		const store = new PendingMediaNotes();
		const events: string[] = [];
		const off = store.events.on("changed", (key) => events.push(key));

		const note = {
			id: "a1",
			mediaKind: "audio" as const,
			title: "Suno backing track",
			version: "v2",
			stem: "Drums",
			time: 14,
			end: 20,
			note: "Too busy under the hook",
		};
		store.add("conv-1", [note]);
		expect(store.read("conv-1")).toHaveLength(1);
		expect(store.read("conv-2")).toHaveLength(0);

		const taken = store.take("conv-1");
		expect(taken).toEqual([note]);
		expect(store.has("conv-1")).toBe(false);

		store.restore("conv-1", taken);
		expect(store.read("conv-1")).toHaveLength(1);
		store.remove("conv-1", "a1");
		expect(store.has("conv-1")).toBe(false);
		expect(events).toEqual(["conv-1", "conv-1", "conv-1", "conv-1"]);
		off();
	});

	test("groups standalone media markups per asset, supports replace/remove/wantsChip, and labels chip references", () => {
		const store = new PendingMediaNotes();
		const target = {
			kind: "video" as const,
			title: "Final 9:16 edit",
			version: "v3",
			url: "/api/file?path=/tmp/edit.mp4",
		};
		store.add("conv-1", [
			{
				id: "v1",
				mediaKind: "video",
				title: target.title,
				version: target.version,
				time: 12,
				note: "Caption covers chin",
				target,
			},
			{
				id: "v2",
				mediaKind: "video",
				title: target.title,
				version: target.version,
				time: 18,
				end: 23,
				note: "Hold the drop",
				target,
			},
		]);

		const groups = store.groups("conv-1");
		expect(groups).toHaveLength(1);
		expect(groups[0]?.at).toBe(1);
		expect(groups[0]?.notes).toHaveLength(2);
		expect(store.wantsChip("conv-1", groups[0]?.groupKey ?? "")).toBe(true);
		expect(store.wantsChip("conv-1", groups[0]?.groupKey ?? "")).toBe(false);

		const labels = new Map([[groups[0]?.groupKey ?? "", "Video 1"]]);
		const formatted = formatMediaNotesForMessage(
			store.read("conv-1"),
			0,
			labels,
		);
		expect(formatted.text).toBe(
			"Notes on [Video 1] (Final 9:16 edit (v3)):\n1. [0:12] Caption covers chin\n2. [0:18–0:23] Hold the drop",
		);

		store.replaceGroup("conv-1", groups[0]?.groupKey ?? "", [
			{
				id: "v1",
				mediaKind: "video",
				title: target.title,
				version: target.version,
				time: 12,
				note: "Updated note",
				target,
			},
		]);
		expect(store.groups("conv-1")[0]?.notes).toHaveLength(1);
		expect(store.groups("conv-1")[0]?.notes[0]?.note).toBe("Updated note");
		expect(store.wantsChip("conv-1", groups[0]?.groupKey ?? "")).toBe(false);

		store.removeGroup("conv-1", "video", 1);
		expect(store.groups("conv-1")).toHaveLength(0);
		expect(store.wantsChip("conv-1", groups[0]?.groupKey ?? "")).toBe(true);
	});

	test("keeps composer attachment media notes separate from standalone groups", () => {
		const store = new PendingMediaNotes();
		const file = new File(["audio"], "mix.wav", { type: "audio/wav" });
		store.replaceAttachmentNotes("conv-1", file, [
			{
				id: "a1",
				mediaKind: "audio",
				title: "mix.wav",
				time: 14,
				end: 20,
				note: "Too busy under the hook",
			},
		]);

		expect(store.groups("conv-1")).toHaveLength(0);
		expect(store.notesForAttachment("conv-1", file)).toHaveLength(1);
		store.removeAttachmentNotes("conv-1", file);
		expect(store.notesForAttachment("conv-1", file)).toHaveLength(0);
	});
});
