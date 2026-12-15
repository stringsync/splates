import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Position } from "core/geometry";
import { useReactive } from "core/react";
import {
	PauseIcon,
	PlayIcon,
	RepeatIcon,
	SkipBackIcon,
	SkipForwardIcon,
	Trash2Icon,
	Undo2Icon,
} from "lucide-react";
import {
	type JSX,
	type KeyboardEvent,
	type PointerEvent,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";
import { Button } from "#web/components/ui/button.tsx";
import { cn } from "#web/lib/utils.ts";
import { useAnnotatePopupStyle } from "./annotate-board";
import { AUDIO_TOOLS, VIDEO_TOOLS } from "./annotate-tools";
import {
	LIGHTBOX_ACTION,
	LIGHTBOX_POPUP_CLASS,
	LightboxHeader,
	useNarrow,
} from "./lightbox-shell";
import { AudioStage } from "./media-annotate-audio";
import {
	formatMediaRange,
	formatMediaTime,
	formatMediaTimePrecise,
	type MediaAnnotation,
	type MediaMark,
	type PendingMediaNote,
} from "./media-annotation";
import { captureVideoFrame, drawVideoMarks } from "./media-annotation-painter";

/** One frame step at standard 30fps for `-1f` / `+1f` video nudging. */
const FRAME_STEP_SECONDS = 1 / 30;

/** Full-screen dark lightbox popup for annotating video and audio media. */
export function MediaAnnotateBoard({
	annotation,
	onCommit,
	onCancel,
	finalFocus,
}: {
	annotation: MediaAnnotation;
	onCommit: (notes: PendingMediaNote[]) => void;
	onCancel: () => void;
	finalFocus: RefObject<HTMLElement | null> | undefined;
}): JSX.Element {
	const popup = useRef<HTMLDivElement>(null);
	const style = useAnnotatePopupStyle();
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const audioRefs = useRef<Map<string, HTMLAudioElement>>(new Map());

	const togglePlayback = () =>
		toggleMediaPlayback(annotation, videoRef, audioRefs);

	const onKeyDown = (event: KeyboardEvent) =>
		handleMediaAnnotateKeyDown(event, annotation, togglePlayback);

	return (
		<DialogPrimitive.Popup
			data-slot="media-annotate"
			ref={popup}
			initialFocus={popup}
			finalFocus={finalFocus}
			onKeyDown={onKeyDown}
			style={style}
			className={cn(LIGHTBOX_POPUP_CLASS, "bg-[#0d0d10] sm:bg-[#0d0d10]")}
		>
			<MediaAnnotateContent
				annotation={annotation}
				videoRef={videoRef}
				audioRefs={audioRefs}
				onTogglePlayback={togglePlayback}
				onCommit={onCommit}
				onCancel={onCancel}
			/>
		</DialogPrimitive.Popup>
	);
}

/** Toggles playback on the video or audio elements bound to `annotation`. */
export function toggleMediaPlayback(
	annotation: MediaAnnotation,
	videoRef: RefObject<HTMLVideoElement | null>,
	audioRefs: RefObject<Map<string, HTMLAudioElement>>,
): void {
	if (annotation.target.kind === "video") {
		const el = videoRef.current;
		if (el === null) {
			return;
		}
		if (el.paused) {
			void el.play().catch(() => {});
			annotation.setPlaying(true);
		} else {
			el.pause();
			annotation.setPlaying(false);
		}
		return;
	}
	const elements = [...audioRefs.current.values()];
	if (elements.length === 0) {
		return;
	}
	if (annotation.playing) {
		for (const el of elements) {
			el.pause();
		}
		annotation.setPlaying(false);
	} else {
		for (const el of elements) {
			el.currentTime = annotation.currentTime;
			void el.play().catch(() => {});
		}
		annotation.setPlaying(true);
	}
}

/** Keyboard shortcut handler for `annotation` inside a media annotator popup. */
export function handleMediaAnnotateKeyDown(
	event: KeyboardEvent,
	annotation: MediaAnnotation,
	onTogglePlayback: () => void,
): void {
	if (
		event.target instanceof HTMLElement &&
		event.target.closest("input, textarea, select, [contenteditable]") !== null
	) {
		return;
	}
	const tools = annotation.target.kind === "video" ? VIDEO_TOOLS : AUDIO_TOOLS;
	const picked = tools.find((each) => each.key === event.key.toLowerCase());
	if (event.key === " ") {
		event.preventDefault();
		onTogglePlayback();
	} else if ((event.metaKey || event.ctrlKey) && event.key === "z") {
		event.preventDefault();
		annotation.undo();
	} else if (
		picked !== undefined &&
		!(event.metaKey || event.ctrlKey || event.altKey)
	) {
		event.preventDefault();
		annotation.use(picked.tool);
	} else if (
		(event.key === "Backspace" || event.key === "Delete") &&
		annotation.selected !== null
	) {
		event.preventDefault();
		annotation.remove(annotation.selected);
	}
}

/** Main body of the video/audio annotator: unified header, media stage + transport, and bottom note bar. */
export function MediaAnnotateContent({
	annotation,
	videoRef,
	audioRefs,
	onTogglePlayback,
	onCommit,
	onCancel,
}: {
	annotation: MediaAnnotation;
	videoRef: RefObject<HTMLVideoElement | null>;
	audioRefs: RefObject<Map<string, HTMLAudioElement>>;
	onTogglePlayback: () => void;
	onCommit: (notes: PendingMediaNote[]) => void;
	onCancel: () => void;
}): JSX.Element {
	const narrow = useNarrow();
	const noteInput = useRef<HTMLInputElement>(null);
	const hadInitialMarks = useRef(annotation.marks.length > 0);
	const [looping, setLooping] = useState(false);
	const { marks, tool, selected, draft, currentTime, duration, playing } =
		useReactive(
			annotation,
			(each) => ({
				marks: each.marks,
				tool: each.tool,
				selected: each.selected,
				draft: each.draft,
				currentTime: each.currentTime,
				duration: each.duration,
				playing: each.playing,
			}),
			["changed"],
		);

	const selectedMark = selected !== null ? marks[selected] : undefined;
	const selectedRange =
		selectedMark !== undefined &&
		selectedMark.shape === "range" &&
		selectedMark.end !== undefined
			? {
					start: Math.min(selectedMark.time, selectedMark.end),
					end: Math.max(selectedMark.time, selectedMark.end),
					index: selected as number,
				}
			: null;

	// Disable looping automatically when no range mark is selected.
	useEffect(() => {
		if (selectedRange === null && looping) {
			setLooping(false);
		}
	}, [selectedRange, looping]);

	const tools = annotation.target.kind === "video" ? VIDEO_TOOLS : AUDIO_TOOLS;
	const heading = annotation.target.version
		? `${annotation.target.title} · ${annotation.target.version}`
		: annotation.target.title;

	const syncMediaTime = (time: number) => {
		annotation.seek(time);
		const clamped = annotation.currentTime;
		if (annotation.target.kind === "video") {
			const el = videoRef.current;
			if (el !== null && Math.abs(el.currentTime - clamped) > 0.01) {
				el.currentTime = clamped;
			}
		} else {
			for (const el of audioRefs.current.values()) {
				if (Math.abs(el.currentTime - clamped) > 0.01) {
					el.currentTime = clamped;
				}
			}
		}
	};

	const pauseMedia = () => {
		if (annotation.target.kind === "video") {
			videoRef.current?.pause();
		} else {
			for (const el of audioRefs.current.values()) {
				el.pause();
			}
		}
		annotation.setPlaying(false);
	};

	const nudge = (deltaSeconds: number) => {
		pauseMedia();
		syncMediaTime(annotation.currentTime + deltaSeconds);
	};

	const toggleLoop = () => {
		if (selectedRange === null) {
			return;
		}
		const next = !looping;
		setLooping(next);
		if (next) {
			if (
				annotation.currentTime < selectedRange.start ||
				annotation.currentTime >= selectedRange.end
			) {
				syncMediaTime(selectedRange.start);
			}
			if (!annotation.playing) {
				onTogglePlayback();
			}
		}
	};

	// Keep playback inside the selected range when Loop is active.
	useEffect(() => {
		if (!looping || !playing || selectedRange === null) {
			return;
		}
		if (currentTime >= selectedRange.end) {
			syncMediaTime(selectedRange.start);
		}
	});

	const selectMark = (index: number) => {
		pauseMedia();
		annotation.select(index);
		const mark = annotation.marks[index];
		if (mark !== undefined) {
			syncMediaTime(mark.time);
		}
	};

	const captureMarkFrame = async (index: number) => {
		if (annotation.target.kind !== "video") {
			return;
		}
		const mark = annotation.marks[index];
		if (mark === undefined) {
			return;
		}
		const captured = await captureVideoFrame(videoRef.current, mark, index + 1);
		if (captured !== null) {
			annotation.setFrame(index, captured.file, captured.thumbnailUrl);
		}
	};

	const commit = async () => {
		if (annotation.target.kind === "video") {
			// Ensure every video mark has a frame snapshot when video pixels are available.
			for (let i = 0; i < annotation.marks.length; i++) {
				const mark = annotation.marks[i];
				if (mark !== undefined && mark.frameFile === undefined) {
					const captured = await captureVideoFrame(
						videoRef.current,
						mark,
						i + 1,
					);
					if (captured !== null) {
						annotation.setFrame(i, captured.file, captured.thumbnailUrl);
					}
				}
			}
		}
		onCommit(annotation.toPendingNotes());
	};

	const toolPill = (
		<fieldset
			aria-label="Annotation tools"
			className="flex items-center rounded-full bg-[#1e1e24] p-1"
		>
			{tools.map((each) => {
				const active = tool === each.tool;
				return (
					<button
						key={each.tool}
						type="button"
						aria-pressed={active}
						aria-keyshortcuts={each.key.toUpperCase()}
						onClick={() => annotation.use(each.tool)}
						className={cn(
							"rounded-full px-3.5 py-1 font-medium text-xs transition-colors sm:text-sm",
							active ? "bg-white text-black" : "text-white/75 hover:text-white",
						)}
					>
						{each.label}
					</button>
				);
			})}
		</fieldset>
	);

	return (
		<>
			<DialogPrimitive.Title className="sr-only">
				Annotate {heading}
			</DialogPrimitive.Title>
			<LightboxHeader
				title={heading}
				center={!narrow ? toolPill : undefined}
				actions={
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label="Undo"
						title="Undo"
						disabled={marks.length === 0}
						onClick={() => annotation.undo()}
						className={cn(LIGHTBOX_ACTION, "disabled:opacity-35")}
					>
						<Undo2Icon />
					</Button>
				}
				onClose={onCancel}
			/>
			{narrow && (
				<div className="flex shrink-0 items-center justify-center pt-2 pb-1">
					{toolPill}
				</div>
			)}

			{annotation.target.kind === "video" ? (
				<VideoStage
					annotation={annotation}
					videoRef={videoRef}
					marks={marks}
					draft={draft}
					selected={selected}
					selectedRange={selectedRange}
					currentTime={currentTime}
					duration={duration}
					playing={playing}
					looping={looping}
					narrow={narrow}
					onTogglePlayback={onTogglePlayback}
					onToggleLoop={toggleLoop}
					onNudgeFrame={(frames) => nudge(frames * FRAME_STEP_SECONDS)}
					onSeek={syncMediaTime}
					onPause={pauseMedia}
					onSelectMark={selectMark}
					onMarkCreated={(index) => {
						void captureMarkFrame(index);
						if (!narrow) {
							noteInput.current?.focus();
						}
					}}
				/>
			) : (
				<AudioStage
					annotation={annotation}
					audioRefs={audioRefs}
					marks={marks}
					draft={draft}
					selected={selected}
					selectedRange={selectedRange}
					currentTime={currentTime}
					duration={duration}
					playing={playing}
					looping={looping}
					narrow={narrow}
					onTogglePlayback={onTogglePlayback}
					onToggleLoop={toggleLoop}
					onNudgeSeconds={nudge}
					onSeek={syncMediaTime}
					onPause={pauseMedia}
					onSelectMark={selectMark}
					onMarkCreated={() => {
						if (!narrow) {
							noteInput.current?.focus();
						}
					}}
				/>
			)}

			<MediaNoteBar
				annotation={annotation}
				marks={marks}
				selected={selected}
				narrow={narrow}
				allowEmptyCommit={hadInitialMarks.current}
				inputRef={noteInput}
				onSelectMark={selectMark}
				onCommit={() => void commit()}
			/>
		</>
	);
}

/** Video player with synchronized pink markup canvas, desktop note callout, transport bar, and timeline strip. */
function VideoStage({
	annotation,
	videoRef,
	marks,
	draft,
	selected,
	selectedRange,
	currentTime,
	duration,
	playing,
	looping,
	narrow,
	onTogglePlayback,
	onToggleLoop,
	onNudgeFrame,
	onSeek,
	onPause,
	onSelectMark,
	onMarkCreated,
}: {
	annotation: MediaAnnotation;
	videoRef: RefObject<HTMLVideoElement | null>;
	marks: readonly MediaMark[];
	draft: MediaMark | null;
	selected: number | null;
	selectedRange: { start: number; end: number; index: number } | null;
	currentTime: number;
	duration: number;
	playing: boolean;
	looping: boolean;
	narrow: boolean;
	onTogglePlayback: () => void;
	onToggleLoop: () => void;
	onNudgeFrame: (frames: number) => void;
	onSeek: (time: number) => void;
	onPause: () => void;
	onSelectMark: (index: number) => void;
	onMarkCreated: (index: number) => void;
}): JSX.Element {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const frameRef = useRef<HTMLDivElement>(null);
	const [boxSize, setBoxSize] = useState({ width: 0, height: 0 });
	const visible = annotation.visibleFrameMarks();

	useEffect(() => {
		const el = frameRef.current;
		if (el === null) {
			return;
		}
		const measure = () => {
			setBoxSize({ width: el.clientWidth, height: el.clientHeight });
		};
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		measure();
		return () => observer.disconnect();
	}, []);

	// Redraw overlay canvas whenever visible marks, draft, selection, or size changes.
	// biome-ignore lint/correctness/useExhaustiveDependencies: visible derives from marks/currentTime/selected
	useEffect(() => {
		const canvas = canvasRef.current;
		if (canvas === null || boxSize.width <= 0 || boxSize.height <= 0) {
			return;
		}
		const dpr = window.devicePixelRatio || 1;
		canvas.width = Math.round(boxSize.width * dpr);
		canvas.height = Math.round(boxSize.height * dpr);
		const ctx = canvas.getContext("2d");
		if (ctx === null) {
			return;
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, boxSize.width, boxSize.height);
		drawVideoMarks(
			ctx,
			boxSize.width,
			boxSize.height,
			visible,
			draft,
			selected,
		);
	}, [boxSize, marks, draft, selected, currentTime]);

	const pointOf = (event: PointerEvent<HTMLCanvasElement>): Position => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) {
			return Position.origin();
		}
		return new Position(
			(event.clientX - rect.left) / rect.width,
			(event.clientY - rect.top) / rect.height,
		);
	};

	const selectedMark = selected !== null ? marks[selected] : undefined;
	const selectedFrom = selectedMark?.from;
	const selectedTo = selectedMark?.to;
	const callout =
		!narrow &&
		selectedMark !== undefined &&
		selectedFrom !== undefined &&
		selectedTo !== undefined &&
		selectedMark.note.trim() !== ""
			? (() => {
					const rightEdge = Math.max(selectedFrom.x, selectedTo.x);
					const leftEdge = Math.min(selectedFrom.x, selectedTo.x);
					const flipLeft = rightEdge > 0.62;
					return {
						flipLeft,
						style: flipLeft
							? {
									right: `${Math.min(100, Math.max(0, (1 - leftEdge) * 100 + 3))}%`,
									top: `${((selectedFrom.y + selectedTo.y) / 2) * 100}%`,
								}
							: {
									left: `${Math.min(100, rightEdge * 100 + 3)}%`,
									top: `${((selectedFrom.y + selectedTo.y) / 2) * 100}%`,
								},
					};
				})()
			: null;

	return (
		<div className="flex min-h-0 flex-1 flex-col items-center justify-between gap-2.5 overflow-hidden px-4 pt-1 pb-3 sm:px-6 sm:pb-4">
			<div className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden">
				<div
					ref={frameRef}
					className="relative flex max-h-full max-w-full items-center justify-center"
				>
					{/* biome-ignore lint/a11y/useMediaCaption: annotated user/agent recordings have no caption track */}
					<video
						ref={videoRef}
						src={annotation.target.url}
						playsInline
						preload="metadata"
						onLoadedMetadata={(event) => {
							const dur = event.currentTarget.duration;
							if (Number.isFinite(dur) && dur > 0) {
								annotation.setDuration(dur);
							}
						}}
						onTimeUpdate={(event) => {
							annotation.seek(event.currentTarget.currentTime);
						}}
						onPlay={() => annotation.setPlaying(true)}
						onPause={() => annotation.setPlaying(false)}
						className="block max-h-[calc(100dvh-340px)] max-w-full rounded-xl bg-[#18171d] object-contain sm:max-h-[calc(100dvh-280px)]"
					/>
					<canvas
						ref={canvasRef}
						aria-label={`${annotation.target.title} frame canvas`}
						onPointerDown={(event) => {
							if (event.button !== 0) {
								return;
							}
							const pt = pointOf(event);
							if (annotation.tool === "range") {
								const hit = annotation.markAtFrame(pt);
								if (hit !== null) {
									onSelectMark(hit);
								} else {
									onTogglePlayback();
								}
								return;
							}
							onPause();
							event.currentTarget.setPointerCapture(event.pointerId);
							annotation.pressFrame(pt);
						}}
						onPointerMove={(event) => {
							annotation.moveFrame(pointOf(event));
						}}
						onPointerUp={() => {
							const created = annotation.releaseFrame();
							if (created !== null) {
								onMarkCreated(created);
							}
						}}
						onPointerCancel={() => {
							annotation.releaseFrame();
						}}
						className={cn(
							"absolute inset-0 size-full touch-none rounded-xl",
							annotation.tool === "range"
								? "cursor-pointer"
								: "cursor-crosshair",
						)}
					/>
					{callout !== null && selectedMark !== undefined && (
						<div
							data-slot="frame-callout"
							data-side={callout.flipLeft ? "left" : "right"}
							style={callout.style}
							className="-translate-y-1/2 pointer-events-none absolute z-10 max-w-60 whitespace-nowrap rounded-xl border border-white/15 bg-[#1b1b20]/95 px-3 py-1.5 text-white text-xs shadow-lg"
						>
							{selectedMark.note}
						</div>
					)}
				</div>
			</div>

			<div className="flex w-full max-w-[780px] shrink-0 flex-col gap-2">
				<div
					data-slot="video-transport"
					className="flex items-center gap-2 text-xs"
				>
					<button
						type="button"
						aria-label={playing ? "Pause" : "Play"}
						onClick={onTogglePlayback}
						className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-black transition-opacity hover:opacity-90"
					>
						{playing ? (
							<PauseIcon className="size-3.5 fill-current" />
						) : (
							<PlayIcon className="ml-0.5 size-3.5 fill-current" />
						)}
					</button>
					<button
						type="button"
						aria-label="Step back 1 frame"
						onClick={() => onNudgeFrame(-1)}
						className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-white/12 bg-white/6 px-2 font-medium text-white/85 tabular-nums transition-colors hover:bg-white/12 hover:text-white"
					>
						{!narrow && <SkipBackIcon className="size-3" />}
						<span>-1f</span>
					</button>
					<button
						type="button"
						aria-label="Step forward 1 frame"
						onClick={() => onNudgeFrame(1)}
						className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-white/12 bg-white/6 px-2 font-medium text-white/85 tabular-nums transition-colors hover:bg-white/12 hover:text-white"
					>
						<span>+1f</span>
						{!narrow && <SkipForwardIcon className="size-3" />}
					</button>
					<span className="ml-1 text-white/65 tabular-nums">
						<span className="text-white">
							{formatMediaTimePrecise(currentTime)}
						</span>
						{" / "}
						{formatMediaTime(duration)}
					</span>
					{selectedRange !== null && (
						<button
							type="button"
							aria-pressed={looping}
							onClick={onToggleLoop}
							className={cn(
								"ml-auto inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 font-medium text-xs transition-colors",
								looping
									? "border-[#ff1f8f] bg-[#ff1f8f]/20 text-white"
									: "border-[#ff1f8f]/45 bg-[#ff1f8f]/10 text-white/85 hover:bg-[#ff1f8f]/18 hover:text-white",
							)}
						>
							<RepeatIcon className="size-3" />
							<span>
								{narrow
									? "Loop"
									: `Loop ${formatMediaRange(selectedRange.start, selectedRange.end)}`}
							</span>
						</button>
					)}
				</div>

				<VideoTimeline
					annotation={annotation}
					marks={marks}
					draft={draft}
					selected={selected}
					currentTime={currentTime}
					duration={duration}
					onSeek={onSeek}
					onPause={onPause}
					onSelectMark={onSelectMark}
					onMarkCreated={onMarkCreated}
				/>
			</div>
		</div>
	);
}

/** Video timeline scrubber with segment ticks, bottom-anchored playhead scrub cap, pink pins, and draggable range edge handles. */
function VideoTimeline({
	annotation,
	marks,
	draft,
	selected,
	currentTime,
	duration,
	onSeek,
	onPause,
	onSelectMark,
	onMarkCreated,
}: {
	annotation: MediaAnnotation;
	marks: readonly MediaMark[];
	draft: MediaMark | null;
	selected: number | null;
	currentTime: number;
	duration: number;
	onSeek: (time: number) => void;
	onPause: () => void;
	onSelectMark: (index: number) => void;
	onMarkCreated: (index: number) => void;
}): JSX.Element {
	const trackRef = useRef<HTMLDivElement>(null);
	const draggingPlayhead = useRef(false);
	const resizing = useRef<{ index: number; edge: "start" | "end" } | null>(
		null,
	);
	const safeDuration = duration > 0 ? duration : 1;
	const pct = (time: number) =>
		`${Math.min(100, Math.max(0, (time / safeDuration) * 100))}%`;

	const timeFromClientX = (clientX: number): number => {
		const rect = trackRef.current?.getBoundingClientRect();
		if (rect === undefined || rect.width <= 0) {
			return 0;
		}
		const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
		return ratio * safeDuration;
	};

	const segments = 14;

	return (
		<div className="w-full shrink-0 pt-2 pb-3">
			<div
				ref={trackRef}
				role="slider"
				tabIndex={0}
				aria-label="Video timeline"
				aria-valuemin={0}
				aria-valuemax={Math.round(duration)}
				aria-valuenow={Math.round(currentTime)}
				onPointerDown={(event) => {
					if (event.button !== 0) {
						return;
					}
					event.currentTarget.setPointerCapture(event.pointerId);
					const time = timeFromClientX(event.clientX);
					if (annotation.tool === "range") {
						onPause();
						annotation.pressTimeline(time);
					} else {
						onSeek(time);
					}
				}}
				onPointerMove={(event) => {
					if ((event.buttons & 1) === 0) {
						return;
					}
					const time = timeFromClientX(event.clientX);
					if (annotation.draft?.shape === "range") {
						annotation.moveTimeline(time);
					} else {
						onSeek(time);
					}
				}}
				onPointerUp={() => {
					const created = annotation.releaseTimeline();
					if (created !== null) {
						onMarkCreated(created);
					}
				}}
				onPointerCancel={() => {
					annotation.releaseTimeline();
				}}
				className="relative h-10 w-full cursor-pointer select-none touch-none rounded-lg bg-[#232128] ring-1 ring-white/8"
			>
				<div
					aria-hidden
					className="pointer-events-none absolute inset-0 flex overflow-hidden rounded-lg"
				>
					{Array.from({ length: segments }).map((_, i) => (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: static visual tick grid
							key={i}
							className="flex-1 border-white/6 border-r last:border-r-0"
						/>
					))}
				</div>

				{marks.map((mark, index) => {
					if (mark.shape !== "range" || mark.end === undefined) {
						return null;
					}
					const left = Math.min(mark.time, mark.end);
					const right = Math.max(mark.time, mark.end);
					const mid = (left + right) / 2;
					const leftPct = Math.min(
						100,
						Math.max(0, (left / safeDuration) * 100),
					);
					const rightPct = Math.min(
						100,
						Math.max(leftPct, (right / safeDuration) * 100),
					);
					const isSelected = index === selected;
					return (
						<div key={mark.id} className="contents">
							<div
								style={{
									left: `${leftPct}%`,
									width: `${Math.min(100 - leftPct, Math.max(0.8, rightPct - leftPct))}%`,
								}}
								className={cn(
									"pointer-events-none absolute inset-y-0 border-[#ff1f8f] border-x-2 bg-[#ff1f8f]/28",
									isSelected && "bg-[#ff1f8f]/38",
								)}
							/>
							{isSelected && (
								<>
									<div
										role="slider"
										tabIndex={0}
										aria-label={`Adjust start of note ${index + 1}`}
										aria-valuemin={0}
										aria-valuemax={Math.round(right)}
										aria-valuenow={Math.round(left)}
										style={{ left: pct(left) }}
										onPointerDown={(event) => {
											event.stopPropagation();
											if (event.button !== 0) {
												return;
											}
											onPause();
											resizing.current = { index, edge: "start" };
											event.currentTarget.setPointerCapture(event.pointerId);
										}}
										onPointerMove={(event) => {
											if (resizing.current === null) {
												return;
											}
											event.stopPropagation();
											const time = timeFromClientX(event.clientX);
											annotation.resizeRange(
												resizing.current.index,
												resizing.current.edge,
												time,
											);
										}}
										onPointerUp={(event) => {
											event.stopPropagation();
											resizing.current = null;
										}}
										onPointerCancel={() => {
											resizing.current = null;
										}}
										className="-translate-x-1/2 absolute inset-y-0 z-30 flex w-4 cursor-ew-resize items-center justify-center touch-none"
									>
										<span className="h-full w-1.5 rounded-full bg-[#ff1f8f] shadow-sm" />
									</div>
									<div
										role="slider"
										tabIndex={0}
										aria-label={`Adjust end of note ${index + 1}`}
										aria-valuemin={Math.round(left)}
										aria-valuemax={Math.round(duration)}
										aria-valuenow={Math.round(right)}
										style={{ left: pct(right) }}
										onPointerDown={(event) => {
											event.stopPropagation();
											if (event.button !== 0) {
												return;
											}
											onPause();
											resizing.current = { index, edge: "end" };
											event.currentTarget.setPointerCapture(event.pointerId);
										}}
										onPointerMove={(event) => {
											if (resizing.current === null) {
												return;
											}
											event.stopPropagation();
											const time = timeFromClientX(event.clientX);
											annotation.resizeRange(
												resizing.current.index,
												resizing.current.edge,
												time,
											);
										}}
										onPointerUp={(event) => {
											event.stopPropagation();
											resizing.current = null;
										}}
										onPointerCancel={() => {
											resizing.current = null;
										}}
										className="-translate-x-1/2 absolute inset-y-0 z-30 flex w-4 cursor-ew-resize items-center justify-center touch-none"
									>
										<span className="h-full w-1.5 rounded-full bg-[#ff1f8f] shadow-sm" />
									</div>
								</>
							)}
							<button
								type="button"
								aria-label={`Select note ${index + 1}`}
								style={{ left: pct(mid) }}
								onPointerDown={(event) => event.stopPropagation()}
								onClick={() => onSelectMark(index)}
								className={cn(
									"-translate-x-1/2 -top-2.5 absolute z-20 flex size-6 items-center justify-center rounded-full bg-[#ff1f8f] font-bold text-[11px] text-white shadow-md",
									isSelected && "ring-2 ring-white/80",
								)}
							>
								{index + 1}
							</button>
						</div>
					);
				})}

				{draft !== null &&
					draft.shape === "range" &&
					draft.end !== undefined && (
						<div
							style={{
								left: pct(Math.min(draft.time, draft.end)),
								width: `${Math.max(0.5, (Math.abs(draft.end - draft.time) / safeDuration) * 100)}%`,
							}}
							className="pointer-events-none absolute inset-y-0 border-[#ff1f8f] border-x-2 bg-[#ff1f8f]/25"
						/>
					)}

				<div
					aria-hidden
					style={{ left: pct(currentTime) }}
					className="-translate-x-1/2 pointer-events-none absolute inset-y-0 z-10 w-0.5 rounded-full bg-white"
				/>
				<div
					role="slider"
					tabIndex={0}
					aria-label="Scrub playhead"
					aria-valuemin={0}
					aria-valuemax={Math.round(duration)}
					aria-valuenow={Math.round(currentTime)}
					style={{ left: pct(currentTime) }}
					onPointerDown={(event) => {
						event.stopPropagation();
						if (event.button !== 0) {
							return;
						}
						draggingPlayhead.current = true;
						event.currentTarget.setPointerCapture(event.pointerId);
						onSeek(timeFromClientX(event.clientX));
					}}
					onPointerMove={(event) => {
						if (!draggingPlayhead.current) {
							return;
						}
						event.stopPropagation();
						onSeek(timeFromClientX(event.clientX));
					}}
					onPointerUp={(event) => {
						event.stopPropagation();
						draggingPlayhead.current = false;
					}}
					onPointerCancel={() => {
						draggingPlayhead.current = false;
					}}
					className="-translate-x-1/2 -bottom-3 absolute z-30 flex size-6 cursor-ew-resize items-center justify-center touch-none"
				>
					<span className="size-2.5 rounded-full bg-white shadow-md ring-2 ring-[#0d0d10]" />
				</div>

				{marks.map((mark, index) => {
					if (mark.shape === "range") {
						return null;
					}
					return (
						<button
							key={mark.id}
							type="button"
							aria-label={`Select note ${index + 1}`}
							style={{ left: pct(mark.time) }}
							onPointerDown={(event) => event.stopPropagation()}
							onClick={() => onSelectMark(index)}
							className={cn(
								"-translate-x-1/2 -top-2.5 absolute z-20 flex size-6 items-center justify-center rounded-full bg-[#ff1f8f] font-bold text-[11px] text-white shadow-md",
								index === selected && "ring-2 ring-white/80",
							)}
						>
							{index + 1}
						</button>
					);
				})}
			</div>
		</div>
	);
}

/** Bottom note bar shared by video and audio annotators: numbered note chips + pink-ringed note field + pink Add CTA. */
function MediaNoteBar({
	annotation,
	marks,
	selected,
	narrow,
	allowEmptyCommit,
	inputRef,
	onSelectMark,
	onCommit,
}: {
	annotation: MediaAnnotation;
	marks: readonly MediaMark[];
	selected: number | null;
	narrow: boolean;
	allowEmptyCommit: boolean;
	inputRef: RefObject<HTMLInputElement | null>;
	onSelectMark: (index: number) => void;
	onCommit: () => void;
}): JSX.Element {
	const activeMark = selected !== null ? marks[selected] : undefined;
	const noteValue = activeMark?.note ?? "";
	const addLabel =
		marks.length === 0 && allowEmptyCommit
			? "Clear notes"
			: narrow
				? marks.length > 0
					? `Add ${marks.length}`
					: "Add"
				: marks.length === 1
					? "Add 1 note"
					: marks.length > 1
						? `Add ${marks.length} notes`
						: "Add note";

	return (
		<section
			aria-label="Media notes"
			className="shrink-0 border-white/10 border-t bg-[#0d0d10] px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4"
		>
			<div className="mx-auto flex w-full max-w-[820px] flex-col gap-2.5">
				{marks.length > 0 && (
					<ul className="flex gap-2 overflow-x-auto [scrollbar-width:none]">
						{marks.map((mark, index) => {
							const isSelected = index === selected;
							const range = formatMediaRange(mark.time, mark.end);
							const location = mark.stem ? `${mark.stem} ${range}` : range;
							const text = mark.note.trim();
							return (
								<li key={mark.id} className="shrink-0">
									<button
										type="button"
										aria-pressed={isSelected}
										onClick={() => {
											onSelectMark(index);
											inputRef.current?.focus();
										}}
										className={cn(
											"flex max-w-64 items-center gap-2 rounded-full py-1 pr-3 pl-1.5 text-xs transition-colors sm:max-w-96 sm:text-sm",
											isSelected
												? "bg-[#ff1f8f]/20 text-white ring-1 ring-[#ff1f8f]/60"
												: "bg-white/8 text-white/80 hover:bg-white/12",
										)}
									>
										<span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#ff1f8f] font-bold text-[11px] text-white">
											{index + 1}
										</span>
										<span className="truncate">
											{text ? `${location} · ${text}` : location}
										</span>
									</button>
								</li>
							);
						})}
					</ul>
				)}

				<div className="flex items-center gap-2 rounded-full border border-[#ff1f8f]/60 bg-[#15151a] py-1.5 pr-1.5 pl-4">
					<input
						ref={inputRef}
						type="text"
						aria-label={
							selected !== null ? `Note on mark ${selected + 1}` : "Add a note"
						}
						placeholder={
							selected !== null
								? "Write a note..."
								: annotation.target.kind === "video"
									? "Draw on the frame or drag a range on the timeline..."
									: "Click the waveform or drag a range..."
						}
						value={noteValue}
						disabled={selected === null && marks.length === 0}
						onChange={(event) => {
							const targetIndex = selected ?? marks.length - 1;
							if (targetIndex >= 0) {
								annotation.write(targetIndex, event.target.value);
							}
						}}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								if (event.metaKey || event.ctrlKey) {
									if (marks.length > 0) {
										onCommit();
									}
								} else if (!event.shiftKey) {
									// Enter confirms the current mark's note without closing the annotator.
									event.currentTarget.blur();
								}
							}
						}}
						className="min-w-0 flex-1 bg-transparent text-sm text-white caret-[#ff1f8f] outline-none placeholder:text-white/40 disabled:cursor-default sm:text-base"
					/>
					{selected !== null && (
						<button
							type="button"
							aria-label={`Remove mark ${selected + 1}`}
							onClick={() => annotation.remove(selected)}
							className="flex size-8 shrink-0 items-center justify-center rounded-full text-white/50 hover:bg-white/10 hover:text-white"
						>
							<Trash2Icon className="size-4" />
						</button>
					)}
					<button
						type="button"
						disabled={marks.length === 0 && !allowEmptyCommit}
						onClick={onCommit}
						className="shrink-0 rounded-full bg-[#ff1f8f] px-4 py-1.5 font-semibold text-sm text-white transition-opacity hover:bg-[#ff1f8f]/90 disabled:opacity-40"
					>
						{addLabel}
					</button>
				</div>
			</div>
		</section>
	);
}
