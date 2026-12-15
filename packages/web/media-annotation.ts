import { Dispatcher, type Eventful } from "core/events";
import { Position } from "core/geometry";
import { UuidProvider } from "core/id";
import { distance, toSegment } from "./annotation-mark";
import { attachmentName } from "./attachment-chips";

export {
	PendingMediaNotes,
	type PendingMediaNotesEvents,
	pendingMediaNotes,
} from "./pending-media-notes";

const uuids = new UuidProvider();

export type MediaKind = "video" | "audio";
export type VideoTool = "arrow" | "box" | "range";
export type AudioTool = "point" | "range";
export type MediaTool = VideoTool | AudioTool;
export type MediaAnnotationEvents = { changed: undefined };

/**
 * State and interactions for annotating a video or audio asset across frames,
 * timeline stretches, and audio stems.
 */
export class MediaAnnotation implements Eventful<MediaAnnotationEvents> {
	private readonly dispatcher = new Dispatcher<MediaAnnotationEvents>();
	readonly events = this.dispatcher.events;

	tool: MediaTool;
	marks: MediaMark[];
	selected: number | null = null;
	draft: MediaMark | null = null;
	currentTime = 0;
	duration: number;
	playing = false;

	constructor(
		readonly target: MediaTarget,
		initialMarks: MediaMark[] = [],
	) {
		this.tool = target.kind === "video" ? "box" : "range";
		this.marks = [...initialMarks];
		this.duration = target.duration ?? 0;
	}

	/** Audio stem rows: one per supplied stem, or one single row for a plain audio file. */
	get stems(): readonly MediaStem[] {
		if (this.target.stems !== undefined && this.target.stems.length > 0) {
			return this.target.stems;
		}
		return [
			{
				id: "main",
				label: stemLabelFromTitle(this.target.title),
				url: this.target.url,
			},
		];
	}

	/** Whether there are multiple named audio stems (used to decide whether to prefix chip timestamps with stem names). */
	get hasNamedStems(): boolean {
		return (
			this.target.kind === "audio" &&
			this.target.stems !== undefined &&
			this.target.stems.length > 0
		);
	}

	use(tool: MediaTool): void {
		this.set({ tool, draft: null });
	}

	setDuration(duration: number): void {
		if (!Number.isFinite(duration) || duration <= 0) {
			return;
		}
		if (duration !== this.duration) {
			this.set({ duration });
		}
	}

	setPlaying(playing: boolean): void {
		if (playing !== this.playing) {
			this.set({ playing });
		}
	}

	seek(time: number): void {
		const clamped = this.clampTime(time);
		if (clamped !== this.currentTime) {
			this.set({ currentTime: clamped });
		}
	}

	/** Video frame marks visible at the current playhead (or currently selected). */
	visibleFrameMarks(): { mark: MediaMark; index: number }[] {
		const out: { mark: MediaMark; index: number }[] = [];
		for (let i = 0; i < this.marks.length; i++) {
			const mark = this.marks[i];
			if (
				mark === undefined ||
				mark.from === undefined ||
				mark.to === undefined
			) {
				continue;
			}
			if (
				i === this.selected ||
				Math.abs(mark.time - this.currentTime) <= 0.35
			) {
				out.push({ mark, index: i });
			}
		}
		return out;
	}

	/** Hit-tests normalized `[0..1]` video frame coordinates against visible frame marks. */
	markAtFrame(point: Position, slop = 0.03): number | null {
		const visible = this.visibleFrameMarks();
		for (let i = visible.length - 1; i >= 0; i--) {
			const entry = visible[i];
			if (entry === undefined) {
				continue;
			}
			const { mark, index } = entry;
			if (mark.from === undefined || mark.to === undefined) {
				continue;
			}
			const anchor = frameAnchor(mark);
			if (distance(point, anchor) <= slop * 1.4) {
				return index;
			}
			if (mark.shape === "pin") {
				if (distance(point, mark.from) <= slop * 1.4) {
					return index;
				}
				continue;
			}
			const segments = frameSegments(mark);
			if (
				segments.some(([start, end]) => toSegment(point, start, end) <= slop)
			) {
				return index;
			}
		}
		return null;
	}

	/** Begins drawing a box or arrow on the paused video frame, or selects an existing mark. */
	pressFrame(point: Position, slop = 0.03): void {
		if (this.target.kind !== "video") {
			return;
		}
		const hit = this.markAtFrame(point, slop);
		if (hit !== null) {
			this.set({ selected: hit, draft: null, playing: false });
			return;
		}
		if (this.tool === "range") {
			return;
		}
		const clamped = clampUnit(point);
		this.set({
			playing: false,
			selected: null,
			draft: {
				id: uuids.next(),
				kind: "video",
				shape: this.tool === "box" ? "box" : "arrow",
				time: this.currentTime,
				from: clamped,
				to: clamped,
				note: "",
			},
		});
	}

	moveFrame(point: Position): void {
		if (this.draft === null || this.draft.from === undefined) {
			return;
		}
		this.set({
			draft: { ...this.draft, to: clampUnit(point) },
		});
	}

	/** Finishes a frame drag and returns the newly added mark index, or `null` if none was added. */
	releaseFrame(): number | null {
		const draft = this.draft;
		if (draft === null || draft.from === undefined || draft.to === undefined) {
			return null;
		}
		const far = distance(draft.from, draft.to);
		const mark: MediaMark =
			far < 0.02 ? { ...draft, shape: "pin", to: draft.from } : draft;
		const nextIndex = this.marks.length;
		this.set({
			marks: [...this.marks, mark],
			selected: nextIndex,
			draft: null,
		});
		return nextIndex;
	}

	/** Starts a point or range on the video timeline or an audio stem row, or seeks when not in range/point mode. */
	pressTimeline(time: number, stem?: MediaStem): number | null {
		const clamped = this.clampTime(time);
		if (this.tool === "point" && this.target.kind === "audio") {
			const mark: MediaMark = {
				id: uuids.next(),
				kind: "audio",
				shape: "point",
				time: clamped,
				stem: this.hasNamedStems ? stem?.label : undefined,
				stemId: stem?.id,
				note: "",
			};
			const nextIndex = this.marks.length;
			this.set({
				playing: false,
				currentTime: clamped,
				marks: [...this.marks, mark],
				selected: nextIndex,
				draft: null,
			});
			return nextIndex;
		}
		if (this.tool === "range") {
			this.set({
				playing: false,
				currentTime: clamped,
				selected: null,
				draft: {
					id: uuids.next(),
					kind: this.target.kind,
					shape: "range",
					time: clamped,
					end: clamped,
					stem: this.hasNamedStems ? stem?.label : undefined,
					stemId: stem?.id,
					note: "",
				},
			});
			return null;
		}
		this.set({ currentTime: clamped });
		return null;
	}

	moveTimeline(time: number): void {
		const clamped = this.clampTime(time);
		if (this.draft !== null && this.draft.shape === "range") {
			this.set({
				currentTime: clamped,
				draft: { ...this.draft, end: clamped },
			});
			return;
		}
		this.set({ currentTime: clamped });
	}

	/** Finishes a timeline drag and returns the newly added mark index, or `null`. */
	releaseTimeline(): number | null {
		const draft = this.draft;
		if (draft === null || draft.shape !== "range") {
			return null;
		}
		const rawEnd = draft.end ?? draft.time;
		const start = Math.min(draft.time, rawEnd);
		const end = Math.max(draft.time, rawEnd);
		const mark: MediaMark =
			end - start < 0.25
				? {
						id: draft.id,
						kind: draft.kind,
						shape: "point",
						time: start,
						stem: draft.stem,
						stemId: draft.stemId,
						note: "",
					}
				: {
						...draft,
						time: start,
						end,
					};
		const nextIndex = this.marks.length;
		this.set({
			marks: [...this.marks, mark],
			selected: nextIndex,
			draft: null,
		});
		return nextIndex;
	}

	select(at: number | null): void {
		if (at === null) {
			this.set({ selected: null });
			return;
		}
		const mark = this.marks[at];
		if (mark === undefined) {
			return;
		}
		this.set({
			selected: at,
			currentTime: this.clampTime(mark.time),
			playing: false,
		});
	}

	write(at: number, note: string): void {
		this.set({
			marks: this.marks.map((mark, idx) =>
				idx === at ? { ...mark, note } : mark,
			),
		});
	}

	/** Adjusts the start or end timestamp of range mark `at`, keeping at least a 0.25s span. */
	resizeRange(at: number, edge: "start" | "end", time: number): void {
		const mark = this.marks[at];
		if (
			mark === undefined ||
			mark.shape !== "range" ||
			mark.end === undefined
		) {
			return;
		}
		const clamped = this.clampTime(time);
		const minSpan = 0.25;
		const start = Math.min(mark.time, mark.end);
		const end = Math.max(mark.time, mark.end);
		const nextStart =
			edge === "start" ? Math.min(clamped, Math.max(0, end - minSpan)) : start;
		const nextEnd =
			edge === "end"
				? Math.max(
						clamped,
						this.duration > 0
							? Math.min(this.duration, start + minSpan)
							: start + minSpan,
					)
				: end;
		if (nextStart === mark.time && nextEnd === mark.end) {
			return;
		}
		this.set({
			currentTime: edge === "start" ? nextStart : nextEnd,
			marks: this.marks.map((each, idx) =>
				idx === at ? { ...each, time: nextStart, end: nextEnd } : each,
			),
		});
	}

	setFrame(at: number, file: File, thumbnailUrl: string): void {
		this.set({
			marks: this.marks.map((mark, idx) =>
				idx === at ? { ...mark, frameFile: file, thumbnailUrl } : mark,
			),
		});
	}

	remove(at: number): void {
		const next = this.marks.filter((_, idx) => idx !== at);
		const selected =
			this.selected === null
				? null
				: this.selected === at
					? next.length > 0
						? Math.min(at, next.length - 1)
						: null
					: this.selected > at
						? this.selected - 1
						: this.selected;
		this.set({ marks: next, selected });
	}

	undo(): void {
		if (this.marks.length > 0) {
			this.remove(this.marks.length - 1);
		}
	}

	clear(): void {
		this.set({ marks: [], selected: null, draft: null });
	}

	/** Converts all marks into pending composer notes. */
	toPendingNotes(): PendingMediaNote[] {
		return this.marks.map((mark) => ({
			id: mark.id,
			mediaKind: mark.kind,
			title: this.target.title,
			version: this.target.version,
			time: mark.time,
			end: mark.end,
			stem: mark.stem,
			note: mark.note,
			frameFile: mark.frameFile,
			thumbnailUrl: mark.thumbnailUrl,
			target: this.target,
			mark,
		}));
	}

	private clampTime(time: number): number {
		if (!Number.isFinite(time) || time < 0) {
			return 0;
		}
		return this.duration > 0 ? Math.min(time, this.duration) : time;
	}

	private set(
		next: Partial<
			Pick<
				MediaAnnotation,
				| "tool"
				| "marks"
				| "selected"
				| "draft"
				| "currentTime"
				| "duration"
				| "playing"
			>
		>,
	): void {
		Object.assign(this, next);
		this.dispatcher.dispatch("changed");
	}
}

/** One audio stem row shown in the audio annotator. */
export interface MediaStem {
	id: string;
	label: string;
	url: string;
	/** Optional precomputed normalized waveform peaks `[0..1]`. */
	peaks?: readonly number[];
}

/** A video or audio asset opened in the media annotator. */
export interface MediaTarget {
	kind: MediaKind;
	title: string;
	/** Optional version label (for example `"v3"`). */
	version?: string;
	/** Primary media URL (video file or single audio file). */
	url: string;
	/** Optional audio stems; when omitted for audio, a single row is shown for `url`. */
	stems?: readonly MediaStem[];
	/** Optional known duration in seconds before metadata loads. */
	duration?: number;
}

/** One mark pinned to a video frame, timeline moment, or audio stem. */
export interface MediaMark {
	id: string;
	kind: MediaKind;
	shape: "box" | "arrow" | "pin" | "point" | "range";
	/** Timestamp in seconds (for a range, its start). */
	time: number;
	/** End timestamp in seconds when `shape === "range"`. */
	end?: number;
	/** Stem label when placed on an audio stem row. */
	stem?: string;
	/** Stem id when placed on an audio stem row. */
	stemId?: string;
	/** Normalized `[0..1]` start point on the video frame for spatial marks. */
	from?: Position;
	/** Normalized `[0..1]` end point on the video frame for spatial marks. */
	to?: Position;
	note: string;
	/** Captured PNG of the paused video frame with the mark drawn in. */
	frameFile?: File;
	/** Data or object URL of the frame thumbnail for the composer chip. */
	thumbnailUrl?: string;
}

/** A committed media annotation note waiting in the composer. */
export interface PendingMediaNote {
	id: string;
	mediaKind: MediaKind;
	title: string;
	version?: string;
	time: number;
	end?: number;
	stem?: string;
	note: string;
	/** Captured PNG of the marked video frame, attached when the message sends. */
	frameFile?: File;
	/** Preview thumbnail URL rendered in the composer chip popover. */
	thumbnailUrl?: string;
	/** Source media target so the composer chip popover can view or re-edit marks. */
	target?: MediaTarget;
	/** Original mark geometry/metadata so re-opening the annotator preserves marks. */
	mark?: MediaMark;
	/**
	 * When set, these notes belong to a composer file attachment rather than a
	 * standalone `[Video N]` / `[Audio N]` chip.
	 */
	attachmentFile?: File;
}

/** One annotated video or audio asset represented by a single inline composer chip. */
export interface MediaMarkupGroup {
	/** Stable key grouping notes that belong to the same media asset. */
	groupKey: string;
	kind: MediaKind;
	/** 1-based place among standalone pending markups of `kind` (`Video 1`, `Audio 1`). */
	at: number;
	/** Display title (including version when present). */
	title: string;
	/** Underlying target for View and Edit marks. */
	target: MediaTarget;
	/** First captured frame thumbnail URL, if any. */
	thumbnailUrl?: string;
	/** Notes belonging to this asset, in order. */
	notes: PendingMediaNote[];
	/** Reconstructed marks for re-opening the annotator. */
	marks: MediaMark[];
}

/** Stable grouping key for a pending media note's underlying asset. */
export function mediaGroupKey(
	note: Pick<PendingMediaNote, "mediaKind" | "title" | "version" | "target">,
): string {
	return (
		note.target?.url ??
		`${note.mediaKind}\0${note.title}\0${note.version ?? ""}`
	);
}

/** Reconstructs a `MediaMark` from a `PendingMediaNote` so it can be re-edited. */
export function markOfPendingNote(note: PendingMediaNote): MediaMark {
	if (note.mark !== undefined) {
		return note.mark;
	}
	return {
		id: note.id,
		kind: note.mediaKind,
		shape: note.end !== undefined ? "range" : "point",
		time: note.time,
		end: note.end,
		stem: note.stem,
		note: note.note,
		frameFile: note.frameFile,
		thumbnailUrl: note.thumbnailUrl,
	};
}

/**
 * Groups standalone pending notes (not tied to an attached composer file) into
 * ordered per-asset groups numbered separately for video (`Video 1`, ...) and
 * audio (`Audio 1`, ...).
 */
export function groupPendingMediaNotes(
	notes: readonly PendingMediaNote[],
): MediaMarkupGroup[] {
	const groups: MediaMarkupGroup[] = [];
	const byKey = new Map<string, MediaMarkupGroup>();
	const counts: Record<MediaKind, number> = { video: 0, audio: 0 };

	for (const note of notes) {
		if (note.attachmentFile !== undefined) {
			continue;
		}
		const groupKey = mediaGroupKey(note);
		let group = byKey.get(groupKey);
		if (group === undefined) {
			counts[note.mediaKind] += 1;
			const target: MediaTarget = note.target ?? {
				kind: note.mediaKind,
				title: note.title,
				version: note.version,
				url: "",
			};
			group = {
				groupKey,
				kind: note.mediaKind,
				at: counts[note.mediaKind],
				title: note.version ? `${note.title} · ${note.version}` : note.title,
				target,
				thumbnailUrl: note.thumbnailUrl,
				notes: [],
				marks: [],
			};
			byKey.set(groupKey, group);
			groups.push(group);
		}
		if (group.thumbnailUrl === undefined && note.thumbnailUrl !== undefined) {
			group.thumbnailUrl = note.thumbnailUrl;
		}
		group.notes.push(note);
		group.marks.push(markOfPendingNote(note));
	}
	return groups;
}

/** Formats seconds as `m:ss` (for example `0:12`, `1:05`). */
export function formatMediaTime(seconds: number): string {
	const clamped = Math.max(
		0,
		Number.isFinite(seconds) ? Math.floor(seconds) : 0,
	);
	const mins = Math.floor(clamped / 60);
	const secs = clamped % 60;
	return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/** Formats seconds with tenths as `m:ss.d` (for example `0:12.4`, `1:05.0`). */
export function formatMediaTimePrecise(seconds: number): string {
	const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
	const tenthsTotal = Math.round(clamped * 10);
	const mins = Math.floor(tenthsTotal / 600);
	const secs = Math.floor((tenthsTotal % 600) / 10);
	const tenths = tenthsTotal % 10;
	return `${mins}:${secs.toString().padStart(2, "0")}.${tenths}`;
}

/** Formats a single timestamp or a start-to-end range for chips and notes. */
export function formatMediaRange(time: number, end?: number): string {
	if (end !== undefined && Math.abs(end - time) >= 0.5) {
		const start = Math.min(time, end);
		const stop = Math.max(time, end);
		return `${formatMediaTime(start)}\u2013${formatMediaTime(stop)}`;
	}
	return formatMediaTime(time);
}

/** Formats the compact metadata shown on a composer note chip (for example `v3 · 0:12`). */
export function formatNoteChipMeta(
	note: Pick<PendingMediaNote, "version" | "stem" | "time" | "end">,
): string {
	const range = formatMediaRange(note.time, note.end);
	const where = note.stem ? `${note.stem} ${range}` : range;
	return note.version ? `${note.version} · ${where}` : where;
}

/**
 * Formats pending media notes for the message sent to the agent and collects
 * any captured video frame PNG files to attach alongside the message.
 * When `chipLabels` maps a note's `mediaGroupKey` to its inline chip name
 * (for example `"Video 1"`), the heading includes `[Video 1]` so prose
 * references match the notes unambiguously.
 */
export function formatMediaNotesForMessage(
	notes: readonly PendingMediaNote[],
	startImageIndex = 0,
	chipLabels?: ReadonlyMap<string, string>,
): { text: string; files: File[] } {
	if (notes.length === 0) {
		return { text: "", files: [] };
	}
	const files: File[] = [];
	const groups: { header: string; lines: string[] }[] = [];
	const byKey = new Map<string, { header: string; lines: string[] }>();

	for (const note of notes) {
		const key = `${note.title}\0${note.version ?? ""}`;
		let group = byKey.get(key);
		if (group === undefined) {
			const chip = chipLabels?.get(mediaGroupKey(note));
			const label = note.version
				? `${note.title} (${note.version})`
				: note.title;
			const heading =
				chip !== undefined
					? `Notes on [${chip}] (${label}):`
					: `Notes on ${label}:`;
			group = { header: heading, lines: [] };
			byKey.set(key, group);
			groups.push(group);
		}
		const range = formatMediaRange(note.time, note.end);
		const location = note.stem ? `${note.stem} ${range}` : range;
		let frameRef = "";
		if (note.frameFile !== undefined) {
			const imageName = attachmentName("image", startImageIndex + files.length);
			files.push(note.frameFile);
			frameRef = ` [${imageName}]`;
		}
		const body = note.note.trim() || "(no note)";
		group.lines.push(
			`${group.lines.length + 1}. [${location}]${frameRef} ${body}`,
		);
	}

	return {
		text: groups
			.map((group) => `${group.header}\n${group.lines.join("\n")}`)
			.join("\n\n"),
		files,
	};
}

/** Anchor point in normalized `[0..1]` video frame coordinates where a mark's numbered badge sits. */
export function frameAnchor(mark: MediaMark): Position {
	const from = mark.from ?? Position.origin();
	const to = mark.to ?? from;
	if (mark.shape === "box") {
		return new Position(Math.min(from.x, to.x), Math.min(from.y, to.y));
	}
	return from;
}

function frameSegments(mark: MediaMark): [Position, Position][] {
	const from = mark.from ?? Position.origin();
	const to = mark.to ?? from;
	if (mark.shape !== "box") {
		return [[from, to]];
	}
	const corners = [
		from,
		new Position(to.x, from.y),
		to,
		new Position(from.x, to.y),
	];
	return corners.map((corner, idx) => [
		corner,
		corners[(idx + 1) % 4] as Position,
	]);
}

function clampUnit(point: Position): Position {
	return new Position(
		Math.min(1, Math.max(0, point.x)),
		Math.min(1, Math.max(0, point.y)),
	);
}

function stemLabelFromTitle(title: string): string {
	const stripped = title.replace(/\.[^.]+$/, "").trim();
	return stripped || "Audio";
}
