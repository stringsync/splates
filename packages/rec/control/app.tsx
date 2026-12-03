import type { Eventful } from "core/events";
import { ReactiveExternalStore, useExternalStore } from "core/react";
import { Duration, SystemTimer, SystemWallClock } from "core/time";
import {
	Check,
	ChevronUp,
	Circle,
	Copy,
	Highlighter,
	Mic,
	MicOff,
	MoveUpRight,
	RefreshCw,
	Square,
	type Wifi,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { PanelState, SignalItem } from "./capture";
import { Button } from "./components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader } from "./components/ui/empty";
import { Kbd } from "./components/ui/kbd";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "./components/ui/tooltip";
import { LevelMeter } from "./level-meter";
import { cn } from "./lib/utils";
import { SIGNAL_KINDS, SIGNAL_TONES, type SignalTone } from "./signal-tones";
import { type CopyFn, ZeroState } from "./zero-state";

const wall = new SystemWallClock();
const timer = new SystemTimer();

/** Control surface the panel UI subscribes to and drives. */
export interface PanelCapture extends Eventful<{ change: PanelState }> {
	readonly state: PanelState;
	start(): void;
	stop(): Promise<void>;
	remark(text: string): void;
	setMicEnabled(enabled: boolean): void;
	chooseMic(label: string): void;
	openMicSettings(): void;
	rerollName(): void;
	toggleClip(id: number): void;
}

/** The control panel: zero state or live events above, and the timer, mic, laser and Start or Stop along the bottom. */
export function App({
	capture,
	copy = copyText,
}: {
	capture: PanelCapture;
	copy?: CopyFn;
}) {
	const store = useMemo(
		() =>
			new ReactiveExternalStore(capture, (source) => source.state, ["change"]),
		[capture],
	);
	const state = useExternalStore(store);
	const recording = state.phase === "recording";
	const staged = state.phase === "staged";
	return (
		<TooltipProvider>
			<div className="flex h-full flex-col">
				<div className="flex shrink-0 items-center gap-1 border-b py-1.5 pr-1.5 pl-3">
					<span
						className="min-w-0 flex-1 truncate font-mono text-sm"
						title={state.name}
					>
						{state.name ?? "Connecting…"}
					</span>
					{staged && state.name ? (
						<RerollNameButton onReroll={() => capture.rerollName()} />
					) : null}
					{state.name ? <CopyNameButton name={state.name} copy={copy} /> : null}
				</div>
				{staged ? (
					<ZeroState
						state={state}
						onToggleClip={(id) => capture.toggleClip(id)}
						copy={copy}
					/>
				) : state.signals.length > 0 || state.speaking !== null ? (
					<ul className="flex-1 divide-y overflow-y-auto">
						{state.speaking !== null && <SpeakingRow text={state.speaking} />}
						{state.signals.map((item) => (
							<SignalRow
								key={item.id}
								item={item}
								startedAt={state.startedAt}
							/>
						))}
					</ul>
				) : (
					<Empty className="flex-1">
						<EmptyHeader>
							<EmptyDescription>
								{state.phase === "saving"
									? "Saving…"
									: "Events will show up here as rec notices them."}
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				)}
				{state.status && state.phase !== "saving" && (
					<p
						className="truncate px-4 pb-2 text-xs text-muted-foreground"
						title={state.status}
					>
						{state.status}
					</p>
				)}
				{recording && <RemarkInput capture={capture} />}
				<AnnotationStrip state={state} />
				<div className="border-t">
					{state.mic !== "none" && state.mic !== "off" && (
						<LevelMeter level={state.level} className="mx-3 mt-3" />
					)}
					<div className="flex items-center gap-2 px-3 py-3">
						<Clock state={state} />
						<MicIndicator state={state} capture={capture} />
						{recording ||
						state.phase === "starting" ||
						state.phase === "saving" ? (
							<Button
								className="ml-auto rounded-full"
								variant="secondary"
								disabled={!recording}
								onClick={() => void capture.stop()}
							>
								<Square className="size-3 fill-destructive text-destructive" />
								Stop
							</Button>
						) : (
							<Button
								className="ml-auto rounded-full"
								variant="destructive"
								onClick={() => capture.start()}
							>
								<Circle className="size-3 fill-current" />
								Start
							</Button>
						)}
					</div>
				</div>
			</div>
		</TooltipProvider>
	);
}

/** A line to type a remark into while recording; Enter sends it, marked as typed. */
function RemarkInput({ capture }: { capture: PanelCapture }) {
	const [text, setText] = useState("");
	return (
		<form
			className="shrink-0 border-t px-3 py-2"
			onSubmit={(event) => {
				event.preventDefault();
				capture.remark(text);
				setText("");
			}}
		>
			<input
				className="w-full rounded-md border bg-transparent px-2 py-1 text-sm outline-none focus:ring-1"
				placeholder="Type a remark, press Enter"
				value={text}
				onChange={(event) => setText(event.target.value)}
			/>
		</form>
	);
}

/** Copies text, falling back to a selected textarea when the clipboard API refuses (as in a frame without permission). */
async function copyText(text: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(text);
		return;
	} catch {
		const area = document.createElement("textarea");
		area.value = text;
		area.style.position = "fixed";
		area.style.opacity = "0";
		document.body.appendChild(area);
		area.select();
		const ok = document.execCommand("copy");
		area.remove();
		if (!ok) {
			throw new Error("copy failed");
		}
	}
}

/** Asks the server for a fresh unused random name while idle. */
function RerollNameButton({ onReroll }: { onReroll: () => void }) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label="New random name"
					onClick={onReroll}
				>
					<RefreshCw className="text-muted-foreground" />
				</Button>
			</TooltipTrigger>
			<TooltipContent>New random name</TooltipContent>
		</Tooltip>
	);
}

/** Copies the recording's name to the clipboard, showing a check for a moment. */
function CopyNameButton({ name, copy }: { name: string; copy: CopyFn }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) {
			return;
		}
		const pending = timer.setTimeout(() => setCopied(false), Duration.ms(1500));
		return () => pending.dispose();
	}, [copied]);
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label="Copy name"
					onClick={() => {
						void copy(name).then(() => setCopied(true));
					}}
				>
					{copied ? (
						<Check className="text-success" />
					) : (
						<Copy className="text-muted-foreground" />
					)}
				</Button>
			</TooltipTrigger>
			<TooltipContent>{copied ? "Copied" : "Copy name"}</TooltipContent>
		</Tooltip>
	);
}

/** The recording dot and how long the recording has run. */
function Clock({ state }: { state: PanelState }) {
	const recording = state.phase === "recording";
	const [now, setNow] = useState(() => wall.now());
	useEffect(() => {
		if (!recording) {
			return;
		}
		const tick = timer.setInterval(() => setNow(wall.now()), Duration.ms(250));
		return () => tick.dispose();
	}, [recording]);
	const secs = recording
		? Math.max(0, Math.floor((now - state.startedAt) / 1000))
		: 0;
	return (
		<div className="flex items-center gap-2 pr-1">
			<span
				className={cn(
					"size-2.5 rounded-full bg-muted-foreground/50",
					recording &&
						"bg-destructive shadow-[0_0_0_4px] shadow-destructive/20",
				)}
			/>
			<span
				className={cn(
					"font-mono text-lg tabular-nums",
					!recording && "text-muted-foreground",
				)}
			>
				{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
			</span>
		</div>
	);
}

/** The mic button and its menu, whose level meter shows the chosen mic; red and a way to Settings when it is not. */
function MicIndicator({
	state,
	capture,
}: {
	state: PanelState;
	capture: PanelCapture;
}) {
	if (state.mic === "none") {
		return (
			<div className="flex h-8 items-center gap-1.5 rounded-md bg-secondary px-2.5 text-muted-foreground">
				<MicOff className="size-4" />
				<span className="text-xs">No mic</span>
			</div>
		);
	}
	if (state.mic === "off") {
		return (
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						size="sm"
						variant="ghost"
						className="bg-destructive/10 text-destructive hover:bg-destructive/20 hover:text-destructive"
						onClick={() => capture.openMicSettings()}
					>
						<MicOff />
						Off
					</Button>
				</TooltipTrigger>
				<TooltipContent>
					No microphone: click to allow the microphone
				</TooltipContent>
			</Tooltip>
		);
	}
	const muted = state.mic === "muted";
	const locked = state.phase === "recording";
	return (
		<DropdownMenu>
			<Tooltip>
				<TooltipTrigger asChild>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							disabled={locked}
							className={cn(
								"flex h-8 items-center gap-1.5 rounded-md bg-secondary px-2.5 disabled:cursor-default",
								muted ? "text-muted-foreground" : "text-foreground",
							)}
						>
							{muted ? (
								<MicOff className="size-4" />
							) : (
								<Mic className="size-4" />
							)}
							{muted && <span className="text-xs">Muted</span>}
							<ChevronUp className="size-3 opacity-60" />
						</button>
					</DropdownMenuTrigger>
				</TooltipTrigger>
				<TooltipContent>
					{muted
						? "Recording without audio: choose a microphone"
						: (state.device ?? "Opening the mic…")}
				</TooltipContent>
			</Tooltip>
			<DropdownMenuContent side="top" align="start">
				<DropdownMenuLabel>Microphone</DropdownMenuLabel>
				<LevelMeter level={muted ? 0 : state.level} className="mx-2 mb-2" />
				{state.devices.map((label) => (
					<DropdownMenuItem
						key={label}
						onSelect={() => capture.chooseMic(label)}
					>
						<Check
							className={cn(label !== state.device || muted ? "invisible" : "")}
						/>
						<span className="truncate">{label}</span>
					</DropdownMenuItem>
				))}
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={() => capture.setMicEnabled(muted)}>
					{muted ? <Mic /> : <MicOff />}
					{muted ? "Unmute" : "Mute (record without audio)"}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** The Splates-style arrow and box strip above the bottom bar: lights up while Option or Option+Command is held in the page. */
function AnnotationStrip({ state }: { state: PanelState }) {
	const arrow = state.laser === "arrow";
	const box = state.laser === "box";
	const hint = arrow ? "Drawing arrow…" : box ? "Drawing box…" : "Hold & move";
	return (
		<div className="flex shrink-0 items-center justify-between gap-2 border-t bg-card px-3 py-1.5">
			<div className="inline-flex items-center gap-0.5 rounded-lg bg-secondary p-0.5">
				<Tooltip>
					<TooltipTrigger asChild>
						<div
							className={cn(
								"inline-flex h-6.5 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground",
								arrow &&
									"bg-[#ff1f8f] text-white shadow-[0_1px_6px_rgba(255,31,143,0.45)]",
							)}
						>
							<MoveUpRight className="size-3.5" />
							<span>Arrow</span>
							<Kbd
								className={cn(
									"h-4.5 min-w-4.5 bg-foreground/8 text-[11px] text-muted-foreground",
									arrow && "bg-white/20 text-white",
								)}
							>
								⌥
							</Kbd>
						</div>
					</TooltipTrigger>
					<TooltipContent>
						Hold Option and move the pointer to draw an arrow
					</TooltipContent>
				</Tooltip>
				<Tooltip>
					<TooltipTrigger asChild>
						<div
							className={cn(
								"inline-flex h-6.5 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground",
								box &&
									"bg-[#ff1f8f] text-white shadow-[0_1px_6px_rgba(255,31,143,0.45)]",
							)}
						>
							<Square className="size-3.5" />
							<span>Box</span>
							<Kbd
								className={cn(
									"h-4.5 min-w-4.5 bg-foreground/8 text-[11px] text-muted-foreground",
									box && "bg-white/20 text-white",
								)}
							>
								⌥⌘
							</Kbd>
						</div>
					</TooltipTrigger>
					<TooltipContent>
						Hold Option + Command and move the pointer to draw a box
					</TooltipContent>
				</Tooltip>
			</div>
			<span
				className={cn(
					"truncate text-[11.5px] text-muted-foreground",
					(arrow || box) && "font-medium text-[#ff69b4]",
				)}
			>
				{hint}
			</span>
		</div>
	);
}

/** One event: its thumbnail, or its icon, with the time over a corner, then a dot and title and the detail. */
function SignalRow({
	item,
	startedAt,
}: {
	item: SignalItem;
	startedAt: number;
}) {
	const { tone } = SIGNAL_KINDS[item.kind];
	const icon =
		item.kind === "highlight"
			? item.shape === "box"
				? Square
				: item.shape === "arrow"
					? MoveUpRight
					: Highlighter
			: SIGNAL_KINDS[item.kind].icon;
	const secs = Math.max(0, Math.floor((item.at - startedAt) / 1000));
	return (
		<EventRow
			icon={icon}
			tone={tone}
			title={item.title}
			detail={item.detail}
			thumbnail={item.thumbnail}
			badge={`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`}
			wrap={item.kind === "speech"}
		/>
	);
}

/** The words being said now, pinned above the events and shaped like one of them. */
function SpeakingRow({ text }: { text: string }) {
	return (
		<EventRow
			icon={Mic}
			tone="error"
			title="Listening"
			detail={text === "" ? "…" : text}
			badge="live"
			wrap
			live
		/>
	);
}

/** The one shape every row has: a box the size of a screenshot, with a badge in its corner. */
function EventRow({
	icon: Icon,
	tone,
	title,
	detail,
	thumbnail,
	badge,
	wrap,
	live,
}: {
	icon: typeof Wifi;
	tone: SignalTone;
	title: string;
	detail: string;
	thumbnail?: string;
	badge: string;
	/** Let the detail run to three lines, for what was said. */
	wrap?: boolean;
	live?: boolean;
}) {
	return (
		<li className="flex min-h-16 items-center gap-3 px-3 py-1.5">
			<div className="relative flex h-10 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-muted">
				{thumbnail ? (
					<img src={thumbnail} alt="" className="size-full object-cover" />
				) : (
					<Icon
						className={cn(
							"size-4 text-muted-foreground",
							live && "animate-pulse text-destructive",
						)}
					/>
				)}
				<span className="absolute right-0.5 bottom-0.5 rounded-sm bg-black/70 px-1 font-mono text-[10px] leading-4 tabular-nums text-foreground">
					{badge}
				</span>
			</div>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-1.5">
					<span
						className={cn(
							"size-2 shrink-0 rounded-full",
							SIGNAL_TONES[tone].dot,
							live && "animate-pulse",
						)}
					/>
					<span className="truncate text-sm font-medium">{title}</span>
				</div>
				<p
					className={cn(
						"text-xs text-muted-foreground",
						wrap ? "line-clamp-3" : "truncate",
					)}
					title={detail}
				>
					{detail}
				</p>
			</div>
		</li>
	);
}
