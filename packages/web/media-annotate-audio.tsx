import { PauseIcon, PlayIcon, RepeatIcon } from "lucide-react";
import {
	type JSX,
	type PointerEvent,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { cn } from "#web/lib/utils.ts";
import { decodeWaveformPeaks, fallbackWaveformPeaks } from "./audio-waveform";
import {
	formatMediaRange,
	formatMediaTime,
	formatMediaTimePrecise,
	type MediaAnnotation,
	type MediaMark,
	type MediaStem,
} from "./media-annotation";

/**
 * Audio annotator stage: full-width tall waveform for a single clip (omitting
 * the redundant filename column) or stacked labeled stem rows for multi-stem
 * mixes, with a dedicated top scrub ruler, numbered point/range badges,
 * draggable range edge handles, and a bottom transport bar.
 */
export function AudioStage({
	annotation,
	audioRefs,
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
	onNudgeSeconds,
	onSeek,
	onPause,
	onSelectMark,
	onMarkCreated,
}: {
	annotation: MediaAnnotation;
	audioRefs: RefObject<Map<string, HTMLAudioElement>>;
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
	onNudgeSeconds: (deltaSeconds: number) => void;
	onSeek: (time: number) => void;
	onPause: () => void;
	onSelectMark: (index: number) => void;
	onMarkCreated: (index: number) => void;
}): JSX.Element {
	const stems = annotation.stems;
	const showStemLabels = annotation.hasNamedStems;
	const [decodedPeaks, setDecodedPeaks] = useState<Record<string, number[]>>(
		{},
	);

	useEffect(() => {
		const controller = new AbortController();
		for (const stem of stems) {
			if (stem.peaks !== undefined) {
				continue;
			}
			void decodeWaveformPeaks(stem.url, 96, controller.signal).then(
				(result) => {
					if (result === null) {
						return;
					}
					setDecodedPeaks((prev) => ({ ...prev, [stem.id]: result.peaks }));
					if (result.duration > 0) {
						annotation.setDuration(
							Math.max(annotation.duration, result.duration),
						);
					}
				},
			);
		}
		return () => controller.abort();
	}, [stems, annotation]);

	const safeDuration = duration > 0 ? duration : 1;
	const rulerTicks = useMemo(() => {
		const count = narrow ? 3 : 4;
		return Array.from({ length: count + 1 }, (_, i) =>
			formatMediaTime((safeDuration * i) / count),
		);
	}, [safeDuration, narrow]);

	const seekRuler = (event: PointerEvent<HTMLDivElement>) => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0) {
			return;
		}
		const ratio = Math.min(
			1,
			Math.max(0, (event.clientX - rect.left) / rect.width),
		);
		onSeek(ratio * safeDuration);
	};

	const pct = (time: number) =>
		`${Math.min(100, Math.max(0, (time / safeDuration) * 100))}%`;

	return (
		<div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 py-4 sm:px-8">
			<div className="flex w-full max-w-[820px] flex-col gap-3">
				<div
					className={cn(
						"w-full",
						showStemLabels && (narrow ? "pl-[4.5rem]" : "pl-24"),
					)}
				>
					<div
						role="slider"
						tabIndex={0}
						aria-label="Audio scrub ruler"
						aria-valuemin={0}
						aria-valuemax={Math.round(duration)}
						aria-valuenow={Math.round(currentTime)}
						onPointerDown={(event) => {
							if (event.button !== 0) {
								return;
							}
							event.currentTarget.setPointerCapture(event.pointerId);
							seekRuler(event);
						}}
						onPointerMove={(event) => {
							if ((event.buttons & 1) === 0) {
								return;
							}
							seekRuler(event);
						}}
						className="relative flex h-6 w-full cursor-ew-resize select-none touch-none items-start justify-between text-[11px] text-white/45 tabular-nums"
					>
						{rulerTicks.map((label, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: evenly spaced ruler ticks
							<span key={i}>{label}</span>
						))}
						<span
							aria-hidden
							style={{ left: pct(currentTime) }}
							className="-translate-x-1/2 -bottom-1 pointer-events-none absolute z-20 size-2.5 rounded-full bg-white shadow-md ring-2 ring-[#0d0d10]"
						/>
					</div>
				</div>

				<div className="flex flex-col gap-3">
					{stems.map((stem, rowIndex) => (
						<AudioStemRow
							key={stem.id}
							stem={stem}
							showLabel={showStemLabels}
							annotation={annotation}
							peaks={
								stem.peaks ??
								decodedPeaks[stem.id] ??
								fallbackWaveformPeaks(`${stem.id}:${stem.label}`)
							}
							marks={marks}
							draft={draft}
							selected={selected}
							currentTime={currentTime}
							duration={safeDuration}
							narrow={narrow}
							registerAudio={(el) => {
								if (el === null) {
									audioRefs.current.delete(stem.id);
								} else {
									audioRefs.current.set(stem.id, el);
								}
							}}
							isPrimary={rowIndex === 0}
							onPause={onPause}
							onSelectMark={onSelectMark}
							onMarkCreated={onMarkCreated}
						/>
					))}
				</div>

				<div
					data-slot="audio-transport"
					className={cn(
						"mt-1 flex items-center gap-2 text-xs",
						showStemLabels && (narrow ? "pl-[4.5rem]" : "pl-24"),
					)}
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
						aria-label="Back 5 seconds"
						onClick={() => onNudgeSeconds(-5)}
						className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md border border-white/12 bg-white/6 px-2 font-medium text-white/85 tabular-nums transition-colors hover:bg-white/12 hover:text-white"
					>
						-5s
					</button>
					<button
						type="button"
						aria-label="Forward 5 seconds"
						onClick={() => onNudgeSeconds(5)}
						className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md border border-white/12 bg-white/6 px-2 font-medium text-white/85 tabular-nums transition-colors hover:bg-white/12 hover:text-white"
					>
						+5s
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
			</div>
		</div>
	);
}

function AudioStemRow({
	stem,
	showLabel,
	annotation,
	peaks,
	marks,
	draft,
	selected,
	currentTime,
	duration,
	narrow,
	registerAudio,
	isPrimary,
	onPause,
	onSelectMark,
	onMarkCreated,
}: {
	stem: MediaStem;
	showLabel: boolean;
	annotation: MediaAnnotation;
	peaks: readonly number[];
	marks: readonly MediaMark[];
	draft: MediaMark | null;
	selected: number | null;
	currentTime: number;
	duration: number;
	narrow: boolean;
	registerAudio: (el: HTMLAudioElement | null) => void;
	isPrimary: boolean;
	onPause: () => void;
	onSelectMark: (index: number) => void;
	onMarkCreated: (index: number) => void;
}): JSX.Element {
	const trackRef = useRef<HTMLDivElement>(null);
	const resizing = useRef<{ index: number; edge: "start" | "end" } | null>(
		null,
	);
	const pct = (time: number) =>
		`${Math.min(100, Math.max(0, (time / duration) * 100))}%`;

	const timeFromClientX = (clientX: number): number => {
		const rect = trackRef.current?.getBoundingClientRect();
		if (rect === undefined || rect.width <= 0) {
			return 0;
		}
		const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
		return ratio * duration;
	};

	const rowMarks = useMemo(
		() =>
			marks
				.map((mark, index) => ({ mark, index }))
				.filter(
					({ mark }) =>
						mark.stemId === stem.id || (mark.stemId === undefined && isPrimary),
				),
		[marks, stem.id, isPrimary],
	);

	const showDraft =
		draft !== null &&
		draft.shape === "range" &&
		draft.end !== undefined &&
		(draft.stemId === stem.id || (draft.stemId === undefined && isPrimary));

	const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;

	return (
		<div className="flex items-center gap-3 sm:gap-4">
			{/* biome-ignore lint/a11y/useMediaCaption: audio stem playback has no caption track */}
			<audio
				ref={registerAudio}
				src={stem.url}
				preload="metadata"
				onLoadedMetadata={(event) => {
					const dur = event.currentTarget.duration;
					if (Number.isFinite(dur) && dur > 0) {
						annotation.setDuration(Math.max(annotation.duration, dur));
					}
				}}
				onTimeUpdate={
					isPrimary
						? (event) => annotation.seek(event.currentTarget.currentTime)
						: undefined
				}
				onEnded={isPrimary ? () => annotation.setPlaying(false) : undefined}
			/>
			{showLabel && (
				<span
					className={cn(
						"shrink-0 truncate text-white/75",
						narrow ? "w-15 text-xs" : "w-20 text-sm",
					)}
				>
					{stem.label}
				</span>
			)}
			<div
				ref={trackRef}
				role="slider"
				tabIndex={0}
				aria-label={
					showLabel ? `${stem.label} stem timeline` : "Audio waveform timeline"
				}
				aria-valuemin={0}
				aria-valuemax={Math.round(duration)}
				aria-valuenow={Math.round(currentTime)}
				onPointerDown={(event) => {
					if (event.button !== 0) {
						return;
					}
					event.currentTarget.setPointerCapture(event.pointerId);
					const time = timeFromClientX(event.clientX);
					onPause();
					const created = annotation.pressTimeline(time, stem);
					if (created !== null) {
						onMarkCreated(created);
					}
				}}
				onPointerMove={(event) => {
					if ((event.buttons & 1) === 0) {
						return;
					}
					const time = timeFromClientX(event.clientX);
					if (annotation.draft?.shape === "range") {
						annotation.moveTimeline(time);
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
				className={cn(
					"relative flex flex-1 cursor-crosshair select-none touch-none items-center gap-[2px] overflow-hidden rounded-lg bg-[#1a191f] px-1.5 ring-1 ring-white/8",
					showLabel ? "h-12" : narrow ? "h-24" : "h-28",
				)}
			>
				{peaks.map((peak, i) => {
					const played = (i + 0.5) / peaks.length <= progress;
					return (
						<span
							// biome-ignore lint/suspicious/noArrayIndexKey: fixed-length waveform bars
							key={i}
							aria-hidden
							style={{ height: `${Math.round(peak * 76)}%` }}
							className={cn(
								"pointer-events-none flex-1 rounded-full",
								played ? "bg-white/80" : "bg-white/30",
							)}
						/>
					);
				})}

				<div
					aria-hidden
					style={{ left: pct(currentTime) }}
					className="-translate-x-1/2 pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-white/85"
				/>

				{rowMarks.map(({ mark, index }) => {
					if (mark.shape !== "range" || mark.end === undefined) {
						return null;
					}
					const left = Math.min(mark.time, mark.end);
					const right = Math.max(mark.time, mark.end);
					const mid = (left + right) / 2;
					const isSelected = index === selected;
					return (
						<div key={mark.id} className="contents">
							<button
								type="button"
								aria-label={`Select note ${index + 1}`}
								style={{
									left: pct(left),
									width: `${Math.max(1, ((right - left) / duration) * 100)}%`,
								}}
								onPointerDown={(event) => event.stopPropagation()}
								onClick={() => onSelectMark(index)}
								className={cn(
									"absolute inset-y-0 z-20 border-[#ff1f8f] border-x-2 bg-[#ff1f8f]/28 transition-colors hover:bg-[#ff1f8f]/36",
									isSelected && "bg-[#ff1f8f]/38",
								)}
							/>
							<button
								type="button"
								aria-label={`Note ${index + 1} badge`}
								style={{ left: pct(mid) }}
								onPointerDown={(event) => event.stopPropagation()}
								onClick={() => onSelectMark(index)}
								className={cn(
									"-translate-x-1/2 absolute top-2 z-30 flex size-6 items-center justify-center rounded-full bg-[#ff1f8f] font-bold text-white text-xs shadow-md",
									isSelected && "ring-2 ring-white/80",
								)}
							>
								{index + 1}
							</button>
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
						</div>
					);
				})}

				{showDraft && draft !== null && draft.end !== undefined && (
					<div
						style={{
							left: pct(Math.min(draft.time, draft.end)),
							width: `${Math.max(0.5, (Math.abs(draft.end - draft.time) / duration) * 100)}%`,
						}}
						className="pointer-events-none absolute inset-y-0 z-20 border-[#ff1f8f] border-x-2 bg-[#ff1f8f]/25"
					/>
				)}

				{rowMarks.map(({ mark, index }) => {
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
								"-translate-x-1/2 -translate-y-1/2 absolute top-1/2 z-30 flex size-6 items-center justify-center rounded-full bg-[#ff1f8f] font-bold text-white text-xs shadow-md",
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
