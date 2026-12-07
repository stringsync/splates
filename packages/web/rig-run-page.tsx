import type { RunState, RunView } from "@splates/server/rigs/browser";
import { useReactive, useResource } from "core/react";
import {
	ChevronDownIcon,
	ChevronRightIcon,
	ExternalLinkIcon,
	RotateCcwIcon,
	RotateCwIcon,
	SquareIcon,
	XIcon,
} from "lucide-react";
import { type JSX, useEffect, useRef, useState } from "react";
import { renderAnsiLine } from "./ansi-line";
import { rigLogoUrl, runLog } from "./api/rigs";
import { Button } from "./components/ui/button";
import { Card, CardList } from "./components/ui/card";
import { cn } from "./lib/utils";
import { PageHeader, PageHeaderCta } from "./page-header";
import { RunDot } from "./rig-state";
import { type RunLogApi, RunLogReader } from "./run-log-reader";

const SERVER: RunLogApi = { runLog };

/**
 * Run `run` on its own page: a calm header with status, Restart and Stop (or Dismiss
 * and Start again once exited), clickable link rows, quiet metadata only when
 * present, and a theme-matched log that collapses to a one-line preview while
 * healthy and opens automatically while starting, unhealthy, or exited.
 */
export function RigRunPage({
	run,
	stopping = false,
	onStop,
	onRestart,
	onAgain,
	api = SERVER,
}: {
	run: RunView;
	/** Whether a stop request is in flight for this run. */
	stopping?: boolean;
	onStop: () => void;
	/** Stops the run and starts it again with the same options. */
	onRestart: () => Promise<void>;
	onAgain: () => void;
	/** Where it reads the log; the server's by default. */
	api?: RunLogApi;
}): JSX.Element {
	// The page is keyed by its run, so one reader serves it while open.
	const reader = useResource(() => new RunLogReader(api, run.id), [api]);
	useEffect(() => {
		const watching = reader.watch();
		return () => watching.dispose();
	}, [reader]);
	const lines = useReactive(reader, (each) => each.lines, ["changed"]);
	const [restarting, setRestarting] = useState(false);
	const isStopping = stopping || run.state === "stopping";
	const state: RunState = isStopping ? "stopping" : run.state;
	const [logOverride, setLogOverride] = useState<{
		state: RunState;
		open: boolean;
	} | null>(null);
	const logOpen =
		logOverride?.state === state ? logOverride.open : state !== "healthy";
	const log = useRef<HTMLDivElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: follow each new line while open
	useEffect(() => {
		const box = log.current;
		if (logOpen && box !== null) {
			box.scrollTop = box.scrollHeight;
		}
	}, [lines.length, logOpen]);
	const options = Object.entries(run.values)
		.map(([name, value]) => `${name}=${value}`)
		.join(" ");
	const exited = run.state === "exited";
	const meta = [
		run.preset !== null ? `Preset: ${run.preset}` : null,
		options !== "" ? options : null,
		run.tree !== "main" ? `Stops when ${run.tree} merges or is removed` : null,
	].filter((item): item is string => item !== null);
	const latest = latestLine(lines, run.lastLine);
	const count = lineCount(lines.length);

	return (
		<section
			aria-label={`Run of ${run.label} on ${run.tree}`}
			className="flex min-w-0 flex-col gap-5"
		>
			<PageHeader
				leading={
					run.logo ? (
						<img
							src={rigLogoUrl(run.group, run.rig)}
							alt=""
							className="-mr-1 size-10 shrink-0 rounded-[10px] border border-border bg-white object-contain p-1.5"
						/>
					) : undefined
				}
				title={run.label}
				description={<RunStatusLine run={run} state={state} />}
				primaryAction={
					exited ? (
						<div className="flex shrink-0 items-center gap-2">
							<Button
								variant="outline"
								size="sm"
								className="h-8 shrink-0 rounded-full px-3"
								onClick={onStop}
							>
								<XIcon aria-hidden className="size-3.5" />
								Dismiss
							</Button>
							<PageHeaderCta onClick={onAgain}>
								<RotateCcwIcon aria-hidden />
								Start again
							</PageHeaderCta>
						</div>
					) : (
						<div className="flex shrink-0 items-center gap-2">
							<Button
								variant="outline"
								size="sm"
								className="h-8 shrink-0 rounded-full px-3"
								disabled={restarting || isStopping}
								onClick={() => {
									setRestarting(true);
									void onRestart().finally(() => setRestarting(false));
								}}
							>
								<RotateCwIcon
									aria-hidden
									className={cn("size-3.5", restarting && "animate-spin")}
								/>
								{restarting ? "Restarting…" : "Restart"}
							</Button>
							<Button
								variant="outline"
								size="sm"
								className="h-8 shrink-0 rounded-full px-3 text-destructive hover:bg-destructive/5 hover:text-destructive"
								disabled={restarting || isStopping}
								onClick={onStop}
							>
								<SquareIcon aria-hidden className="size-2.5 fill-current" />
								{isStopping ? "Stopping…" : "Stop"}
							</Button>
						</div>
					)
				}
			/>
			{run.ports.length > 0 && (
				<div className="flex min-w-0 flex-col gap-2">
					<Card>
						<CardList>
							{run.ports.map((port, index) => (
								<PortRows
									key={port.name}
									port={port}
									named={run.ports.length > 1}
									slotEmoji={run.slot?.emoji ?? null}
									waitingForPublic={
										index === 0 && run.exposure === "self" && !exited
									}
								/>
							))}
						</CardList>
					</Card>
					{meta.length > 0 && (
						<p className="px-1 text-muted-foreground text-xs leading-relaxed">
							{meta.join(" · ")}
						</p>
					)}
				</div>
			)}
			{run.ports.length === 0 && meta.length > 0 && (
				<p className="px-1 text-muted-foreground text-xs leading-relaxed">
					{meta.join(" · ")}
				</p>
			)}
			<Card>
				<button
					type="button"
					aria-expanded={logOpen}
					onClick={() => setLogOverride({ state, open: !logOpen })}
					className={cn(
						"interactive-surface flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
						logOpen && "border-b",
					)}
				>
					<span className="shrink-0 font-medium text-foreground">Log</span>
					<span className="min-w-0 flex-1 truncate font-mono text-muted-foreground text-xs">
						{logOpen ? "" : latest}
					</span>
					{count !== null && (
						<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
							{count}
						</span>
					)}
					{logOpen ? (
						<ChevronDownIcon
							aria-hidden
							className="size-4 shrink-0 text-muted-foreground"
						/>
					) : (
						<ChevronRightIcon
							aria-hidden
							className="size-4 shrink-0 text-muted-foreground"
						/>
					)}
				</button>
				{logOpen && (
					<div
						ref={log}
						className="h-[40dvh] min-h-48 overflow-auto bg-muted/40 p-3.5 font-mono text-[11.5px] text-foreground leading-relaxed"
					>
						{lines.length === 0 ? (
							<p className="text-muted-foreground">Nothing logged yet.</p>
						) : (
							lines.map((line) => <LogLine key={line.n} text={line.text} />)
						)}
					</div>
				)}
			</Card>
		</section>
	);
}

/** Quiet inline status line: dot, state label, branch, and health check. */
function RunStatusLine({
	run,
	state,
}: {
	run: RunView;
	state: RunState;
}): JSX.Element {
	const label =
		state === "exited"
			? `Exited${run.exitCode === null ? "" : ` ${run.exitCode}`}`
			: state === "stopping"
				? "Stopping…"
				: state === "unhealthy"
					? "Unhealthy"
					: state === "starting"
						? "Starting…"
						: "Healthy";
	const tone =
		state === "exited"
			? "text-destructive"
			: state === "unhealthy"
				? "text-warning"
				: undefined;
	return (
		<span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
			<RunDot state={state} />
			<span className="truncate">
				<span className={tone}>{label}</span>
				{" · "}
				<span className="font-mono text-[12.5px]">{run.tree}</span>
				{run.health !== null && state !== "exited" && state !== "stopping"
					? ` · ${run.health}`
					: ""}
			</span>
		</span>
	);
}

/** A port's clickable rows: public (or waiting) above local. */
function PortRows({
	port,
	named,
	slotEmoji,
	waitingForPublic,
}: {
	port: RunView["ports"][number];
	named: boolean;
	slotEmoji: string | null;
	waitingForPublic: boolean;
}): JSX.Element {
	const labelClass = cn(
		"shrink-0 text-muted-foreground text-xs",
		!named && "w-12",
	);
	return (
		<>
			{port.remote !== null && (
				<li>
					<a
						href={port.remote}
						target="_blank"
						rel="noreferrer"
						className="interactive-surface flex min-h-12 items-center gap-3 px-4 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
					>
						<span className={labelClass}>
							{named ? `${port.name} · Public` : "Public"}
						</span>
						<span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium">
							{slotEmoji !== null && (
								<span aria-hidden="true" className="shrink-0">
									{slotEmoji}
								</span>
							)}
							<span className="truncate">{bare(port.remote)}</span>
						</span>
						<ExternalLinkIcon
							aria-hidden
							className="size-3.5 shrink-0 text-muted-foreground"
						/>
					</a>
				</li>
			)}
			{port.remote === null && waitingForPublic && (
				<li className="flex min-h-12 items-center gap-3 px-4 py-2.5 text-sm">
					<span className={labelClass}>
						{named ? `${port.name} · Public` : "Public"}
					</span>
					<span className="text-muted-foreground text-xs">
						Waiting for URL…
					</span>
				</li>
			)}
			<li>
				<a
					href={port.local}
					target="_blank"
					rel="noreferrer"
					className="interactive-surface flex min-h-12 items-center gap-3 px-4 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
				>
					<span className={labelClass}>
						{named ? `${port.name} · Local` : "Local"}
					</span>
					<span className="min-w-0 flex-1 truncate font-medium font-mono text-[13px]">
						{bare(port.local)}
					</span>
					<ExternalLinkIcon
						aria-hidden
						className="size-3.5 shrink-0 text-muted-foreground"
					/>
				</a>
			</li>
		</>
	);
}

const TONES: Record<number, string> = {
	31: "text-destructive",
	32: "text-success",
	33: "text-warning",
	34: "text-info",
	35: "text-foreground",
	36: "text-info",
	90: "text-muted-foreground",
};

function LogLine({ text }: { text: string }): JSX.Element {
	return (
		<div className="whitespace-pre-wrap break-words">
			{renderAnsiLine(text).map((span, index) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: a line's spans never move
					key={index}
					className={cn(
						span.fg !== null && TONES[span.fg],
						span.bold && "font-medium",
						span.dim && "text-muted-foreground",
					)}
				>
					{span.text}
				</span>
			))}
			{text === "" && " "}
		</div>
	);
}

/** Latest non-empty line stripped of ANSI sequences for the collapsed preview. */
function latestLine(
	lines: { n: number; text: string }[],
	fallback: string | null,
): string {
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		const text = plain(lines[index]?.text ?? "").trim();
		if (text !== "") {
			return text;
		}
	}
	if (fallback !== null) {
		const text = plain(fallback).trim();
		if (text !== "") {
			return text;
		}
	}
	return "Nothing logged yet.";
}

function lineCount(count: number): string | null {
	if (count === 0) {
		return null;
	}
	return count === 1 ? "1 line" : `${count} lines`;
}

/** `line` as plain text without ANSI escapes. */
function plain(line: string): string {
	return renderAnsiLine(line)
		.map((span) => span.text)
		.join("");
}

/** `href` without its scheme, as a link reads on a small screen. */
function bare(href: string): string {
	return href.replace(/^https?:\/\//, "");
}
