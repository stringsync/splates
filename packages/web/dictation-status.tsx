import { AnimationLoop, Device } from "core/browser";
import { useDisposerEffect, useReactive } from "core/react";
import { SystemClock } from "core/time";
import { XIcon } from "lucide-react";
import { useContext, useMemo, useRef } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { cn } from "#web/lib/utils.ts";
import { COMPOSER, type Dictation, type DictationPhase } from "./dictation";
import { DictationContext } from "./dictation-context";
import { WaveformScroll } from "./waveform-scroll";

/**
 * Screen-reader announcements for the mic state. Waiting states use the
 * waveform and a loading control rather than centered status text.
 */
const WORDS: Partial<Record<DictationPhase, string>> = {
	asking: "Starting",
	opening: "Starting",
	recording: "Recording",
	finishing: "Transcribing",
};

/** What the status says while the open mic hears nothing. */
const SILENT = "Can't hear you";

/**
 * Says what the mic is doing, in the composer's action row while a take is
 * under way: waiting on the mic, recording, or that it hears nothing. Null otherwise, leaving the row to its own controls.
 */
export function DictationStatus({
	expanded = false,
	className,
}: {
	expanded?: boolean;
	className?: string;
}) {
	const dictation = useContext(DictationContext);
	return dictation === null ? null : (
		<Status dictation={dictation} expanded={expanded} className={className} />
	);
}

const WAVEFORM_HEIGHT = 28;
const BAR_STEP = 6;
const BAR_WIDTH = 2.5;
const DEFAULT_WAVEFORM_WIDTH = 160;

function Status({
	dictation,
	expanded,
	className,
}: {
	dictation: Dictation;
	expanded: boolean;
	className?: string;
}) {
	const phase = useReactive(dictation, (each) => each.state.phase, ["changed"]);
	const silent = useReactive(dictation, (each) => each.state.silent, [
		"changed",
	]);
	const words = WORDS[phase];
	if (words === undefined) {
		return null;
	}
	return (
		<div
			className={cn(
				"dictation-status text-muted-foreground relative flex min-w-0 items-center justify-center gap-2 px-1.5 text-sm",
				expanded && "static h-7 flex-1 pointer-coarse:h-11",
				className,
			)}
			data-phase={phase}
		>
			<Waveform dictation={dictation} expanded={expanded} />
			<LevelDot dictation={dictation} phase={phase} />
			<span
				aria-live="polite"
				className={
					phase === "recording" && silent
						? "absolute inset-x-0 text-center truncate"
						: "sr-only"
				}
			>
				{phase === "recording" && silent ? (
					<span className="bg-background/90 rounded px-2 text-amber-600 dark:text-amber-400">
						{SILENT}
					</span>
				) : (
					words
				)}
			</span>
		</div>
	);
}

/** Loudness dot updated directly from dictation ticks so recording stays render-free. */
function LevelDot({
	dictation,
	phase,
}: {
	dictation: Dictation;
	phase: DictationPhase;
}) {
	const dot = useRef<HTMLSpanElement>(null);
	useDisposerEffect(
		(disposer) => {
			const update = () => {
				const element = dot.current;
				if (element === null) {
					return;
				}
				const root = Math.sqrt(dictation.state.level);
				element.style.opacity = String(0.2 + root * 0.8);
				// Transform leaves the strip and controls fixed as loudness changes; it
				// only shrinks, so the loudest dot fills its box and never reaches the
				// stop button.
				element.style.transform = `scale(${0.4 + root * 0.6})`;
			};
			update();
			disposer.defer(dictation.events.on("changed", update));
		},
		[dictation],
	);
	return (
		<span
			ref={dot}
			aria-hidden="true"
			className={cn(
				"dictation-level size-2.5 shrink-0 rounded-full transition-[opacity,transform] duration-75 motion-reduce:transition-none",
				phase === "recording" ? "bg-destructive" : "bg-foreground",
			)}
		/>
	);
}

/** A dotted strip with fixed-size bars: new audio enters at the right. */
function Waveform({
	dictation,
	expanded,
}: {
	dictation: Dictation;
	expanded: boolean;
}) {
	const frame = useRef<HTMLSpanElement>(null);
	const strip = useRef<HTMLCanvasElement>(null);
	useDisposerEffect(
		(disposer) => {
			const box = frame.current;
			const canvas = strip.current;
			if (box === null || canvas === null) {
				return;
			}
			const scroll = new WaveformScroll();
			const loop = disposer.use(new AnimationLoop(new SystemClock()));
			const media =
				typeof window.matchMedia === "function"
					? window.matchMedia("(prefers-reduced-motion: reduce)")
					: null;
			let reduced = media?.matches ?? false;
			let width = DEFAULT_WAVEFORM_WIDTH;
			let dpr = window.devicePixelRatio || 1;
			let color = readColor(canvas);

			const draw = () => {
				const ctx = canvas.getContext("2d");
				if (ctx === null) {
					return;
				}
				ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
				ctx.clearRect(0, 0, width, WAVEFORM_HEIGHT);
				ctx.strokeStyle = color;
				ctx.lineWidth = BAR_WIDTH;
				ctx.lineCap = "round";
				ctx.beginPath();
				const position = scroll.position();
				const first = Math.floor(position) - Math.ceil(width / BAR_STEP) - 1;
				const last = Math.ceil(position);
				for (let index = first; index <= last; index++) {
					const barX = width - (position - index) * BAR_STEP + BAR_STEP / 2;
					if (barX < -BAR_WIDTH || barX > width + BAR_WIDTH) {
						continue;
					}
					const half = Math.max(0.01, Math.sqrt(scroll.levelAt(index)) * 12);
					ctx.moveTo(barX, WAVEFORM_HEIGHT / 2 - half);
					ctx.lineTo(barX, WAVEFORM_HEIGHT / 2 + half);
				}
				ctx.stroke();
			};

			const measure = () => {
				const rect = box.getBoundingClientRect();
				width = Math.max(1, rect.width || DEFAULT_WAVEFORM_WIDTH);
				dpr = window.devicePixelRatio || 1;
				const nextWidth = Math.round(width * dpr);
				const nextHeight = Math.round(WAVEFORM_HEIGHT * dpr);
				if (canvas.width !== nextWidth) {
					canvas.width = nextWidth;
				}
				if (canvas.height !== nextHeight) {
					canvas.height = nextHeight;
				}
				color = readColor(canvas);
				draw();
			};

			const sync = () => {
				if (scroll.sync(dictation.state.levels, reduced)) {
					loop.start();
				} else {
					loop.stop();
					draw();
				}
			};

			const onMotionChange = (event: MediaQueryListEvent) => {
				reduced = event.matches;
				sync();
			};
			if (media !== null) {
				media.addEventListener("change", onMotionChange);
				disposer.defer(() =>
					media.removeEventListener("change", onMotionChange),
				);
			}

			if (typeof ResizeObserver === "function") {
				const resizeObserver = new ResizeObserver(measure);
				resizeObserver.observe(box);
				disposer.defer(() => resizeObserver.disconnect());
			}

			if (typeof MutationObserver === "function") {
				// Theme changes toggle `class` on the root element without resizing the canvas.
				const themeObserver = new MutationObserver(() => {
					color = readColor(canvas);
					draw();
				});
				themeObserver.observe(document.documentElement, {
					attributes: true,
					attributeFilter: ["class"],
				});
				disposer.defer(() => themeObserver.disconnect());
			}

			disposer.defer(
				loop.events.on("frame", ({ dt }) => {
					const more = scroll.advance(dt.ms);
					draw();
					if (!more) {
						loop.stop();
					}
				}),
			);
			disposer.defer(dictation.events.on("changed", sync));

			measure();
			sync();
		},
		[dictation],
	);
	return (
		<span
			ref={frame}
			aria-hidden="true"
			className={cn(
				"relative block h-7 min-w-0 overflow-hidden",
				expanded ? "flex-1" : "w-32",
			)}
		>
			<canvas
				ref={strip}
				className="dictation-waveform absolute inset-0 block size-full opacity-70"
			/>
		</span>
	);
}

function readColor(element: Element): string {
	return getComputedStyle(element).color || "currentColor";
}

/**
 * What went wrong with the last take, above the box that took it until
 * the next one or a dismiss, in the box `by` names that took it: a blocked
 * mic with how to allow it on this device, a missing key with where to add
 * it, a take stopped on its own.
 */
export function DictationNotice({ by = COMPOSER }: { by?: string }) {
	const dictation = useContext(DictationContext);
	return dictation === null ? null : <Notice dictation={dictation} by={by} />;
}

function Notice({ dictation, by }: { dictation: Dictation; by: string }) {
	const phase = useReactive(dictation, (each) => each.state.phase, ["changed"]);
	const error = useReactive(dictation, (each) => each.state.error, ["changed"]);
	const cred = useReactive(dictation, (each) => each.state.cred, ["changed"]);
	const owner = useReactive(dictation, (each) => each.owner, ["changed"]);
	// Only the box that took it says what went wrong.
	if (error === undefined || owner !== by) {
		return null;
	}
	return (
		<div
			role="alert"
			className="dictation-notice flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 py-1.5 pr-1.5 pl-3.5 text-sm text-amber-700 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-400"
		>
			<div className="min-w-0 flex-1">
				<p>
					{error}{" "}
					{cred !== undefined && (
						<a href="#creds" className="underline underline-offset-2">
							Add it on Creds
						</a>
					)}
				</p>
				{phase === "denied" && <AllowMic />}
			</div>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				className="text-muted-foreground size-6 pointer-coarse:size-10 shrink-0 rounded-full"
				aria-label="Dismiss"
				onClick={() => dictation.dismiss()}
			>
				<XIcon className="size-3.5" />
			</Button>
		</div>
	);
}

/** How to unblock the mic on the device the page is open on. */
function AllowMic() {
	const os = useMemo(
		() =>
			Device.parse(navigator.userAgent, {
				touchPoints: navigator.maxTouchPoints,
			}).os,
		[],
	);
	return (
		<p className="text-muted-foreground mt-1">
			{os === "ios"
				? "In Safari, tap aA in the address bar, then Website Settings, and set Microphone to Allow. Then reload."
				: os === "android"
					? "In Chrome, tap the icon left of the address, then Permissions, and turn on Microphone. Then reload."
					: "Click the icon left of the address, allow the microphone, then reload."}
		</p>
	);
}
