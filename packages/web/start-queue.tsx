import type { QueueSpot } from "@splates/server/conversations";
import { Duration } from "core/time";
import { ChevronRightIcon, CircleAlertIcon, HourglassIcon } from "lucide-react";
import { type JSX, useContext, useState } from "react";
import { cn } from "#web/lib/utils.ts";
import { ApiError, moveQueued, retryQueuedStart } from "./api";
import { Board } from "./board";
import { useNow } from "./hooks/use-now";
import { usePendingWrites } from "./pending";
import { ThreadBar } from "./thread-bar";

/** `place` as a place in line: 1st, 2nd, 3rd, 4th. */
export function ordinal(place: number): string {
	const tens = place % 100;
	const suffix =
		tens >= 11 && tens <= 13
			? "th"
			: (["th", "st", "nd", "rd"][place % 10] ?? "th");
	return `${place}${suffix}`;
}

/** How long since `since`, an ISO time, as `4m` or `1h 5m`, up to `now`. */
function waited(since: string, now: number): string {
	const mins = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
	if (mins < 1) {
		return "under a minute";
	}
	return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

/**
 * Moves conversation `id` to `position` in the queue, keeping why it was
 * refused, as when it started meanwhile.
 */
function useMove(): {
	move: (id: string, position: number) => void;
	/** Whether conversation `id` has a move on its way: held until it answers. */
	moving: (id: string) => boolean;
	error: string | null;
} {
	const [error, setError] = useState<string | null>(null);
	const writes = usePendingWrites();
	return {
		error,
		moving: writes.pending,
		move: (id, position) => {
			if (writes.pending(id)) {
				return;
			}
			setError(null);
			writes
				.run(id, () => moveQueued(id, position))
				.catch((caught: unknown) =>
					setError(
						caught instanceof ApiError ? caught.message : String(caught),
					),
				);
		},
	};
}

/** How long a wait goes before the page calls it longer than usual. */
export const QUEUE_LATE = Duration.mins(1);

/**
 * Whether the wait at `spot` wants the person by `now`: at once for a start
 * refused or a blocker removed, past `QUEUE_LATE` for any other but one on a
 * blocker still open, which is meant to wait.
 */
export function queueWantsYou(spot: QueueSpot, now: number): boolean {
	if (spot.reason.startsWith("needs you") || spot.reason.startsWith(REFUSED)) {
		return true;
	}
	return (
		!spot.reason.startsWith("waits on") &&
		now - Date.parse(spot.since) >= QUEUE_LATE.ms
	);
}

/** How the queue's runner begins the reason for a start it was refused. */
const REFUSED = "could not start: ";

/** The task numbers `reason` names, as in "waits on #3, #4". */
function numbersIn(reason: string): number[] {
	return [...reason.matchAll(/#(\d+)/g)].map(([, id]) => Number(id));
}

/**
 * Why a conversation at `spot` waits, held for queued task `held` or else in
 * the line to start, having waited `span`.
 */
function waitSays(spot: QueueSpot, _held: number | null, span: string): string {
	const { reason } = spot;
	if (reason === "starting") {
		return `Its task is starting, readying a worktree and installing. It has been at it ${span}.`;
	}
	if (reason.startsWith("waits on")) {
		const ids = numbersIn(reason).map((id) => `#${id}`);
		return `It waits on ${ids.join(", ")} to land first, and starts once ${ids.length === 1 ? "it does" : "they do"}.`;
	}
	if (reason.startsWith("needs you")) {
		const ids = numbersIn(reason).map((id) => `#${id}`);
		return `${ids.join(", ")}, which it waits on, ${ids.length === 1 ? "was" : "were"} removed, so it cannot start: unlink ${ids.length === 1 ? "it" : "them"}, or restore ${ids.length === 1 ? "it" : "them"}.`;
	}
	if (reason.startsWith(REFUSED)) {
		return `Its task could not start: ${reason.slice(REFUSED.length)}. Fix what that says, then retry.`;
	}
	if (reason === "paused") {
		return `The queue is paused, so what splates starts on its own waits. It has waited ${span}, and starts once you resume it on the Queue page.`;
	}
	if (reason === "worker draining") {
		return `This machine's worker is draining, so it takes no new agents (as when it is being updated to the server's build). It has waited ${span}, and starts once a worker takes work again.`;
	}
	if (reason === "no worker up") {
		return `This machine's worker is not up. It has waited ${span}, and starts once it joins.`;
	}
	return `It ${reason}. It has waited ${span}.`;
}

/**
 * What to try for a wait at `spot` that wants the person, past
 * `QUEUE_LATE` or at once, held for queued task `held` or else in line to start:
 * a line on it, and what to do, or null when the banner already offers it.
 */
function lateSays(spot: QueueSpot, held: number | null): string | null {
	const { reason } = spot;
	if (reason.startsWith("needs you") || reason.startsWith(REFUSED)) {
		return null;
	}
	if (reason === "starting") {
		return "Taking longer than usual. A fresh install can take a few minutes; if the start fails, this says why.";
	}
	return held === null || reason === "worker draining" || reason === "paused"
		? "Taking longer than usual. The Queue page shows what waits and why."
		: null;
}

/** Compact elapsed duration for single-line queue bars, or null under a minute. */
function waitedShort(since: string, now: number): string | null {
	const mins = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
	if (mins < 1) {
		return null;
	}
	return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

/** Short label for a routine wait reason in the single-line `QueueBar`. */
function routineReasonLabel(reason: string): string {
	if (reason === "paused") {
		return "queue paused";
	}
	return reason;
}

/**
 * Above a conversation's composer while its agent waits to start on a worker
 * or is held for a queued task: a single-line `ThreadBar` for routine waits
 * and removed blockers, and an expandable detail tray with Retry for start
 * failures.
 */
export function QueueBar({
	id,
	spot,
	held,
}: {
	id: string;
	spot: QueueSpot;
	/** The queued task it is held for, or null for one in line to start. */
	held: number | null;
}): JSX.Element {
	const now = useNow();
	const board = useContext(Board);
	const { move, moving, error: moveError } = useMove();
	const { retry, retrying, error: retryError } = useRetry();
	const [expanded, setExpanded] = useState(false);
	const error = moveError ?? retryError;
	const wants = queueWantsYou(spot, now);
	const late = wants ? lateSays(spot, held) : null;
	const { reason } = spot;
	const [blocker] = numbersIn(reason);
	const says = waitSays(spot, held, waited(spot.since, now));
	const tooltip = late !== null ? `${says} ${late}` : says;

	if (reason.startsWith(REFUSED)) {
		const rawError = reason.slice(REFUSED.length).trim();
		const shortReason = rawError.split(/\r?\n/, 1)[0]?.trim() ?? "";
		return (
			<aside aria-label="Start queue" data-slot="queue-bar">
				<ThreadBar
					Icon={CircleAlertIcon}
					iconTone="destructive"
					title={tooltip}
					cta={expanded ? "Hide" : "Details"}
					ctaKind="toggle"
					expanded={expanded}
					onPress={() => setExpanded((was) => !was)}
					trailingAction={
						held !== null
							? {
									label: "Retry",
									disabled: retrying,
									onPress: () => retry(held),
								}
							: undefined
					}
					label={
						<span className="flex min-w-0 items-baseline gap-1.5">
							<span className="shrink-0 font-medium">Could not start</span>
							{shortReason !== "" && (
								<span className="min-w-0 truncate text-muted-foreground text-xs">
									· {shortReason}
								</span>
							)}
						</span>
					}
				>
					<div className="flex flex-col gap-2.5 px-4 py-3 text-xs">
						<pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-muted/75 px-3 py-2 font-mono text-foreground select-text">
							{rawError}
						</pre>
						<div className="flex items-center justify-between gap-3">
							<span className="min-w-0 text-muted-foreground">
								Fix what that says, then retry.
							</span>
							<a
								href="#tasks"
								className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground hover:underline"
							>
								Open Queue
								<ChevronRightIcon aria-hidden className="size-3.5" />
							</a>
						</div>
					</div>
				</ThreadBar>
				{error !== null && (
					<p className="mt-1 px-2 text-destructive text-xs">{error}</p>
				)}
			</aside>
		);
	}

	if (reason.startsWith("needs you")) {
		const removedIds = numbersIn(reason)
			.map((removed) => `#${removed}`)
			.join(", ");
		const openTask = held !== null && board.linked;
		return (
			<aside aria-label="Start queue" data-slot="queue-bar">
				<ThreadBar
					Icon={CircleAlertIcon}
					iconTone="destructive"
					title={tooltip}
					label={
						<span className="flex min-w-0 items-baseline gap-1.5">
							<span className="shrink-0 font-medium">
								{removedIds !== ""
									? `Blocked by removed ${removedIds}`
									: "Blocked by removed task"}
							</span>
							<span className="hidden min-w-0 truncate text-muted-foreground text-xs @min-[28rem]:inline">
								· unlink or restore to start
							</span>
						</span>
					}
					cta={openTask ? `Open #${held}` : "Open Queue"}
					ctaKind="navigation"
					onPress={openTask ? () => board.open(held) : undefined}
					href={openTask ? undefined : "#tasks"}
				/>
			</aside>
		);
	}

	const isWarningWait =
		wants ||
		reason === "paused" ||
		reason === "worker draining" ||
		reason === "no worker up";
	const elapsed = reason.startsWith("waits on")
		? null
		: waitedShort(spot.since, now);
	const canStartNext = held === null && spot.position > 1;
	const canOpenBlocker =
		!canStartNext &&
		reason.startsWith("waits on") &&
		blocker !== undefined &&
		board.linked;
	const canOpenQueue =
		!canStartNext &&
		!canOpenBlocker &&
		((wants && reason !== "starting") ||
			reason === "paused" ||
			reason === "worker draining" ||
			reason === "no worker up");

	return (
		<aside aria-label="Start queue" data-slot="queue-bar">
			<ThreadBar
				Icon={HourglassIcon}
				iconTone={isWarningWait ? "warning" : "info"}
				title={tooltip}
				label={
					<span className="flex min-w-0 items-baseline gap-1.5">
						<span className="shrink-0 font-medium">Waiting to start</span>
						<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
							· {ordinal(spot.position)} of {spot.of}
						</span>
						<span className="min-w-0 truncate text-muted-foreground text-xs">
							· {routineReasonLabel(reason)}
						</span>
						{elapsed !== null && (
							<span className="hidden shrink-0 text-muted-foreground text-xs tabular-nums @min-[26rem]:inline">
								· {elapsed}
							</span>
						)}
					</span>
				}
				cta={
					canStartNext
						? "Start next"
						: canOpenBlocker
							? `Open #${blocker}`
							: canOpenQueue
								? "Open Queue"
								: undefined
				}
				ctaKind={canStartNext ? "action" : "navigation"}
				disabled={canStartNext ? moving(id) : undefined}
				onPress={
					canStartNext
						? () => move(id, 1)
						: canOpenBlocker
							? () => board.open(blocker)
							: undefined
				}
				href={canOpenQueue ? "#tasks" : undefined}
			/>
			{error !== null && (
				<p className="mt-1 px-2 text-destructive text-xs">{error}</p>
			)}
		</aside>
	);
}

/**
 * Tries a queued task's refused start again, keeping why that was refused
 * in turn, and whether one is under way.
 */
function useRetry(): {
	retry: (todo: number) => void;
	retrying: boolean;
	error: string | null;
} {
	const [retrying, setRetrying] = useState(false);
	const [error, setError] = useState<string | null>(null);
	return {
		retrying,
		error,
		retry: (todo) => {
			setRetrying(true);
			setError(null);
			retryQueuedStart(todo)
				.catch((caught: unknown) =>
					setError(
						caught instanceof ApiError ? caught.message : String(caught),
					),
				)
				.finally(() => setRetrying(false));
		},
	};
}

/**
 * Where a conversation waits in the queue, for a mark on its task's row:
 * its place in line, with why in its title, in the warning's color once the
 * wait wants the person.
 */
export function QueueMark({ spot }: { spot: QueueSpot }): JSX.Element {
	const wants = queueWantsYou(spot, useNow());
	return (
		<span
			role="img"
			aria-label={`${ordinal(spot.position)} in line to start`}
			title={`${ordinal(spot.position)} of ${spot.of} in line: ${spot.reason}${wants ? ". Taking longer than usual: open it for what to try." : ""}`}
			className={cn(
				"inline-flex items-center gap-0.5 whitespace-nowrap text-xs tabular-nums",
				wants ? "text-warning" : "text-muted-foreground",
			)}
		>
			<HourglassIcon className="size-3" />
			{spot.position}
		</span>
	);
}
