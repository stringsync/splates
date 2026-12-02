import { useAuiState } from "@assistant-ui/react";
import type { Message } from "@splates/server/conversations";
import { leadingDirectives } from "@splates/server/plans/browser";
import { Duration, SystemTimer, SystemWallClock } from "core/time";
import {
	MessageSquareMoreIcon,
	PaperclipIcon,
	PencilIcon,
	SendHorizontalIcon,
	Trash2Icon,
} from "lucide-react";
import {
	createContext,
	type JSX,
	useContext,
	useEffect,
	useState,
} from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import { Kbd } from "#web/components/ui/kbd.tsx";
import { useTouch } from "#web/hooks/use-touch.ts";
import { conversationAttachment } from "./conversation-api";
import { Directed, DirectiveChip } from "./directives";
import { HeldFeed } from "./handed-out";
import { InlineFailure } from "./inline-failure";
import { useShowPending } from "./pending";
import { SEND_TIMEOUT, type Sending, STILL_SENDING } from "./sending";
import { plainWhy } from "./unsent-why";

/**
 * Under a message the server has yet to answer, sent at `since` (epoch ms):
 * says it is sending, and once a few seconds have passed, how long till it
 * times out.
 */
export function SendingLine({ since }: { since: number | null }): JSX.Element {
	// The countdown runs on this line's own timer, so the feed is not redrawn.
	const shown = useShowPending(true);
	const feed = useContext(HeldFeed);
	const timer = feed?.timer;
	const wall = feed?.wall;
	const [now, setNow] = useState(() => (wall ?? new SystemWallClock()).now());
	useEffect(() => {
		if (since === null) {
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
	}, [since, timer, wall]);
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
				<span className="absolute start-1 top-0 flex items-center gap-1 whitespace-nowrap">
					{seconds === null ? "Sending…" : `Sending… times out in ${seconds}s`}
				</span>
			)}
		</div>
	);
}

/** What the row's buttons do with the messages the server holds for the agent. */
export interface HeldEdits {
	conversation: string;
	onEdit: (index: number, message: Message) => void;
	onDiscard: (index: number) => void;
	/** Null while the agent is not yet up to be stopped: held or starting. */
	onSendNow: (() => void) | null;
	/** Sending or discarding is on its way: held until the server answers. */
	busy: boolean;
}

/**
 * Above the composer, the messages waiting to reach the agent in a floating
 * bar matching Splates' other composer bars: those still in flight (with their
 * Sending line beneath the bubble) and those held by the server for the next
 * turn, which can be edited, discarded, or sent now.
 */
export function PendingRow({
	messages,
	held = [],
	edits = null,
	running = false,
	queues = false,
}: {
	messages: readonly Sending[];
	held?: readonly Message[];
	edits?: HeldEdits | null;
	/** Whether the agent is mid-turn, so Enter and the header reflect waiting on the turn. */
	running?: boolean;
	/** Whether new sends to this conversation queue immediately rather than steering. */
	queues?: boolean;
}): JSX.Element | null {
	// Enter sends what is held only with nothing typed while a turn runs.
	const empty = useAuiState((state) => state.composer.isEmpty);
	const touch = useTouch();
	const total = messages.length + held.length;
	if (total === 0) {
		return null;
	}
	const queuedMode = held.length > 0 || queues;
	const heading = queuedMode
		? total === 1
			? "Message queued"
			: `${total} messages queued`
		: total === 1
			? "Sending message"
			: `Sending ${total} messages`;
	const aside = !queuedMode
		? null
		: running
			? "· sends after this turn"
			: edits?.onSendNow === null
				? "· sends once ready"
				: "· waiting to send";
	const canSendNow =
		held.length > 0 && edits !== null && edits.onSendNow !== null;
	const showEnter = empty && !touch && running;
	return (
		<Card
			render={<aside />}
			aria-label={queuedMode ? "Queued messages" : "Messages sending"}
		>
			<div className="@container flex min-h-11 w-full min-w-0 items-center gap-2.5 border-b px-4 py-2 text-sm">
				<MessageSquareMoreIcon
					aria-hidden
					className="size-4 shrink-0 text-info"
				/>
				<span className="flex min-w-0 flex-1 items-baseline gap-1.5">
					<span className="shrink-0 font-medium text-[13.5px]">{heading}</span>
					{aside !== null && (
						<span className="hidden min-w-0 truncate text-muted-foreground text-xs @min-[26rem]:inline">
							{aside}
						</span>
					)}
				</span>
				{canSendNow && edits.onSendNow !== null && (
					<Button
						type="button"
						size="sm"
						variant="secondary"
						disabled={edits.busy}
						onClick={edits.onSendNow}
					>
						<SendHorizontalIcon />
						Send now
						{showEnter && <Kbd className="-mr-1 h-4 bg-transparent">↵</Kbd>}
					</Button>
				)}
			</div>
			<ul
				aria-label="messages sending"
				className="flex flex-col gap-2 px-4 py-2.5"
			>
				{messages.map((message) => (
					<SendingItem key={message.id} message={message} />
				))}
				{held.map((message, index) => (
					<HeldItem
						// Only ever added at the end and taken from anywhere, but
						// each one's words are what the person sees.
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						key={index}
						message={message}
						index={index}
						edits={edits}
					/>
				))}
			</ul>
		</Card>
	);
}

/** Shared user-message bubble look for both in-flight and queued items inside the floating bar. */
function MessageBubble({
	text,
	images,
	files,
	pendingSlot = false,
}: {
	text: string;
	images: readonly { name: string; src: string | undefined }[];
	files: readonly { name: string; title: string }[];
	pendingSlot?: boolean;
}): JSX.Element {
	const { directives, rest } = leadingDirectives(text);
	const fallback =
		text === "" && images.length === 0 && files.length === 0
			? "Attachment"
			: "";
	return (
		<div className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-2xl rounded-br-xs bg-muted/75 px-3 py-2 dark:bg-muted/85 sm:rounded-lg sm:border sm:border-foreground/10 sm:bg-muted/70 sm:dark:bg-muted/80">
			{(images.length > 0 || files.length > 0) && (
				<div className="flex flex-wrap items-center gap-1.5">
					{images.map((image) => (
						<img
							key={image.name}
							src={image.src}
							alt=""
							className="size-7 shrink-0 rounded-md object-cover ring-1 ring-foreground/10"
						/>
					))}
					{files.map((file) => (
						<span
							key={file.name}
							title={file.title}
							className="inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md border bg-card px-1.5 text-foreground/90 text-xs"
						>
							<PaperclipIcon
								aria-hidden
								className="size-3 shrink-0 text-muted-foreground"
							/>
							<span className="min-w-0 truncate">{file.title}</span>
						</span>
					))}
				</div>
			)}
			{directives.length > 0 && (
				<div className="flex flex-wrap items-center gap-1.5">
					{directives.map((directive) => (
						<DirectiveChip
							key={directive}
							directive={directive}
							className="h-6 max-w-full bg-card"
						/>
					))}
				</div>
			)}
			{(rest !== "" || fallback !== "") && (
				<div
					data-slot={pendingSlot ? "aui_user-message-pending-text" : undefined}
					className="line-clamp-3 cursor-text select-text whitespace-pre-wrap break-words text-sm leading-snug"
				>
					{rest !== "" ? (
						<Directed
							text={rest}
							chipClassName="h-[22px] max-w-full bg-card text-[11.5px]"
						/>
					) : (
						fallback
					)}
				</div>
			)}
		</div>
	);
}

/** An in-flight message still awaiting server confirmation, with its Sending countdown beneath. */
function SendingItem({ message }: { message: Sending }): JSX.Element {
	return (
		<li className="flex flex-col gap-1">
			<div className="flex items-start gap-2">
				<MessageBubble
					text={message.text}
					images={message.images.map((image) => ({
						name: image.name,
						src: image.url,
					}))}
					files={message.files.map((file) => ({
						name: file.name,
						title: file.title,
					}))}
					pendingSlot
				/>
			</div>
			<SendingLine since={message.at} />
		</li>
	);
}

/** A message the server holds for the agent: its bubble and quiet Edit/Discard controls. */
function HeldItem({
	message,
	index,
	edits,
}: {
	message: Message;
	index: number;
	edits: HeldEdits | null;
}): JSX.Element {
	const text = message.parts
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("");
	const images = message.parts.flatMap((part) =>
		part.type === "image" ? [part] : [],
	);
	const files = message.parts.flatMap((part) =>
		part.type === "file" ? [part] : [],
	);
	const sent = images.length + files.length;
	const label =
		text ||
		(files.length === 0
			? images.length === 1
				? "an image"
				: `${images.length} images`
			: sent === 1
				? (files[0]?.title ?? "a file")
				: `${sent} files`);
	return (
		<li className="flex items-start gap-2">
			<MessageBubble
				text={text}
				images={images.map((image) => ({
					name: image.name,
					src:
						edits === null
							? undefined
							: conversationAttachment(edits.conversation, image),
				}))}
				files={files.map((file) => ({
					name: file.name,
					title: file.title,
				}))}
			/>
			{edits !== null && (
				<div className="flex shrink-0 items-center gap-0.5 pt-0.5">
					<Button
						type="button"
						size="icon-sm"
						variant="ghost"
						className="text-muted-foreground hover:text-foreground"
						aria-label={`Edit ${label}`}
						title="Edit message"
						onClick={() => edits.onEdit(index, message)}
					>
						<PencilIcon />
					</Button>
					<Button
						type="button"
						size="icon-sm"
						variant="ghost"
						className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
						aria-label={`Discard ${label}`}
						title="Discard message"
						disabled={edits.busy}
						onClick={() => edits.onDiscard(index)}
					>
						<Trash2Icon />
					</Button>
				</div>
			)}
		</li>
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
