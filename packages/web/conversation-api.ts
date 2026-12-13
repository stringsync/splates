/**
 * The page's calls on conversations: starting and bringing them in,
 * prompting, answering and cancelling them, their queued messages and
 * settings, and renaming, marking and archiving them.
 */

import type {
	Answer,
	Attached,
	ConversationState,
	Image,
	Said,
	Session,
} from "@splates/server/conversations";
import { FROM_HEADER } from "@splates/server/conversations/browser";
import {
	answered,
	prepareUploads,
	scoped,
	send,
	sendJson,
	type UploadProgress,
	WAITS,
} from "./api";
import { WIDE } from "./app-nav";

/**
 * Starts a conversation with `agent`, in `task`'s tree or the main tree for
 * null, with `settings` (by id) set once its session offers them.
 */
export async function startConversation(
	agent: string,
	task: string | null,
	{
		settings = {},
		model,
		assigned = false,
		autoPick = false,
		modelChosen = false,
		queuedTask,
		title,
		id,
		project,
	}: {
		settings?: Record<string, string>;
		/** The model to start on, by its id on the roster. */
		model?: string;
		/**
		 * Whether a todo assigned the agent and model, so a new conversation does
		 * not start where this one leaves its settings.
		 */
		assigned?: boolean;
		/** Whether Autopick chooses its model and effort from the first message. */
		autoPick?: boolean;
		/** Whether the person picked the model in the composer, which Autopick then keeps. */
		modelChosen?: boolean;
		/** The queued task this live conversation was started on while it waits. */
		queuedTask?: number;
		/** What to title it until the agent names it. */
		title?: string;
		/** The id it starts on, picked by the page to open it at once; the server's otherwise. */
		id?: string;
		/** The project it starts in, else the one this page shows. */
		project?: string;
	} = {},
): Promise<ConversationState> {
	return (await sendJson(scoped("/api/conversations", project), "POST", {
		...(id === undefined ? {} : { id }),
		agent,
		task,
		settings,
		...(model === undefined ? {} : { model }),
		...(assigned ? { assigned } : {}),
		...(autoPick ? { autoPick } : {}),
		...(autoPick && modelChosen ? { chosen: true } : {}),
		...(queuedTask === undefined ? {} : { queuedTask }),
		...(title === undefined ? {} : { title }),
	})) as ConversationState;
}

/** A new conversation's first message for Autopick to judge, in `task`'s tree or the main tree for null. */
export interface AutoWords {
	attachments?: { name: string; mimeType: string }[];
	words: string;
	task: string | null;
	/** The agent standing in for the pick, which General starts without project rules. */
	agent?: string;
	/** The id it starts on, picked by the page to open it at once. */
	id?: string;
}

/**
 * Starts a conversation on what Autopick decides for a task: a started one
 * by name, in its tree, or a queued one by number, in the main tree. Send its
 * prompt as for any start; the agent opens on the pick once the judge has
 * answered.
 */
export async function startAutopick(
	target: { task: string } | { todo: number } | AutoWords,
	/** The project it starts in, else the one this page shows. */
	project?: string,
): Promise<ConversationState> {
	return (await sendJson(
		scoped("/api/conversations/auto", project),
		"POST",
		target,
	)) as ConversationState;
}

/**
 * The sessions the agents hold in `task`'s tree that no conversation does,
 * such as ones started in their CLI, newest first.
 */
export async function listSessions(task: string): Promise<Session[]> {
	return (await send(
		`/api/conversations/sessions?${new URLSearchParams({ task })}`,
		{ method: "GET" },
	)) as Session[];
}

/** Brings in `session`, one an agent holds, as a conversation in `task`'s tree. */
export async function bringSession(
	session: Session,
	task: string,
): Promise<ConversationState> {
	return (await sendJson("/api/conversations/sessions", "POST", {
		agent: session.agent,
		session: session.session,
		title: session.title,
		task,
	})) as ConversationState;
}

/**
 * Says `text` to the agent in conversation `id`, with `files`, and which
 * layout the page shows, so the Stats page can tell phone work from desktop.
 */
export async function promptConversation(
	id: string,
	text: string,
	files: File[] = [],
	/** Whether the person said it into the mic, which the agent is told. */
	dictated = false,
	/** The id the feed gave the copy it shows, which the server keeps on its own. */
	sent?: string,
	signal?: AbortSignal,
	/** The project the conversation is in, else the one this page shows. */
	project?: string,
	/** Additional behavior flags for this prompt. */
	opts?: PromptConversationOptions,
): Promise<ConversationState> {
	const { direct, staged } = await prepareUploads(files, {
		project,
		signal,
		onProgress: opts?.onProgress,
	});
	opts?.onUploaded?.();
	const form = new FormData();
	form.set("text", text);
	if (sent !== undefined) {
		form.set("id", sent);
	}
	if (dictated) {
		form.set("dictated", "true");
	}
	if (opts?.archiveAfterMerge) {
		form.set("archiveAfterMerge", "true");
	}
	for (const file of direct) {
		form.append("file", file, file.name);
	}
	for (const uploadId of staged) {
		form.append("upload", uploadId);
	}
	return (await send(scoped(`/api/conversations/${id}/prompt`, project), {
		body: form,
		signal,
		headers: { [FROM_HEADER]: matchMedia(WIDE).matches ? "desktop" : "phone" },
	})) as ConversationState;
}

/** Optional behavior flags for `promptConversation`. */
export interface PromptConversationOptions {
	/** Arms archiving the conversation once the approved task merges cleanly. */
	archiveAfterMerge?: boolean;
	/** Progress reported while chunked file uploads are in flight. */
	onProgress?: (progress: UploadProgress) => void;
	/** Called once chunked file uploads finish, right before posting the prompt. */
	onUploaded?: () => void;
}

/** Where the page reads `file`, one the person sent in conversation `id`. */
export function conversationAttachment(id: string, file: Image): string {
	return (
		file.url ??
		scoped(
			`/api/conversations/${id}/attachments/${encodeURIComponent(file.name)}`,
		)
	);
}

/** Answers what the agent in conversation `id` is asking, by the ask's id. */
export async function answerConversation(
	id: string,
	ask: string,
	answer: Answer,
): Promise<void> {
	await sendJson(`/api/conversations/${id}/answer`, "POST", { ask, answer });
}

/** Stops the agent's turn in conversation `id`, keeping the conversation. */
export async function cancelConversation(
	id: string,
	project?: string,
): Promise<void> {
	await send(scoped(`/api/conversations/${id}/cancel`, project), {});
}

/**
 * Checkpoints the agent of conversation `id` and leaves it stopped there,
 * without resuming.
 */
export async function pauseConversation(id: string): Promise<void> {
	await send(`/api/conversations/${id}/pause`, {});
}

/**
 * Starts the agent of conversation `id` again in a new session on its task,
 * told to claim it, for one stuck or dead there.
 */
export async function restartConversation(
	id: string,
	project?: string,
): Promise<void> {
	await send(scoped(`/api/conversations/${id}/restart`, project), {});
}

/**
 * Hands conversation `id` off to another agent: stops and archives it (moving
 * it off its task when on one), and answers its updated state along with the
 * prompt that tells the next agent where to pick up.
 */
export async function handOffConversation(
	id: string,
): Promise<{ state?: ConversationState; prompt: string }> {
	return (await send(`/api/conversations/${id}/hand-off`, {})) as {
		state?: ConversationState;
		prompt: string;
	};
}

/**
 * Carries General conversation `id` on in the project `project` names, in a
 * new conversation there, answering where that one is.
 */
export async function continueConversation(
	id: string,
	project: string,
): Promise<{ project: string; id: string }> {
	return (await sendJson(`/api/conversations/${id}/continue`, "POST", {
		project,
	})) as { project: string; id: string };
}

/** Stops waiting on signal wait `wait` of conversation `id`; the agent wakes with `stopped`. */
export async function stopSignalWait(id: string, wait: string): Promise<void> {
	await send(
		`/api/conversations/${id}/signal-wait/${encodeURIComponent(wait)}/stop`,
		{},
	);
}

/** Stops the probe on signal `name`; its waits go on waiting. */
export async function stopSignalProbe(name: string): Promise<void> {
	await sendJson("/api/signals/probe-stop", "POST", { name });
}

/** Cancels eval run `run` (its progress file name) the agent in conversation `id` is running. */
export async function cancelEval(id: string, run: string): Promise<void> {
	await sendJson(`/api/conversations/${id}/cancel-eval`, "POST", { run });
}

/** Stops command `background` the agent in conversation `id` left running. */
export async function stopBackground(
	id: string,
	background: string,
): Promise<void> {
	await sendJson(`/api/conversations/${id}/stop-background`, "POST", {
		background,
	});
}

/**
 * Takes back the `index`th message queued in conversation `id`, answering
 * with its words and images.
 */
export async function unqueueConversation(
	id: string,
	index: number,
): Promise<{ text: string; files: File[] }> {
	const { text, files } = (await sendJson(
		`/api/conversations/${id}/unqueue`,
		"POST",
		{ index },
	)) as { text: string; files: Attached[] };
	return {
		text,
		files: await Promise.all(
			files.map(async (file) => {
				const response = await answered(conversationAttachment(id, file), {
					within: WAITS.upload,
				});
				return new File([await response.blob()], file.title, {
					type: file.mimeType,
				});
			}),
		),
	};
}

/** Sends what is queued in conversation `id` now, stopping its turn. */
export async function sendQueuedNow(id: string): Promise<void> {
	await send(`/api/conversations/${id}/send-now`, {});
}

/** Switches conversation `id` to `model`. */
export async function chooseSetting(
	id: string,
	setting: string,
	value: string,
): Promise<void> {
	await sendJson(`/api/conversations/${id}/setting`, "PUT", {
		id: setting,
		value,
	});
}

/** Switches Autopick on or off for conversation `id`'s model and effort. */
export async function switchAutopick(id: string, on: boolean): Promise<void> {
	await sendJson(`/api/conversations/${id}/auto-pick`, "PUT", { on });
}

/** Saves `value` for `agent`'s setting `setting` as what its new conversations start with. */
export async function chooseDefault(
	agent: string,
	setting: string,
	value: string,
): Promise<void> {
	await sendJson("/api/conversations/defaults", "PUT", {
		agent,
		id: setting,
		value,
	});
}

/** Names conversation `id` `name`, or back to the agent's title when blank. */
export async function renameConversation(
	id: string,
	name: string,
	project?: string,
): Promise<void> {
	await sendJson(scoped(`/api/conversations/${id}/name`, project), "PUT", {
		name,
	});
}

/**
 * What each conversation's words hold of `query`, by its id, for ⌘K to
 * match on, as a listing's summaries leave most of the words out.
 */
export async function searchConversations(
	query: string,
	signal: AbortSignal,
): Promise<Record<string, Said>> {
	const { said } = (await send(
		`/api/conversations/search?${new URLSearchParams({ q: query })}`,
		{ method: "GET", signal },
	)) as { said: Record<string, Said> };
	return said;
}

/** Marks conversation `id` seen, or unseen again. */
export async function markUnread(
	id: string,
	unread: boolean,
	project?: string,
): Promise<void> {
	await sendJson(scoped(`/api/conversations/${id}/unread`, project), "PUT", {
		unread,
	});
}

/** Tells the server the person has read `read` messages of conversation `id`. */
export async function markRead(id: string, read: number): Promise<void> {
	await sendJson(`/api/conversations/${id}/read`, "PUT", { read });
}

/** Keeps conversation `id` atop the list, or lets it go back among the rest. */
export async function pinConversation(
	id: string,
	pinned: boolean,
	project?: string,
): Promise<void> {
	await sendJson(scoped(`/api/conversations/${id}/pinned`, project), "PUT", {
		pinned,
	});
}

/**
 * Nests conversation `id` in the list under conversation `parent`, or at the
 * top for null.
 */
export async function reparentConversation(
	id: string,
	parent: string | null,
	project?: string,
): Promise<void> {
	await sendJson(scoped(`/api/conversations/${id}/parent`, project), "PUT", {
		parent,
	});
}

/** Puts conversation `id` away, stopping its agent, or back on the list. */
export async function archiveConversation(
	id: string,
	archived: boolean,
	project?: string,
): Promise<void> {
	await sendJson(scoped(`/api/conversations/${id}/archived`, project), "PUT", {
		archived,
	});
}

/** Arms or disarms archiving conversation `id` once its task merges cleanly. */
export async function setArchiveAfterMerge(
	id: string,
	armed: boolean,
	project?: string,
): Promise<ConversationState | undefined> {
	const result = await sendJson(
		scoped(`/api/conversations/${id}/archive-after-merge`, project),
		"PUT",
		{ armed },
	);
	return result !== null && typeof result === "object" && "id" in result
		? (result as ConversationState)
		: undefined;
}

/** Where the page reads `version` of the artifact `name` of conversation `id`. */
export function conversationArtifact(
	id: string,
	name: string,
	version: number,
): string {
	return scoped(
		`/api/conversations/${id}/artifacts/${encodeURIComponent(name)}/${version}`,
	);
}

/** Deletes the bytes of `version` of the artifact `name` of conversation `id`. */
export async function deleteArtifactVersion(
	id: string,
	name: string,
	version: number,
): Promise<void> {
	await send(
		`/api/conversations/${id}/artifacts/${encodeURIComponent(name)}/${version}`,
		{ method: "DELETE" },
	);
}
