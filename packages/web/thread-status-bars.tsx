import type { ConversationState } from "@splates/server/conversations";
import { Duration, SystemWallClock } from "core/time";
import { ClockIcon, TriangleAlertIcon, WalletIcon } from "lucide-react";
import { type JSX, useEffect, useState } from "react";
import { useExpect, usePendingConversation } from "./expecting";
import { useNow } from "./hooks/use-now";
import { quietTitle, stopTurn, useQuiet } from "./quiet";
import type { Refuse } from "./refusal";
import { PAUSE_WITHIN } from "./thread-actions";
import { ThreadBar } from "./thread-bar";

const wallClock = new SystemWallClock();

/**
 * Above a conversation's composer while its running agent has gone quiet
 * long enough that it may be stuck, offering a direct `Stop turn` action.
 */
export function PossiblyStuckBar({
	conversation,
	refused,
}: {
	conversation: ConversationState;
	refused: Refuse;
}): JSX.Element | null {
	const quiet = useQuiet(conversation);
	const expect = useExpect();
	const pending = usePendingConversation(conversation.id);
	if (quiet === null) {
		return null;
	}
	return (
		<aside aria-label="Possibly stuck" data-slot="possibly-stuck-bar">
			<ThreadBar
				Icon={TriangleAlertIcon}
				iconTone="warning"
				title={quietTitle(quiet)}
				cta="Stop turn"
				ctaKind="action"
				disabled={pending}
				onPress={() => stopTurn(conversation, expect, refused)}
				label={
					<span className="flex min-w-0 items-baseline gap-1.5">
						<span className="shrink-0 font-medium">Possibly stuck</span>
						{quiet.running !== null && (
							<span className="hidden min-w-0 truncate text-muted-foreground text-xs @min-[28rem]:inline">
								· {quiet.running}
							</span>
						)}
						<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
							· quiet {quiet.for}
						</span>
					</span>
				}
			/>
		</aside>
	);
}

/**
 * Above a conversation's composer when a worker budget hard stop paused it,
 * naming the budget reason and offering a direct `Resume` action shared with
 * the Widgets drawer.
 */
export function BudgetPauseBar({
	conversation,
	resuming,
	onResume,
}: {
	conversation: ConversationState;
	resuming: boolean;
	onResume: () => void;
}): JSX.Element | null {
	const { budgetStop, status, archived, checkpoint } = conversation;
	if (
		budgetStop === null ||
		status === "running" ||
		archived ||
		checkpoint === "asked"
	) {
		return null;
	}
	const reason = budgetStop.trim();
	return (
		<aside aria-label="Worker budget pause" data-slot="budget-pause-bar">
			<ThreadBar
				Icon={WalletIcon}
				iconTone="warning"
				title={
					reason !== ""
						? `Paused by worker budget: ${reason}`
						: "Paused by worker budget"
				}
				cta="Resume"
				ctaKind="action"
				disabled={resuming}
				onPress={onResume}
				label={
					<span className="flex min-w-0 items-baseline gap-1.5">
						<span className="shrink-0 font-medium">
							Paused by worker budget
						</span>
						{reason !== "" && (
							<span className="min-w-0 truncate text-muted-foreground text-xs">
								· {reason}
							</span>
						)}
					</span>
				}
			/>
		</aside>
	);
}

/**
 * Above a conversation's composer when a pause request has waited past
 * `PAUSE_WITHIN` without the agent checkpointing yet.
 */
export function SlowPauseBar({
	conversation,
}: {
	conversation: ConversationState;
}): JSX.Element | null {
	const active = conversation.pausing && conversation.checkpoint === "asked";
	const [started, setStarted] = useState<{
		id: string;
		at: number;
	} | null>(() =>
		active ? { id: conversation.id, at: wallClock.now() } : null,
	);
	useEffect(() => {
		if (!active) {
			setStarted(null);
			return;
		}
		setStarted((current) =>
			current !== null && current.id === conversation.id
				? current
				: { id: conversation.id, at: wallClock.now() },
		);
	}, [active, conversation.id]);
	const now = useNow(active, Duration.ms(500));
	if (!active || started === null || started.id !== conversation.id) {
		return null;
	}
	const elapsedMs = now - started.at;
	if (elapsedMs < PAUSE_WITHIN.ms) {
		return null;
	}
	const elapsed = formatElapsed(elapsedMs);
	return (
		<aside aria-label="Slow pause" data-slot="slow-pause-bar">
			<ThreadBar
				Icon={ClockIcon}
				iconTone="neutral"
				title={`Pausing… agent has not checkpointed yet (${elapsed})`}
				label={
					<span className="flex min-w-0 items-baseline gap-1.5">
						<span className="shrink-0 font-medium">Pausing…</span>
						<span className="min-w-0 truncate text-muted-foreground text-xs tabular-nums">
							<span className="@min-[28rem]:hidden">
								· no checkpoint yet ({elapsed})
							</span>
							<span className="hidden @min-[28rem]:inline">
								· agent has not checkpointed yet ({elapsed})
							</span>
						</span>
					</span>
				}
			/>
		</aside>
	);
}

/** Formats elapsed milliseconds as `3m` or `1h 5m`. */
function formatElapsed(ms: number): string {
	const mins = Math.max(0, Math.floor(ms / 60_000));
	return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
}
