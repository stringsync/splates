import { Duration, SystemTimer } from "core/time";
import {
	AlertCircle,
	Check,
	ChevronUp,
	Copy,
	Folder,
	Loader2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "./components/ui/tooltip";
import { cn } from "./lib/utils";
import type { ClipEvent, PanelState, RecordedClip } from "./panel-store";
import { signalToneDot } from "./signal-tones";

const timer = new SystemTimer();

export type CopyFn = (text: string) => Promise<void>;

/** Formats a clip duration or event offset in whole seconds as `m:ss`. */
export function formatDuration(seconds: number): string {
	const safe = Math.max(0, Math.floor(seconds));
	return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

/** Formats the captured event count for a saved clip subtitle. */
export function formatEventCount(count: number): string {
	return count === 1 ? "1 event" : `${count} events`;
}

/** Compact one-line label for an event in an expanded clip preview. */
export function formatClipEvent(event: ClipEvent): string {
	if (event.kind === "request-failed" && event.detail !== "") {
		return event.detail;
	}
	return event.detail !== "" ? `${event.title} · ${event.detail}` : event.title;
}

/** Human-readable mic label for the Next Recording context block. */
export function formatMicSummary(state: PanelState): string {
	switch (state.mic) {
		case "none":
			return "No mic";
		case "off":
			return "Off";
		case "muted":
			return "Muted";
		case "on":
			return state.device ?? "On";
		case "unknown":
			return "Opening…";
	}
}

/** Zero state shown whenever idle: next recording context above inline session history. */
export function ZeroState({
	state,
	onToggleClip,
	copy,
}: {
	state: PanelState;
	onToggleClip: (id: number) => void;
	copy: CopyFn;
}) {
	const followingText = state.following.join(", ");
	const micText = formatMicSummary(state);

	return (
		<div className="flex-1 overflow-y-auto">
			<section className="border-b px-3 py-3">
				<h2 className="mb-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
					Next recording
				</h2>
				<dl className="space-y-1.5 text-xs">
					<div className="flex items-baseline justify-between gap-3">
						<dt className="shrink-0 text-muted-foreground">Following</dt>
						<dd
							className="min-w-0 truncate text-right text-foreground"
							title={followingText}
						>
							{followingText}
						</dd>
					</div>
					<div className="flex items-baseline justify-between gap-3">
						<dt className="shrink-0 text-muted-foreground">Mic</dt>
						<dd
							className="min-w-0 truncate text-right text-foreground"
							title={micText}
						>
							{micText}
						</dd>
					</div>
				</dl>
			</section>
			{state.history.length > 0 && (
				<section>
					<h2 className="border-b px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
						Recorded this session · {state.history.length}
					</h2>
					<ul className="divide-y border-b">
						{state.history.map((clip) => {
							const expanded = state.expandedClipId === clip.id;
							return (
								<ClipRow
									key={clip.id}
									clip={clip}
									expanded={expanded}
									onToggle={() => onToggleClip(clip.id)}
									copy={copy}
								/>
							);
						})}
					</ul>
				</section>
			)}
		</div>
	);
}

function clipSubtitle(clip: RecordedClip): string {
	switch (clip.status) {
		case "processing":
			return "Processing…";
		case "saved":
			return `Saved · ${formatDuration(clip.durationSec)} · ${formatEventCount(clip.events.length)}`;
		case "failed":
			return clip.error ?? "Failed";
	}
}

function ClipStatusIcon({ status }: { status: RecordedClip["status"] }) {
	switch (status) {
		case "processing":
			return (
				<Loader2
					className="size-4 shrink-0 animate-spin text-muted-foreground"
					aria-label="Processing"
				/>
			);
		case "saved":
			return (
				<Check className="size-4 shrink-0 text-success" aria-label="Saved" />
			);
		case "failed":
			return (
				<AlertCircle
					className="size-4 shrink-0 text-destructive"
					aria-label="Failed"
				/>
			);
	}
}

function ClipRow({
	clip,
	expanded,
	onToggle,
	copy,
}: {
	clip: RecordedClip;
	expanded: boolean;
	onToggle: () => void;
	copy: CopyFn;
}) {
	const subtitle = clipSubtitle(clip);
	return (
		<li>
			<div className="flex items-center gap-2 px-3 py-2.5">
				<button
					type="button"
					className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
					aria-expanded={expanded}
					onClick={onToggle}
				>
					<ClipStatusIcon status={clip.status} />
					<div className="min-w-0 flex-1">
						<div className="truncate font-mono text-sm text-foreground">
							{clip.name}
						</div>
						<div
							className={cn(
								"truncate text-xs text-muted-foreground",
								clip.status === "failed" && "text-destructive/90",
							)}
							title={subtitle}
						>
							{subtitle}
						</div>
					</div>
				</button>
				{expanded ? (
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label={`Collapse ${clip.name}`}
						onClick={onToggle}
					>
						<ChevronUp className="size-4 text-muted-foreground" />
					</Button>
				) : (
					<QuickCopyButton text={clip.name} copy={copy} />
				)}
			</div>
			{expanded && (
				<div className="pr-3 pb-3 pl-9">
					<div className="rounded-md border bg-card/60 px-2.5 py-2">
						{clip.events.length > 0 ? (
							<ul className="max-h-40 space-y-1.5 overflow-y-auto">
								{clip.events.map((event) => {
									const label = formatClipEvent(event);
									return (
										<li
											key={event.id}
											className="flex items-center gap-2 text-xs"
										>
											<span
												className={cn(
													"size-1.5 shrink-0 rounded-full",
													signalToneDot(event.kind),
												)}
											/>
											<span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
												{formatDuration(event.offsetSec)}
											</span>
											<span
												className="min-w-0 truncate text-foreground/90"
												title={label}
											>
												{label}
											</span>
										</li>
									);
								})}
							</ul>
						) : (
							<p className="text-xs text-muted-foreground">
								No notable events captured.
							</p>
						)}
					</div>
					<div className="mt-2 flex flex-wrap items-center gap-1.5">
						<CopyPillButton
							text={clip.name}
							icon={Copy}
							label="Copy name"
							copy={copy}
						/>
						{clip.dir ? (
							<CopyPillButton
								text={clip.dir}
								icon={Folder}
								label="Copy path"
								copy={copy}
							/>
						) : null}
					</div>
				</div>
			)}
		</li>
	);
}

function QuickCopyButton({ text, copy }: { text: string; copy: CopyFn }) {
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
					aria-label={`Copy ${text}`}
					onClick={() => {
						void copy(text).then(() => setCopied(true));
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

function CopyPillButton({
	text,
	icon: Icon,
	label,
	copy,
}: {
	text: string;
	icon: typeof Copy;
	label: string;
	copy: CopyFn;
}) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) {
			return;
		}
		const pending = timer.setTimeout(() => setCopied(false), Duration.ms(1500));
		return () => pending.dispose();
	}, [copied]);
	return (
		<button
			type="button"
			className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-secondary/50 px-2.5 text-xs text-foreground transition-colors hover:bg-secondary"
			onClick={() => {
				void copy(text).then(() => setCopied(true));
			}}
		>
			{copied ? (
				<Check className="size-3.5 text-success" />
			) : (
				<Icon className="size-3.5 text-muted-foreground" />
			)}
			<span>{copied ? "Copied" : label}</span>
		</button>
	);
}
