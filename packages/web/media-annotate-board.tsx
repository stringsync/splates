import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Position } from "core/geometry";
import { useReactive } from "core/react";
import { Trash2Icon, XIcon } from "lucide-react";
import {
	type JSX,
	type KeyboardEvent,
	type PointerEvent,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";
import { cn } from "#web/lib/utils.ts";
import { useAnnotatePopupStyle } from "./annotate-board";
import { AUDIO_TOOLS, VIDEO_TOOLS } from "./annotate-tools";
import { LIGHTBOX_POPUP_CLASS, useNarrow } from "./lightbox-shell";
import { AudioStage } from "./media-annotate-audio";
import {
	formatMediaRange,
	formatMediaTime,
	type MediaAnnotation,
	type MediaMark,
	type PendingMediaNote,
} from "./media-annotation";
import { captureVideoFrame, drawVideoMarks } from "./media-annotation-painter";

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

/** Main body of the video/audio annotator: top tool bar, media stage, and bottom note bar. */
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
	const { marks, tool, selected, draft, currentTime, duration } = useReactive(
		annotation,
		(each) => ({
			marks: each.marks,
			tool: each.tool,
			selected: each.selected,
			draft: each.draft,
			currentTime: each.currentTime,
			duration: each.duration,
		}),
		["changed"],
	);

	const tools = annotation.target.kind === "video" ? VIDEO_TOOLS : AUDIO_TOOLS;
	const heading = annotation.target.version
		? `${annotation.target.title} · ${annotation.target.version}`
		: annotation.target.title;

	const syncMediaTime = (time: number) => {
		annotation.seek(time);
		if (annotation.target.kind === "video") {
			const el = videoRef.current;
			if (el !== null && Math.abs(el.currentTime - time) > 0.05) {
				el.currentTime = time;
			}
		} else {
			for (const el of audioRefs.current.values()) {
				if (Math.abs(el.currentTime - time) > 0.05) {
					el.currentTime = time;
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

	return (
		<>
			<DialogPrimitive.Title className="sr-only">
				Annotate {heading}
			</DialogPrimitive.Title>
			<header
				className={cn(
					"relative z-10 flex shrink-0 items-center justify-between px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2 sm:px-5 sm:py-3",
				)}
			>
				{narrow ? (
					<button
						type="button"
						aria-label="Close"
						onClick={onCancel}
						className="flex size-10 items-center justify-center rounded-full text-white/80 hover:bg-white/10 hover:text-white"
					>
						<XIcon className="size-5" />
					</button>
				) : (
					<div className="min-w-0 max-w-[34%] truncate font-semibold text-sm text-white">
						{heading}
					</div>
				)}
				<fieldset
					aria-label="Annotation tools"
					className={cn(
						"flex items-center rounded-full bg-[#1e1e24] p-1",
						narrow ? "mx-auto" : "-translate-x-1/2 absolute left-1/2",
					)}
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
									"rounded-full px-3.5 py-1.5 font-medium text-sm transition-colors",
									active
										? "bg-white text-black"
										: "text-white/75 hover:text-white",
								)}
							>
								{each.label}
							</button>
						);
					})}
				</fieldset>
				{narrow ? (
					<span aria-hidden className="size-10 shrink-0" />
				) : (
					<button
						type="button"
						aria-label="Close"
						onClick={onCancel}
						className="flex size-8 items-center justify-center rounded-full text-white/75 hover:bg-white/10 hover:text-white"
					>
						<XIcon className="size-4.5" />
					</button>
				)}
			</header>

			{annotation.target.kind === "video" ? (
				<VideoStage
					annotation={annotation}
					videoRef={videoRef}
					marks={marks}
					draft={draft}
					selected={selected}
					currentTime={currentTime}
					duration={duration}
					narrow={narrow}
					onTogglePlayback={onTogglePlayback}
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
					currentTime={currentTime}
					duration={duration}
					narrow={narrow}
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
				inputRef={noteInput}
				onSelectMark={selectMark}
				onCommit={() => void commit()}
			/>
		</>
	);
}

/** Video player with synchronized pink markup canvas, desktop note callout, and timeline strip. */
function VideoStage({
	annotation,
	videoRef,
	marks,
	draft,
	selected,
	currentTime,
	duration,
	narrow,
	onTogglePlayback,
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
	currentTime: number;
	duration: number;
	narrow: boolean;
	onTogglePlayback: () => void;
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
	const calloutPos =
		!narrow &&
		selectedMark !== undefined &&
		selectedFrom !== undefined &&
		selectedTo !== undefined &&
		selectedMark.note.trim() !== ""
			? {
					left: `${Math.min(100, Math.max(selectedFrom.x, selectedTo.x) * 100 + 3)}%`,
					top: `${((selectedFrom.y + selectedTo.y) / 2) * 100}%`,
				}
			: null;

	return (
		<div className="flex min-h-0 flex-1 flex-col items-center justify-between gap-3 px-4 pt-1 pb-3 sm:px-6 sm:pb-4">
			<div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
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
						className="block max-h-[calc(100dvh-230px)] max-w-full rounded-xl bg-[#18171d] object-contain"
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
					{calloutPos !== null && selectedMark !== undefined && (
						<div
							style={calloutPos}
							className="-translate-y-1/2 pointer-events-none absolute z-10 max-w-60 whitespace-nowrap rounded-xl border border-white/15 bg-[#1b1b20]/95 px-3 py-1.5 text-white text-xs shadow-lg"
						>
							{selectedMark.note}
						</div>
					)}
				</div>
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
	);
}

/** Video timeline scrubber with segment ticks, white playhead, pink pins, and pink-edged range stretches. */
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
	const safeDuration = duration > 0 ? duration : 1;
	const pct = (time: number) =>
		`${Math.min(100, Math.max(0, (time / safeDuration) * 100))}%`;

	const timeFromEvent = (event: PointerEvent<HTMLDivElement>): number => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0) {
			return 0;
		}
		const ratio = Math.min(
			1,
			Math.max(0, (event.clientX - rect.left) / rect.width),
		);
		return ratio * safeDuration;
	};

	const segments = 14;

	return (
		<div className="w-full max-w-[780px] shrink-0">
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
					const time = timeFromEvent(event);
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
					const time = timeFromEvent(event);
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
				{/* Subtle segment ticks across the timeline track */}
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

				{/* Committed ranges */}
				{marks.map((mark, index) => {
					if (mark.shape !== "range" || mark.end === undefined) {
						return null;
					}
					const left = Math.min(mark.time, mark.end);
					const right = Math.max(mark.time, mark.end);
					const mid = (left + right) / 2;
					return (
						<div key={mark.id} className="contents">
							<div
								style={{
									left: pct(left),
									width: `${Math.max(0.8, ((right - left) / safeDuration) * 100)}%`,
								}}
								className={cn(
									"pointer-events-none absolute inset-y-0 border-[#ff1f8f] border-x-2 bg-[#ff1f8f]/28",
									index === selected && "bg-[#ff1f8f]/38",
								)}
							/>
							<button
								type="button"
								aria-label={`Select note ${index + 1}`}
								style={{ left: pct(mid) }}
								onPointerDown={(event) => event.stopPropagation()}
								onClick={() => onSelectMark(index)}
								className="-translate-x-1/2 -top-2.5 absolute z-20 flex size-6 items-center justify-center rounded-full bg-[#ff1f8f] font-bold text-[11px] text-white shadow-md"
							>
								{index + 1}
							</button>
						</div>
					);
				})}

				{/* Draft range being dragged */}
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

				{/* White playhead */}
				<div
					aria-hidden
					style={{ left: pct(currentTime) }}
					className="-translate-x-1/2 pointer-events-none absolute inset-y-0 z-10 w-0.5 rounded-full bg-white"
				/>

				{/* Point / frame mark pins on timeline */}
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

			<div className="mt-1.5 flex items-center justify-between text-white/50 text-xs tabular-nums">
				<span>0:00</span>
				<span>{formatMediaTime(currentTime)}</span>
				<span>{formatMediaTime(duration)}</span>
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
	inputRef,
	onSelectMark,
	onCommit,
}: {
	annotation: MediaAnnotation;
	marks: readonly MediaMark[];
	selected: number | null;
	narrow: boolean;
	inputRef: RefObject<HTMLInputElement | null>;
	onSelectMark: (index: number) => void;
	onCommit: () => void;
}): JSX.Element {
	const activeMark = selected !== null ? marks[selected] : undefined;
	const noteValue = activeMark?.note ?? "";
	const addLabel = narrow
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
									: "Click a stem or drag a range..."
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
							if (event.key === "Enter" && !event.shiftKey) {
								event.preventDefault();
								if (marks.length > 0) {
									onCommit();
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
						disabled={marks.length === 0}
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
