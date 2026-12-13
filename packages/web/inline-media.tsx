import { Dispatcher, type Eventful } from "core/events";
import { useReactive } from "core/react";
import {
	DownloadIcon,
	FolderOpenIcon,
	Maximize2Icon,
	MoreHorizontalIcon,
	PauseIcon,
	PencilIcon,
	PlayIcon,
} from "lucide-react";
import {
	createContext,
	type JSX,
	type PointerEvent,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { cn } from "#web/lib/utils.ts";
import { revealFile } from "./api";
import { decodeWaveformPeaks, fallbackWaveformPeaks } from "./audio-waveform";
import { Composing } from "./composing";
import { ITEM, nameOf, type Shown } from "./lightbox";
import { useNarrow } from "./lightbox-shell";
import { formatMediaTime } from "./media-annotation";
import { filePathOf, revealLabel, useServerHost } from "./server-host";

/** Where an inline media card is rendered: full-size in chat or compact in a question choice. */
export const MediaSurface = createContext<"chat" | "choice">("chat");

/** Supported video extensions rendered as inline playable cards. */
export const VIDEO_EXT = /\.(mp4|webm|mov|m4v|mkv)$/i;

/** Supported audio extensions rendered as inline playable waveform cards. */
export const AUDIO_EXT = /\.(mp3|wav|m4a|ogg)$/i;

/** Whether `path` names a supported inline video file. */
export function isVideoPath(path: string): boolean {
	return VIDEO_EXT.test(path);
}

/** Whether `path` names a supported inline audio file. */
export function isAudioPath(path: string): boolean {
	return AUDIO_EXT.test(path);
}

/** Reactive playback and decoded waveform state for one `InlineAudioCard`. */
class InlineAudioState implements Eventful<{ changed: undefined }> {
	private readonly dispatcher = new Dispatcher<{ changed: undefined }>();
	readonly events = this.dispatcher.events;

	playing = false;
	currentTime = 0;
	duration = 0;
	decodedPeaks: number[] | null = null;

	setPlaying(playing: boolean): void {
		if (this.playing !== playing) {
			this.playing = playing;
			this.dispatcher.dispatch("changed");
		}
	}

	setCurrentTime(currentTime: number): void {
		if (this.currentTime !== currentTime) {
			this.currentTime = currentTime;
			this.dispatcher.dispatch("changed");
		}
	}

	setDuration(duration: number): void {
		if (
			Number.isFinite(duration) &&
			duration > 0 &&
			this.duration !== duration
		) {
			this.duration = duration;
			this.dispatcher.dispatch("changed");
		}
	}

	applyDecoded(peaks: number[], duration: number): void {
		this.decodedPeaks = peaks;
		if (this.duration <= 0 && Number.isFinite(duration) && duration > 0) {
			this.duration = duration;
		}
		this.dispatcher.dispatch("changed");
	}
}

/**
 * Always-inline playable video card with dark stage, calm single-line footer
 * (`Title · duration`, always-visible `Annotate`, desktop `Fullscreen`, and `⋯`
 * overflow menu with `Download`, local-only `Reveal in Finder/Explorer/Files`,
 * and phone `Fullscreen`).
 */
export function InlineVideoCard({
	item,
	onFullscreen,
	onAnnotate,
	onError,
}: {
	item: Shown;
	onFullscreen: (from: Element) => void;
	onAnnotate: (duration: number | undefined) => void;
	onError: () => void;
}): JSX.Element {
	const surface = useContext(MediaSurface);
	const composer = useContext(Composing);
	const narrow = useNarrow();
	const serverHost = useServerHost();
	const cardRef = useRef<HTMLDivElement>(null);
	const [duration, setDuration] = useState<number | null>(null);

	const displayTitle = item.alt || nameOf(item);
	const fileName = nameOf(item);
	const filePath = filePathOf(item.url);
	const canAnnotate = composer?.addMediaNotes !== undefined;
	const canReveal = serverHost.local && filePath !== null;

	return (
		<Card
			ref={cardRef}
			data-slot="inline-video"
			{...{ [ITEM]: JSON.stringify(item) }}
			className="my-2 flex min-w-0 max-w-full flex-col gap-0 overflow-hidden py-0 shadow-xs"
		>
			<div className="relative flex w-full items-center justify-center bg-[#121216]">
				{/* biome-ignore lint/a11y/useMediaCaption: an agent's video render has no caption track */}
				<video
					src={item.url}
					title={displayTitle}
					controls
					preload="metadata"
					playsInline
					onLoadedMetadata={(event) => {
						const dur = event.currentTarget.duration;
						if (Number.isFinite(dur) && dur > 0) {
							setDuration(dur);
						}
					}}
					onError={onError}
					className={cn(
						"block w-full bg-[#121216] object-contain",
						surface === "choice" ? "max-h-[190px]" : "max-h-[300px]",
					)}
				/>
			</div>
			<div className="flex items-center gap-1.5 border-t px-3 py-2">
				<span className="min-w-0 flex-1 truncate text-[13px]">
					<span className="font-medium text-foreground">{displayTitle}</span>
					{duration !== null && (
						<span className="text-muted-foreground tabular-nums">
							{" · "}
							{formatMediaTime(duration)}
						</span>
					)}
				</span>
				{canAnnotate && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-label={`Annotate ${displayTitle}`}
						onClick={() => onAnnotate(duration ?? undefined)}
						className="h-7 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs"
					>
						<PencilIcon className="size-3.5" />
						<span>Annotate</span>
					</Button>
				)}
				{!narrow && (
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label={`Fullscreen ${displayTitle}`}
						title="Fullscreen"
						onClick={(event) =>
							onFullscreen(cardRef.current ?? event.currentTarget)
						}
						className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
					>
						<Maximize2Icon className="size-3.5" />
					</Button>
				)}
				<MediaOverflowMenu
					title={displayTitle}
					url={item.url}
					fileName={fileName}
					filePath={canReveal ? filePath : null}
					platform={serverHost.platform}
					onFullscreen={
						narrow
							? () => {
									if (cardRef.current !== null) {
										onFullscreen(cardRef.current);
									}
								}
							: undefined
					}
				/>
			</div>
		</Card>
	);
}

/**
 * Compact single-surface inline audio player with circular Play/Pause, title,
 * `current / duration` readout, scrubbable decoded waveform bar (played bars in
 * foreground ink), always-visible `Annotate` button (icon-only on narrow
 * phone), and `⋯` overflow menu.
 */
export function InlineAudioCard({
	item,
	onAnnotate,
	onError,
}: {
	item: Shown;
	onAnnotate: (duration: number | undefined) => void;
	onError: () => void;
}): JSX.Element {
	const composer = useContext(Composing);
	const narrow = useNarrow();
	const serverHost = useServerHost();
	const audioRef = useRef<HTMLAudioElement>(null);
	const state = useMemo(() => new InlineAudioState(), []);
	const { playing, currentTime, duration, decodedPeaks } = useReactive(
		state,
		(each) => ({
			playing: each.playing,
			currentTime: each.currentTime,
			duration: each.duration,
			decodedPeaks: each.decodedPeaks,
		}),
		["changed"],
	);

	const barCount = narrow ? 28 : 44;
	const fallback = useMemo(
		() => fallbackWaveformPeaks(item.url, barCount),
		[item.url, barCount],
	);
	const peaks = decodedPeaks ?? fallback;

	useEffect(() => {
		const controller = new AbortController();
		void decodeWaveformPeaks(item.url, barCount, controller.signal).then(
			(result) => {
				if (result !== null) {
					state.applyDecoded(result.peaks, result.duration);
				}
			},
		);
		return () => controller.abort();
	}, [item.url, barCount, state]);

	const displayTitle = item.alt || nameOf(item);
	const fileName = nameOf(item);
	const filePath = filePathOf(item.url);
	const canAnnotate = composer?.addMediaNotes !== undefined;
	const canReveal = serverHost.local && filePath !== null;
	const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;

	const togglePlay = () => {
		const el = audioRef.current;
		if (el === null) {
			return;
		}
		if (el.paused) {
			void el.play().catch(() => {});
		} else {
			el.pause();
		}
	};

	const seekTo = (event: PointerEvent<HTMLDivElement>) => {
		const el = audioRef.current;
		if (el === null || duration <= 0) {
			return;
		}
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0) {
			return;
		}
		const ratio = Math.min(
			1,
			Math.max(0, (event.clientX - rect.left) / rect.width),
		);
		const next = ratio * duration;
		el.currentTime = next;
		state.setCurrentTime(next);
	};

	return (
		<Card
			data-slot="inline-audio"
			{...{ [ITEM]: JSON.stringify(item) }}
			className="my-2 flex min-w-0 max-w-full flex-row items-center gap-3 px-3 py-2.5 shadow-xs"
		>
			{/* biome-ignore lint/a11y/useMediaCaption: an agent's audio render has no caption track */}
			<audio
				ref={audioRef}
				src={item.url}
				preload="metadata"
				onLoadedMetadata={(event) => {
					state.setDuration(event.currentTarget.duration);
				}}
				onTimeUpdate={(event) => {
					state.setCurrentTime(event.currentTarget.currentTime);
				}}
				onPlay={() => state.setPlaying(true)}
				onPause={() => state.setPlaying(false)}
				onEnded={() => state.setPlaying(false)}
				onError={onError}
			/>
			<button
				type="button"
				aria-label={playing ? `Pause ${displayTitle}` : `Play ${displayTitle}`}
				onClick={togglePlay}
				className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-90"
			>
				{playing ? (
					<PauseIcon className="size-4 fill-current" />
				) : (
					<PlayIcon className="ml-0.5 size-4 fill-current" />
				)}
			</button>
			<div className="flex min-w-0 flex-1 flex-col gap-1.5">
				<div className="flex items-baseline justify-between gap-2">
					<span className="min-w-0 truncate font-medium text-[13px] text-foreground">
						{displayTitle}
					</span>
					<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
						{formatMediaTime(currentTime)} / {formatMediaTime(duration)}
					</span>
				</div>
				<div
					role="slider"
					tabIndex={0}
					aria-label={`Seek ${displayTitle}`}
					aria-valuemin={0}
					aria-valuemax={Math.round(duration)}
					aria-valuenow={Math.round(currentTime)}
					onPointerDown={(event) => {
						if (event.button !== 0) {
							return;
						}
						event.currentTarget.setPointerCapture(event.pointerId);
						seekTo(event);
					}}
					onPointerMove={(event) => {
						if ((event.buttons & 1) === 0) {
							return;
						}
						seekTo(event);
					}}
					className="flex h-5 w-full cursor-pointer select-none touch-none items-center gap-[2px]"
				>
					{peaks.map((peak, i) => {
						const played = (i + 0.5) / peaks.length <= progress;
						return (
							<span
								// biome-ignore lint/suspicious/noArrayIndexKey: fixed-length waveform bars
								key={i}
								aria-hidden
								style={{ height: `${Math.max(20, Math.round(peak * 100))}%` }}
								className={cn(
									"pointer-events-none flex-1 rounded-full transition-colors",
									played ? "bg-foreground" : "bg-muted-foreground/30",
								)}
							/>
						);
					})}
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-1">
				{canAnnotate && (
					<Button
						type="button"
						variant="outline"
						size={narrow ? "icon-sm" : "sm"}
						aria-label={`Annotate ${displayTitle}`}
						title="Annotate"
						onClick={() => onAnnotate(duration > 0 ? duration : undefined)}
						className={cn(
							"shrink-0 rounded-lg",
							narrow ? "size-7" : "h-7 gap-1.5 px-2.5 text-xs",
						)}
					>
						<PencilIcon className="size-3.5" />
						{!narrow && <span>Annotate</span>}
					</Button>
				)}
				<MediaOverflowMenu
					title={displayTitle}
					url={item.url}
					fileName={fileName}
					filePath={canReveal ? filePath : null}
					platform={serverHost.platform}
				/>
			</div>
		</Card>
	);
}

/** Quiet `⋯` overflow menu for inline video/audio cards. */
function MediaOverflowMenu({
	title,
	url,
	fileName,
	filePath,
	platform,
	onFullscreen,
}: {
	title: string;
	url: string;
	fileName: string;
	filePath: string | null;
	platform: string;
	onFullscreen?: () => void;
}): JSX.Element {
	const triggerDownload = () => {
		const link = document.createElement("a");
		link.href = url;
		link.download = fileName;
		link.click();
	};

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label={`More actions for ${title}`}
						className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
					/>
				}
			>
				<MoreHorizontalIcon className="size-4" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" sideOffset={6}>
				{onFullscreen !== undefined && (
					<DropdownMenuItem onClick={onFullscreen}>
						<Maximize2Icon className="size-3.5" />
						<span>Fullscreen</span>
					</DropdownMenuItem>
				)}
				<DropdownMenuItem onClick={triggerDownload}>
					<DownloadIcon className="size-3.5" />
					<span>Download</span>
				</DropdownMenuItem>
				{filePath !== null && (
					<DropdownMenuItem
						onClick={() => {
							void revealFile(filePath).catch(() => {});
						}}
					>
						<FolderOpenIcon className="size-3.5" />
						<span>{revealLabel(platform)}</span>
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
