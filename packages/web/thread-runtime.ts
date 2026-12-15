import {
	type AppendMessage,
	type AssistantRuntime,
	type ThreadMessageLike,
	useExternalStoreRuntime,
} from "@assistant-ui/react";
import type { ConversationState } from "@splates/server/conversations";
import { aborts } from "core/abort";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAdapters } from "./adapters";
import { UploadCancelledError } from "./api";
import { mediaMarkupName } from "./attachment-chips";
import type { ReplySendOptions } from "./card-reply";
import {
	filesOf,
	named,
	noted,
	said,
	useDictated,
	useDraft,
} from "./composer-drafts";
import {
	cancelConversation,
	promptConversation,
	sendQueuedNow,
} from "./conversation-api";
import { type ConversationFeed, SEEN } from "./conversation-feed";
import type { Drafts } from "./drafts";
import {
	formatMediaNotesForMessage,
	groupPendingMediaNotes,
	pendingMediaNotes,
} from "./media-annotation";
import { SEND_TIMEOUT, type Sending } from "./sending";
import type { ThreadMessages } from "./thread-messages";

/**
 * The assistant-ui runtime a conversation's thread runs on. A message sent
 * through it shows at once, and one the server refuses stays at the thread's
 * foot as unsent, to send again or edit.
 */
export function useThreadRuntime(
	conversation: ConversationState,
	feed: ConversationFeed,
	drafts: Drafts,
	{ messages, running, hasEarlier, loadEarlier }: ThreadMessages,
	refused: (title: string, error: unknown) => void,
	{ draft, asked }: ThreadRuntimeOptions = {},
): ThreadRuntime {
	const { id } = conversation;
	const [stopping, setStopping] = useState(false);
	const cancelling = useRef(false);
	useEffect(() => {
		if (!running) {
			cancelling.current = false;
			setStopping(false);
		}
	}, [running]);
	const restoreToComposer = useRef<(text: string, files: File[]) => void>(
		() => {},
	);
	const send = useCallback(
		async (
			text: string,
			files: File[],
			dictated = false,
			options?: ReplySendOptions,
		) => {
			// Shown at once, with its reply's place or among what is queued,
			// rather than once the server says it back: the round trip, slow over
			// a tunnel and longer still while the agent comes back up, would leave
			// the thread as it was, then jump.
			const sending =
				text !== "" || files.length > 0
					? feed.send(id, noted(text, files), files, text, dictated)
					: null;
			const controller = new AbortController();
			if (sending !== null) {
				feed.setCancel(id, sending, () =>
					controller.abort(new UploadCancelledError()),
				);
			}
			let deadline: { dispose(): void } | null = null;
			const armDeadline = () => {
				if (deadline !== null) {
					return;
				}
				deadline = feed.timer.setTimeout(
					() => controller.abort(new Error("Sending timed out")),
					SEND_TIMEOUT,
				);
			};
			// Text-only prompts time out at 30s; uploads rely on per-chunk or
			// `WAITS.upload` timeouts so large videos are not aborted mid-flight.
			if (files.length === 0) {
				armDeadline();
			}
			let sawChunkedProgress = false;
			const request = promptConversation(
				id,
				noted(text, files),
				files,
				dictated,
				sending?.id,
				controller.signal,
				undefined,
				{
					...options,
					onProgress:
						sending === null
							? undefined
							: (progress) => {
									sawChunkedProgress = true;
									feed.progress(id, sending, progress);
								},
					onUploaded: () => {
						if (sending !== null && sawChunkedProgress) {
							feed.progress(id, sending, null);
							armDeadline();
						}
					},
				},
			);
			const answer = aborts.race(controller.signal, request);
			// The same pending write as any other to this conversation, so
			// its buttons hold while a message is on its way.
			void feed.expect(id, (held) => held, answer).catch(() => undefined);
			const state = await answer
				.catch((error: unknown) => {
					if (error instanceof UploadCancelledError) {
						if (sending !== null) {
							feed.cancelSending(id, sending);
							restoreToComposer.current(sending.typed, sending.attached);
						}
						return null;
					}
					// Kept where it shows, marked unsent, to send again or edit.
					if (sending !== null) {
						feed.refused(id, sending, error);
					} else {
						refused("Not sent", error);
					}
					throw error;
				})
				.finally(() => deadline?.dispose());
			// The answer holds the message when the server has it, whatever the
			// stream has yet to say.
			if (sending !== null && state !== null) {
				feed.answered(id, sending, state);
			}
		},
		[id, feed, refused],
	);
	/** Sends `message` again, refused before. */
	const retry = useCallback(
		(message: Sending) => {
			feed.take(id, message);
			void send(message.typed, message.attached, message.dictated).catch(
				() => {},
			);
		},
		[id, feed, send],
	);
	// Set once the runtime is made, which `say` is handed to.
	const dictated = useRef<() => boolean>(() => false);
	const notesKey = draft ?? id;
	const say = useCallback(
		(message: AppendMessage) => {
			const files = filesOf(message);
			const text = said(message);
			const pending = pendingMediaNotes
				.take(notesKey)
				.filter(
					(each) =>
						each.attachmentFile === undefined ||
						files.includes(each.attachmentFile),
				);
			const imageCount = files.filter((file) =>
				SEEN.includes(file.type),
			).length;
			const chipLabels = new Map<string, string>();
			for (const group of groupPendingMediaNotes(pending)) {
				const chip = mediaMarkupName(group.kind, group.at - 1);
				if (text.includes(`[${chip}]`)) {
					chipLabels.set(group.groupKey, chip);
				}
			}
			const formatted = formatMediaNotesForMessage(
				pending,
				imageCount,
				chipLabels,
			);
			const allFiles = [...files, ...formatted.files];
			const combined = [text, formatted.text]
				.filter((each) => each !== "")
				.join("\n\n");
			const words = named(combined, allFiles);
			return send(
				asked === undefined ? words : asked(words),
				allFiles,
				text !== "" && dictated.current(),
			);
		},
		[send, asked, notesKey],
	);
	const sendPendingNotes = useCallback(() => {
		const pending = pendingMediaNotes.take(notesKey);
		if (pending.length === 0) {
			return;
		}
		const formatted = formatMediaNotesForMessage(pending, 0);
		const words = named(formatted.text, formatted.files);
		void send(
			asked === undefined ? words : asked(words),
			formatted.files,
		).catch(() => {
			pendingMediaNotes.restore(notesKey, pending);
		});
	}, [send, asked, notesKey]);
	const adapters = useAdapters();
	const runtime = useExternalStoreRuntime({
		isLoading: conversation.summary === true,
		messages,
		hasEarlier,
		onLoadEarlier: loadEarlier,
		isRunning: running,
		// A stopped conversation takes a prompt, which resumes it, unarchiving
		// an archived one, and one still starting holds it until the session
		// opens.
		convertMessage,
		adapters,
		onNew: say,
		// So the composer takes a message while the agent works. The server
		// decides whether it joins the turn or waits for its end, and shows it
		// in the thread either way, so nothing waits here.
		queue: useMemo(
			() => ({
				items: [],
				steerItems: [],
				enqueue: (message: AppendMessage) => void say(message).catch(() => {}),
				// Every message sent mid-turn comes here; only ⌘⇧↵ sets `steer`,
				// which sends it now, stopping the turn for an agent that cannot
				// take it mid-turn.
				steer: (message: AppendMessage) =>
					void say(message)
						.then(() => (message.steer ? sendQueuedNow(id) : undefined))
						.catch(() => {}),
				move: () => {},
				edit: () => {},
				remove: () => {},
			}),
			[say, id],
		),
		onCancel: async () => {
			if (cancelling.current) {
				return;
			}
			cancelling.current = true;
			setStopping(true);
			await cancelConversation(id).catch((error: unknown) => {
				cancelling.current = false;
				setStopping(false);
				refused("Not cancelled", error);
			});
		},
	});
	useDraft(runtime, drafts, draft ?? id);
	dictated.current = useDictated(runtime);
	restoreToComposer.current = (text: string, files: File[]) => {
		const composer = runtime.thread.composer;
		const typed = composer.getState().text;
		composer.setText(typed === "" ? text : `${typed}\n\n${text}`);
		for (const file of files) {
			void composer.addAttachment(file);
		}
	};
	/** Puts `message`, refused before, back in the composer, after what is typed there. */
	const edit = useCallback(
		(message: Sending) => {
			feed.take(id, message);
			const composer = runtime.thread.composer;
			const typed = composer.getState().text;
			composer.setText(
				typed === "" ? message.typed : `${typed}\n\n${message.typed}`,
			);
			for (const file of message.attached) {
				void composer.addAttachment(file);
			}
		},
		[id, feed, runtime],
	);
	return {
		runtime,
		send,
		sendPendingNotes,
		retry,
		edit,
		stopping: stopping && running,
	};
}

/** How a thread other than the conversation's own sends and keeps drafts. */
export interface ThreadRuntimeOptions {
	/** What its composer's draft is kept under; the conversation's id by default. */
	draft?: string;
	/** What its composer sends for `words`; the words alone by default. */
	asked?: (words: string) => string;
}

/** What `useThreadRuntime` gives a thread. */
export interface ThreadRuntime {
	runtime: AssistantRuntime;
	/** A stop was requested and the running turn has yet to end. */
	stopping: boolean;
	/** Sends `text` and `files` as the person's next message, said into the mic when `dictated`. */
	send: (text: string, files: File[], dictated?: boolean) => Promise<void>;
	/** Sends any pending media notes when the composer text itself is empty. */
	sendPendingNotes: () => void;
	/** Sends a message the server refused again. */
	retry: (message: Sending) => void;
	/** Puts a message the server refused back in the composer. */
	edit: (message: Sending) => void;
}

export const convertMessage = (message: ThreadMessageLike): ThreadMessageLike =>
	message;
