import type { Message } from "@splates/server/conversations";
import { Duration, SystemTimer, SystemWallClock } from "core/time";
import { ClockIcon } from "lucide-react";
import {
	createContext,
	type JSX,
	useContext,
	useEffect,
	useState,
} from "react";
import { Button } from "#web/components/ui/button.tsx";
import { cn } from "#web/lib/utils.ts";
import type { UploadProgress } from "./api";
import { HeldFeed } from "./handed-out";
import { InlineFailure } from "./inline-failure";
import { useShowPending } from "./pending";
import { SEND_TIMEOUT, STILL_SENDING } from "./sending";
import { plainWhy } from "./unsent-why";

/**
 * Under a message the server has yet to answer, sent at `since` (epoch ms):
 * shows upload progress and Cancel while large files are uploading, or says
 * it is sending and counts down once a few seconds pass.
 */
export function SendingLine({
	since,
	upload = null,
	onCancel = null,
}: {
	since: number | null;
	upload?: UploadProgress | null;
	onCancel?: (() => void) | null;
}): JSX.Element {
	// The countdown runs on this line's own timer, so the feed is not redrawn.
	const shown = useShowPending(true);
	const feed = useContext(HeldFeed);
	const timer = feed?.timer;
	const wall = feed?.wall;
	const [now, setNow] = useState(() => (wall ?? new SystemWallClock()).now());
	useEffect(() => {
		if (since === null || upload !== null) {
			return;
		}
		const clock = wall ?? new SystemWallClock();
		const timers = timer ?? new SystemTimer();
		let pending: { dispose(): void } | null = null;
		const arm = () => {
			const elapsed = clock.now() - since;
			const wait =
				elapsed < STILL_SENDING.ms
					? STILL_SENDING.ms - elapsed
					: Duration.secs(1).ms - (elapsed % Duration.secs(1).ms);
			pending = timers.setTimeout(() => {
				setNow(clock.now());
				arm();
			}, Duration.ms(wait));
		};
		arm();
		return () => pending?.dispose();
	}, [since, timer, wall, upload]);

	if (upload !== null) {
		const pct =
			upload.total > 0
				? Math.min(100, Math.round((upload.uploaded / upload.total) * 100))
				: 0;
		const range = formatUploadRange(upload.uploaded, upload.total);
		return (
			<div
				data-slot="aui_user-message-sending"
				className="text-muted-foreground relative h-4 w-full text-xs"
			>
				<span className="absolute start-1 top-0 flex items-center gap-1.5 whitespace-nowrap tabular-nums max-sm:start-auto max-sm:end-3">
					<span
						aria-hidden
						className="bg-border inline-block h-[3px] w-16 overflow-hidden rounded-full max-sm:hidden"
					>
						<span
							className="bg-foreground/70 block h-full rounded-full transition-[width] duration-150"
							style={{ width: `${pct}%` }}
						/>
					</span>
					<span>
						Uploading {pct}% ({range})
					</span>
					{onCancel !== null && (
						<>
							<span aria-hidden>·</span>
							<button
								type="button"
								onClick={onCancel}
								className="text-muted-foreground hover:text-foreground focus-visible:text-foreground cursor-pointer font-medium underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
							>
								Cancel
							</button>
						</>
					)}
				</span>
			</div>
		);
	}

	const elapsed = since === null ? 0 : now - since;
	const seconds =
		elapsed >= STILL_SENDING.ms
			? Math.max(
					0,
					Math.ceil((SEND_TIMEOUT.ms - elapsed) / Duration.secs(1).ms),
				)
			: null;
	const visible = shown || seconds !== null;
	// Reserve the line before its words appear so they move nothing and stay
	// above the sticky message’s fade, which starts below its content.
	return (
		<div
			data-slot="aui_user-message-sending"
			className="text-muted-foreground relative h-4 w-full text-xs"
		>
			{visible && (
				<span className="absolute start-1 top-0 flex items-center gap-1 whitespace-nowrap max-sm:start-auto max-sm:end-3">
					{seconds === null ? "Sending…" : `Sending… times out in ${seconds}s`}
				</span>
			)}
		</div>
	);
}

/** Formats uploaded/total bytes in a shared unit, e.g. `120 / 285 MB` or `0.8 / 1.4 GB`. */
function formatUploadRange(uploaded: number, total: number): string {
	const gib = 1024 * 1024 * 1024;
	const mib = 1024 * 1024;
	if (total >= gib) {
		return `${(uploaded / gib).toFixed(1)} / ${(total / gib).toFixed(1)} GB`;
	}
	if (total >= mib) {
		return `${Math.round(uploaded / mib)} / ${Math.round(total / mib)} MB`;
	}
	return `${Math.round(uploaded / 1024)} / ${Math.max(1, Math.round(total / 1024))} KB`;
}

/** What the inline footer under each queued message does. */
export interface QueuedActions {
	onEdit: (index: number, message: Message) => void;
	onDiscard: (index: number) => void;
	/** Null while the agent is not yet up to be stopped: held or starting. */
	onSendNow: (() => void) | null;
	/** Whether the agent is mid-turn, so the status says "sends after this turn". */
	running: boolean;
	/** Sending or discarding is on its way: held until the server answers. */
	busy: boolean;
}

/** Provided by the thread, for the inline footers under its queued messages. */
export const QueuedActionsContext = createContext<QueuedActions | null>(null);

/** Accessible name fragment for a queued message's Edit and Discard links. */
function queuedLabel(message: Message): string {
	const text = message.parts
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("");
	if (text !== "") {
		return text;
	}
	const images = message.parts.filter((part) => part.type === "image");
	const files = message.parts.filter((part) => part.type === "file");
	const sent = images.length + files.length;
	if (files.length === 0) {
		return images.length === 1 ? "an image" : `${images.length} images`;
	}
	return sent === 1 ? (files[0]?.title ?? "a file") : `${sent} files`;
}

/**
 * Directly under an inline queued user bubble: its quiet queued status and
 * plain-text Send now, Edit, and Discard controls.
 */
export function QueuedLine({
	index,
	first,
	message,
}: {
	index: number;
	first: boolean;
	message: Message;
}): JSX.Element {
	const actions = useContext(QueuedActionsContext);
	const label = queuedLabel(message);
	const status = !first
		? "Queued"
		: actions?.running
			? "Queued · sends after this turn"
			: actions?.onSendNow === null
				? "Queued · sends once ready"
				: "Queued · waiting to send";
	const canSendNow = first && actions !== null && actions.onSendNow !== null;
	return (
		<div
			data-slot="aui_user-message-queued"
			className={cn(
				"text-muted-foreground -mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 ps-1 text-xs",
				"max-sm:self-end max-sm:justify-end max-sm:pe-3 max-sm:ps-0",
			)}
		>
			<span className="inline-flex items-center gap-1">
				{first && <ClockIcon aria-hidden className="size-3 shrink-0" />}
				<span>{status}</span>
			</span>
			{actions !== null && (
				<span className="inline-flex items-center gap-x-2">
					<span aria-hidden className={first ? "max-sm:hidden" : undefined}>
						·
					</span>
					{canSendNow && actions.onSendNow !== null && (
						<button
							type="button"
							disabled={actions.busy}
							onClick={actions.onSendNow}
							className="text-foreground cursor-pointer font-medium underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none disabled:cursor-default disabled:opacity-50"
						>
							Send now
						</button>
					)}
					<button
						type="button"
						disabled={actions.busy}
						aria-label={`Edit ${label}`}
						onClick={() => actions.onEdit(index, message)}
						className="text-muted-foreground hover:text-foreground focus-visible:text-foreground cursor-pointer font-medium underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none disabled:cursor-default disabled:opacity-50"
					>
						Edit
					</button>
					<button
						type="button"
						disabled={actions.busy}
						aria-label={`Discard ${label}`}
						onClick={() => actions.onDiscard(index)}
						className="text-muted-foreground hover:text-destructive focus-visible:text-destructive cursor-pointer font-medium underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none disabled:cursor-default disabled:opacity-50"
					>
						Discard
					</button>
				</span>
			)}
		</div>
	);
}

/** What the line under a refused message does, by the message's id. */
export interface UnsentActions {
	retry: (id: string) => void;
	edit: (id: string) => void;
}

/** Provided by the thread, for the lines under its refused messages. */
export const UnsentActionsContext = createContext<UnsentActions | null>(null);

/** Directly under a refused message's bubble: that it was not sent and why, with Retry, Edit, and an expandable copyable raw error drawer. */
export function UnsentLine({
	id,
	why,
}: {
	id: string;
	why: string;
}): JSX.Element {
	const actions = useContext(UnsentActionsContext);
	return (
		<InlineFailure
			slot="aui_user-message-unsent"
			tone="destructive"
			align="end"
			label="Couldn't send"
			aside={plainWhy(why)}
			actions={
				actions !== null ? (
					<>
						<Button
							type="button"
							size="xs"
							variant="secondary"
							onClick={() => actions.retry(id)}
						>
							Retry
						</Button>
						<Button
							type="button"
							size="xs"
							variant="outline"
							onClick={() => actions.edit(id)}
						>
							Edit
						</Button>
					</>
				) : undefined
			}
			details={why}
		/>
	);
}
