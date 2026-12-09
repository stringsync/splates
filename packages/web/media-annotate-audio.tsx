import {
	type JSX,
	type PointerEvent,
	type RefObject,
	useEffect,
	useMemo,
	useState,
} from "react";
import { cn } from "#web/lib/utils.ts";
import { decodeWaveformPeaks, fallbackWaveformPeaks } from "./audio-waveform";
import {
	formatMediaTime,
	type MediaAnnotation,
	type MediaMark,
	type MediaStem,
} from "./media-annotation";

/** Audio stems view: one waveform row per stem (or one row for a single file) with Point and Range tools. */
export function AudioStage({
	annotation,
	audioRefs,
	marks,
	draft,
	selected,
	currentTime,
	duration,
	narrow,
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
	currentTime: number;
	duration: number;
	narrow: boolean;
	onSeek: (time: number) => void;
	onPause: () => void;
	onSelectMark: (index: number) => void;
	onMarkCreated: (index: number) => void;
}): JSX.Element {
	const stems = annotation.stems;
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

	return (
		<div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 py-4 sm:px-8">
			<div className="flex w-full max-w-[820px] flex-col gap-3">
				{stems.map((stem, rowIndex) => (
					<AudioStemRow
						key={stem.id}
						stem={stem}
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
						onSeek={onSeek}
						onPause={onPause}
						onSelectMark={onSelectMark}
						onMarkCreated={onMarkCreated}
					/>
				))}

				<div
					className={cn(
						"mt-1 flex items-center justify-between text-white/50 text-xs tabular-nums",
						narrow ? "pl-[4.5rem]" : "pl-24",
					)}
				>
					<span>0:00</span>
					<span>{formatMediaTime(currentTime)}</span>
					<span>{formatMediaTime(duration)}</span>
				</div>
			</div>
		</div>
	);
}

function AudioStemRow({
	stem,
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
	onSeek,
	onPause,
	onSelectMark,
	onMarkCreated,
}: {
	stem: MediaStem;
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
	onSeek: (time: number) => void;
	onPause: () => void;
	onSelectMark: (index: number) => void;
	onMarkCreated: (index: number) => void;
}): JSX.Element {
	const pct = (time: number) =>
		`${Math.min(100, Math.max(0, (time / duration) * 100))}%`;

	const timeFromEvent = (event: PointerEvent<HTMLDivElement>): number => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0) {
			return 0;
		}
		const ratio = Math.min(
			1,
			Math.max(0, (event.clientX - rect.left) / rect.width),
		);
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
			<span
				className={cn(
					"shrink-0 truncate text-white/75",
					narrow ? "w-15 text-xs" : "w-20 text-sm",
				)}
			>
				{stem.label}
			</span>
			<div
				role="slider"
				tabIndex={0}
				aria-label={`${stem.label} stem timeline`}
				aria-valuemin={0}
				aria-valuemax={Math.round(duration)}
				aria-valuenow={Math.round(currentTime)}
				onPointerDown={(event) => {
					if (event.button !== 0) {
						return;
					}
					event.currentTarget.setPointerCapture(event.pointerId);
					const time = timeFromEvent(event);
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
				className="relative flex h-12 flex-1 cursor-crosshair select-none touch-none items-center gap-[2px] overflow-hidden rounded-lg bg-[#1a191f] px-1 ring-1 ring-white/8"
			>
				{peaks.map((peak, i) => (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: fixed-length waveform bars
						key={i}
						aria-hidden
						style={{ height: `${Math.round(peak * 76)}%` }}
						className="pointer-events-none flex-1 rounded-full bg-white/35"
					/>
				))}

				{currentTime > 0 && (
					<div
						aria-hidden
						style={{ left: pct(currentTime) }}
						className="-translate-x-1/2 pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-white/70"
					/>
				)}

				{rowMarks.map(({ mark, index }) => {
					if (mark.shape !== "range" || mark.end === undefined) {
						return null;
					}
					const left = Math.min(mark.time, mark.end);
					const right = Math.max(mark.time, mark.end);
					return (
						<button
							key={mark.id}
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
								index === selected && "bg-[#ff1f8f]/38",
							)}
						/>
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
								"-translate-x-1/2 -translate-y-1/2 absolute top-1/2 z-20 flex size-6 items-center justify-center rounded-full bg-[#ff1f8f] font-bold text-white text-xs shadow-md",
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
