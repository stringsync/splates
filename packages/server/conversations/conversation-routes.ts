import { NodeFs } from "core/system";
import {
	addVersion,
	artifactResponse,
	deleteVersion,
	removeNamed,
} from "../artifacts";
import { fail } from "../exit";
import { Everywhere } from "../projects";
import type { RigRuns } from "../rigs";
import type { Project } from "../server/shared";
import {
	body,
	fileResponse,
	fileStreamResponse,
	MEDIA_TYPES,
	refuse,
	uploads,
} from "../server/shared";
import type { LocalMediaStore } from "../uploads";
import {
	ConversationStream,
	type ConversationsHeard,
} from "./conversation-stream";
import type { Conversations } from "./conversations";
import { listing } from "./listing";
import { NoopConversations } from "./noop-conversations";
import { reminderCardOf } from "./reminder";
import { type Said, saidIn, wordsOf } from "./search";
import { type Answer, DEVICES, FROM_HEADER, type Upload } from "./state";
import { type Tree, treeOf } from "./tree";

/**
 * How a project's page talks to agents: starting, prompting and steering its
 * conversations, and hearing each change to them as it streams. Spread its
 * handlers into the project's routes, as `serveProject` does.
 */
export class ConversationRoutes {
	readonly #project: Project | null;
	readonly #conversations: Conversations | null;
	/** What the conversations list and dispose with, nothing while they are off. */
	readonly #listing: Pick<Conversations, "list" | "disposeAsync">;
	/** Every project's conversations, where a caller of one here may be. */
	readonly #everywhere: Everywhere | null;
	/** Each change to them, to pages and other listeners; null while they are off. */
	readonly #stream: ConversationStream | null;
	/** The parent of each projectless conversation's workspace; null in a project. */
	readonly #rigRuns: Pick<RigRuns, "list"> | undefined;
	readonly #scratchRoot: string | null;
	readonly #media: LocalMediaStore | null;

	constructor(
		project: Project | null,
		conversations: Conversations | null,
		everywhere: Everywhere | null = null,
		scratchRoot: string | null = null,
		rigRuns?: Pick<RigRuns, "list">,
		media: LocalMediaStore | null = null,
	) {
		this.#rigRuns = rigRuns;
		this.#project = project;
		this.#conversations = conversations;
		this.#listing = conversations ?? new NoopConversations();
		this.#scratchRoot = scratchRoot;
		this.#media = media;
		this.#everywhere =
			everywhere ??
			(conversations === null || project === null
				? null
				: Everywhere.onlyHere(project.service.git.root, conversations));
		this.#stream =
			conversations === null ? null : new ConversationStream(conversations);
	}

	/**
	 * Tells `heard` of each change a page's stream hears, at the same beat,
	 * until the returned function is called.
	 */
	listen(heard: ConversationsHeard): () => void {
		return this.#stream?.listen(heard) ?? (() => {});
	}

	/** The conversations a page may hold, or a refusal when they are off. */
	/** Every project's conversations, refusing as `held` does while they are off. */
	#anywhere(): Everywhere {
		if (this.#everywhere === null) {
			fail("not_found", "conversations are off", {});
		}
		return this.#everywhere;
	}

	held(): Conversations {
		if (this.#conversations === null) {
			fail("not_found", "conversations are off", {});
		}
		return this.#conversations;
	}

	/**
	 * Asks every conversation at work for a checkpoint, or only those `only`
	 * names by id, without waiting on the agents, passing over the idle ones,
	 * whose turn has ended already: one whose task is merging
	 * gets to finish the merge first. While one is still asked, the
	 * checkpoint under way stands, and nothing is asked again. Answers with
	 * what settles as each asked answers. With `budget`, a worker budget
	 * hard stop's reason, it asks those `only` names for the budget, beside
	 * any checkpoint under way.
	 */
	readonly checkpoint = async (
		only?: string[],
		budget: string | null = null,
	): Promise<Promise<void>[]> => {
		// A pause is the person's, and a budget stop the budget's: each goes
		// on beside a restart's, and neither is the other's to dismiss.
		const all = (await this.#listing.list()).filter(
			(each) =>
				!each.state.pausing &&
				(budget === null ? each.state.budgetStop === null : true),
		);
		if (
			budget === null &&
			all.some((each) => each.state.checkpoint === "asked")
		) {
			return [];
		}
		const asked: Promise<void>[] = [];
		for (const conversation of all) {
			if (only !== undefined && !only.includes(conversation.id)) {
				continue;
			}
			// What the last one said goes, so this one lists only its own.
			conversation.dismissCheckpoint();
			const { task, status } = conversation.state;
			if (status !== "running" && status !== "starting") {
				continue;
			}
			const worktree =
				task === null ? null : await this.projectService().find(task);
			const merging =
				worktree !== null &&
				(worktree.status === "merging" || worktree.mergeSince !== null);
			asked.push(
				conversation
					.checkpoint(merging, budget)
					.catch(() => {})
					.then(() => conversation.answered()),
			);
		}
		return asked;
	};

	/** Asks the agents that do not send their limits for them, now and then. */
	readonly refreshLimits = async (): Promise<Response> => {
		await this.held().refreshLimits();
		return Response.json({});
	};

	/** Saves a setting a new conversation's agent starts with, before one starts. */
	readonly chooseDefault = async (request: Request): Promise<Response> => {
		const { agent, id, value } = await body(request);
		await this.held().chooseDefault(
			String(agent ?? ""),
			String(id ?? ""),
			String(value ?? ""),
		);
		return Response.json({});
	};

	readonly listConversations = async (): Promise<Response> => {
		return Response.json(await listing(this.held()));
	};

	/**
	 * What every conversation says of `?q=`'s words, by its id, for ⌘K: a
	 * listing's summaries leave most of the words out.
	 */
	readonly searchConversations = async (
		request: Request,
	): Promise<Response> => {
		const words = wordsOf(new URL(request.url).searchParams.get("q") ?? "");
		const said: Record<string, Said> = {};
		if (words.length > 0) {
			for (const { state } of await this.held().list()) {
				const found = saidIn(state, words);
				if (found !== null) {
					said[state.id] = found;
				}
			}
		}
		return Response.json({ said });
	};

	/** One conversation whole, as a listing sends only summaries. */
	readonly showConversation = async (request: Request): Promise<Response> => {
		return Response.json((await this.conversationAt(request)).state);
	};

	/** The tree a terminal opens in: `?task=`'s worktree, or the main tree. */
	readonly terminalTree = async (request: Request): Promise<string> => {
		const [, cwd] = await this.treeFor(
			new URL(request.url).searchParams.get("task"),
		);
		return cwd;
	};

	readonly startConversation = async (request: Request): Promise<Response> => {
		const {
			id,
			agent,
			task,
			settings,
			model,
			assigned,
			autoPick,
			chosen,
			ship,
			queuedTask,
			title,
		} = await body(request);
		const queued =
			typeof queuedTask === "number" &&
			Number.isInteger(queuedTask) &&
			queuedTask > 0
				? queuedTask
				: undefined;
		if (
			this.#scratchRoot !== null &&
			((typeof task === "string" && task !== "") ||
				(task !== null && task !== undefined) ||
				queued !== undefined)
		) {
			fail("usage", "a General conversation has no task", {
				task,
				...(queued === undefined ? {} : { queuedTask: queued }),
			});
		}
		const tree = this.#scratchRoot === null ? await this.treeFor(task) : null;
		const scratchRoot = this.#scratchRoot;
		const conversation = await this.held().start(String(agent ?? ""), {
			id: typeof id === "string" ? id : undefined,
			task: tree?.[0] ?? null,
			base: tree?.[2] ?? null,
			caller: tree?.[3] ?? null,
			cwd: tree?.[1] ?? ((id) => `${scratchRoot as string}/${id}`),
			scratch: scratchRoot !== null,
			model: typeof model === "string" && model !== "" ? model : undefined,
			assigned: assigned === true,
			queuedTask: queued,
			title:
				typeof title === "string" && title.trim() !== ""
					? title.trim()
					: undefined,
			ship: typeof ship === "string" && ship !== "" ? ship : undefined,
			settings: Object.fromEntries(
				Object.entries(
					typeof settings === "object" && settings !== null ? settings : {},
				).map(([id, value]) => [id, String(value)]),
			),
		});
		// Autopick's model and effort for the agent the person picked: the
		// first message decides them, before the agent reads it.
		if (autoPick === true) {
			conversation.switchAutopick(true, chosen === true);
		}
		return Response.json(conversation.state);
	};

	/**
	 * The sessions the agents hold in `?task=`'s tree that no conversation
	 * does, such as ones started in their CLI, to bring in.
	 */
	readonly listSessions = async (request: Request): Promise<Response> => {
		const [, cwd] = await this.treeFor(
			new URL(request.url).searchParams.get("task"),
		);
		return Response.json(await this.held().sessions(cwd));
	};

	/** Brings in a session an agent holds, as a conversation in `task`'s tree. */
	readonly bringSession = async (request: Request): Promise<Response> => {
		const { agent, session, task, title } = await body(request);
		const [named, cwd, base, caller] = await this.treeFor(task);
		const conversation = await this.held().bring(
			String(agent ?? ""),
			String(session ?? ""),
			{
				task: named,
				base,
				caller,
				cwd,
				title: typeof title === "string" && title !== "" ? title : null,
			},
		);
		return Response.json(conversation.state);
	};

	// The agent's own `splates` sends this as it takes or lands a task. `from`
	// names the task it is leaving, so removing some other task moves nothing.
	// A subagent runs with its caller's env, so its claim of a part of the
	// conversation's task arrives here too, and leaves the conversation be.
	// `add` sends `base` itself, since it tells this before the record that
	// names the base is written, and handing out a part leaves it be as well.
	readonly moveConversation = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { task, from, base: sent, ended, reason } = await body(request);
		const [named, cwd, recorded, caller, autoQueued] = await this.treeFor(task);
		const base = typeof sent === "string" ? sent : recorded;
		const leaving = from === undefined || from === conversation.state.task;
		if (leaving && !(await this.isPartOf(base, conversation.state.task))) {
			if (named === null) {
				// Return to an earlier still-open task rather than dropping to main
				// or auto-archiving and orphaning the original task.
				const restored = await this.openPreviousTask(conversation);
				if (restored !== null) {
					conversation.move(
						restored[0],
						restored[1],
						restored[2],
						restored[3],
						{ returned: true },
					);
					conversation.markAutoQueued(restored[4]);
					return Response.json(conversation.state);
				}
			}
			const finished =
				named === null &&
				conversation.state.task !== null &&
				(ended === undefined || (ended === "removed" && reason === undefined))
					? (await this.projectService().finished.list()).find(
							(each) => each.task === conversation.state.task,
						)
					: undefined;
			const merged =
				named === null &&
				(ended === "merged" ||
					(ended === undefined && finished?.ended === "merged"));
			const blocked =
				named === null &&
				(reason === "blocked" ||
					(reason === undefined &&
						finished?.ended === "removed" &&
						finished?.reason === "blocked"));
			conversation.move(named, cwd, base, caller, { merged, blocked });
			if (named !== null) {
				conversation.markAutoQueued(autoQueued);
			}
		}
		return Response.json(conversation.state);
	};

	readonly promptConversation = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const form = await request.formData();
		const direct: Upload[] = (await uploads(form)).map(
			({ name, mimeType, bytes }) => ({ title: name, mimeType, bytes }),
		);
		const stagedIds = form
			.getAll("upload")
			.map((each) => String(each).trim())
			.filter((each) => each !== "");
		const staged: Upload[] = [];
		for (const stagedId of stagedIds) {
			if (this.#media === null) {
				fail("usage", "staged uploads are not enabled here", { id: stagedId });
			}
			const taken = await this.#media.take(stagedId);
			staged.push({
				title: taken.name,
				mimeType: taken.mimeType,
				stagedPath: taken.dataPath,
				sha256: taken.sha256,
				size: taken.size,
				dispose: taken.dispose,
			});
		}
		const files: Upload[] = [...direct, ...staged];
		const from = DEVICES.find(
			(each) => each === request.headers.get(FROM_HEADER),
		);
		const text = String(form.get("text") ?? "");
		await conversation.prompt(text, files, from, {
			person: true,
			dictated: form.get("dictated") === "true",
			id: form.get("id")?.toString() || undefined,
			archiveAfterMerge: form.get("archiveAfterMerge") === "true",
		});
		return Response.json(conversation.state);
	};

	// Only a file the person sent in it, by the name its message gives.
	readonly conversationAttachment = async (
		request: Request,
	): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const name = new URL(request.url).pathname.split("/")[5] ?? "";
		const attachment = await conversation.attachment(decodeURIComponent(name));
		if (attachment === null) {
			return refuse(
				404,
				"not_found",
				`conversation ${conversation.id} sent no file ${name}`,
			);
		}
		const type =
			MEDIA_TYPES[name.split(".").at(-1)?.toLowerCase() ?? ""] ??
			(attachment.mimeType.startsWith("video/")
				? attachment.mimeType
				: undefined);
		const cache = {
			// Named for what is in it, so it never changes.
			"cache-control": "private, max-age=31536000, immutable",
		};
		if ("path" in attachment) {
			return fileStreamResponse(
				request,
				attachment.path,
				attachment.size,
				this.#project?.fs ?? new NodeFs(),
				type,
				cache,
			);
		}
		return fileResponse(request, attachment.bytes, type, cache);
	};

	// One version of an artifact an agent kept: 404 `not_found` for a name or
	// version the record lacks, 404 `gone` for one whose bytes were deleted, so
	// the page shows a placeholder for it.
	readonly conversationArtifact = async (
		request: Request,
	): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		return artifactResponse(request, conversation);
	};

	readonly answerConversation = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { ask, answer } = await body(request);
		conversation.answer(String(ask ?? ""), answer as Answer);
		return Response.json(conversation.state);
	};

	readonly cancelConversation = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		await conversation.cancel();
		return Response.json(conversation.state);
	};

	/**
	 * Checkpoints a running agent for the person and leaves it stopped,
	 * answering without waiting on the agent; one whose task is merging gets
	 * to finish the merge first.
	 */
	readonly pauseConversation = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { task, status } = conversation.state;
		if (status !== "running" && status !== "starting") {
			fail(
				"usage",
				`conversation ${conversation.id} is ${status}: only a running agent pauses`,
				{ conversation: conversation.id },
			);
		}
		const worktree =
			task === null ? null : await this.projectService().find(task);
		const merging =
			worktree !== null &&
			(worktree.status === "merging" || worktree.mergeSince !== null);
		void conversation.pause(merging).catch(() => {});
		return Response.json(conversation.state);
	};

	/**
	 * Starts a conversation's agent again in a new session on its task,
	 * answering once it is told to claim the task.
	 */
	readonly restartConversation = async (
		request: Request,
	): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		await conversation.restart();
		return Response.json(conversation.state);
	};

	/**
	 * Takes a conversation off its task, its agent stopped, for another to
	 * take on, answering with the prompt that has the next one claim it.
	 */
	readonly handOffConversation = async (
		request: Request,
	): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const prompt = await conversation.handOff();
		return Response.json({ state: conversation.state, prompt });
	};

	/** What a background command prints, as it prints it, until it ends. */
	readonly backgroundOutput = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const background = new URL(request.url).pathname.split("/")[5] ?? "";
		return new Response(
			conversation.backgroundOutput(decodeURIComponent(background)),
			{
				headers: {
					"content-type": "text/plain; charset=utf-8",
					"cache-control": "no-cache",
					"x-content-type-options": "nosniff",
				},
			},
		);
	};

	readonly stopBackground = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { background } = await body(request);
		await conversation.stopBackground(String(background ?? ""));
		return Response.json(conversation.state);
	};

	readonly cancelEval = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { run } = await body(request);
		await conversation.cancelEval(String(run ?? ""));
		return Response.json(conversation.state);
	};

	readonly unqueueConversation = async (
		request: Request,
	): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { index } = await body(request);
		return Response.json(conversation.unqueue(Number(index ?? -1)));
	};

	readonly sendQueuedNow = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		await conversation.sendNow();
		return Response.json(conversation.state);
	};

	readonly chooseSetting = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { id, value } = await body(request);
		await conversation.choose(String(id ?? ""), String(value ?? ""));
		return Response.json(conversation.state);
	};

	readonly switchAutopick = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { on } = await body(request);
		conversation.switchAutopick(on === true);
		return Response.json(conversation.state);
	};

	readonly renameConversation = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { name } = await body(request);
		await conversation.rename(String(name ?? ""));
		return Response.json(conversation.state);
	};

	readonly markUnread = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { unread } = await body(request);
		await conversation.markUnread(unread === true);
		return Response.json(conversation.state);
	};

	readonly markRead = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { read } = await body(request);
		await conversation.markRead(Number(read));
		return Response.json(conversation.state);
	};

	readonly visitConversation = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { card } = await body(request);
		await conversation.visit(reminderCardOf(card));
		return Response.json(conversation.state);
	};

	readonly attachRig = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { id } = await body(request);
		const run = this.#rigRuns?.list().find((each) => each.id === id);
		if (!run || run.state === "exited" || run.state === "stopping") {
			return Response.json(
				{ error: "No active run with that id" },
				{ status: 404 },
			);
		}
		if (conversation.state.archived) {
			return Response.json(
				{ error: "Conversation is archived" },
				{ status: 409 },
			);
		}
		conversation.attachRig({
			id: run.id,
			label: run.label,
			startedAt: run.startedAt,
		});
		await conversation.log.flush();
		return Response.json(conversation.state.rig);
	};

	readonly pinConversation = async (request: Request): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { pinned } = await body(request);
		await conversation.pin(pinned === true);
		return Response.json(conversation.state);
	};

	readonly setArchiveAfterMerge = async (
		request: Request,
	): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { armed } = await body(request);
		conversation.setArchiveAfterMerge(armed === true);
		return Response.json(conversation.state);
	};

	readonly reparentConversation = async (
		request: Request,
	): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		// A subagent stays under the one it answers to.
		const { parent } = await body(request);
		if (parent !== null && typeof parent !== "string") {
			fail("usage", "parent is a conversation's id, or null for the top", {
				conversation: conversation.id,
			});
		}
		if (parent === conversation.id) {
			fail(
				"usage",
				`conversation ${conversation.id} cannot nest under itself`,
				{ conversation: conversation.id },
			);
		}
		await conversation.reparent(parent);
		return Response.json(conversation.state);
	};

	readonly archiveConversation = async (
		request: Request,
	): Promise<Response> => {
		const conversation = await this.conversationAt(request);
		const { archived } = await body(request);
		// The agents it handed tasks to or started may be in other projects.
		const all = (await this.#anywhere().list()).map(
			(each) => each.conversation,
		);
		if (archived === false) {
			await conversation.unarchive();
			// Those its archiving took with it come back with it.
			await Promise.all(
				all
					.filter((each) => each.state.archivedWith === conversation.id)
					.map((each) => each.unarchive()),
			);
		} else {
			// The agents a lane's orchestrator started work its lanes: they go
			// with it, stopped mid-work if they were at it, as the page confirmed.
			await Promise.all(
				all
					.filter(
						(each) =>
							each.state.startedBy === conversation.id && !each.state.archived,
					)
					.map((each) => each.archive(conversation.id)),
			);
			await conversation.archive();
		}
		return Response.json(conversation.state);
	};

	// The agent's own `splates artifact add` and `remove`, and the person's delete
	// of one version's bytes, which `remove` leaves kept.
	readonly addArtifact = async (request: Request): Promise<Response> =>
		addVersion(request, await this.conversationAt(request));

	readonly removeArtifact = async (request: Request): Promise<Response> =>
		removeNamed(request, await this.conversationAt(request));

	readonly deleteArtifactVersion = async (
		request: Request,
	): Promise<Response> =>
		deleteVersion(request, await this.conversationAt(request));

	readonly conversationEvents = async (): Promise<Response> => {
		this.held();
		return (this.#stream as ConversationStream).events();
	};

	async disposeAsync(): Promise<void> {
		this.#stream?.dispose();
		await this.#listing.disposeAsync();
	}

	/** Where a conversation for `task` runs, as `treeOf` says. */
	private treeFor(task: unknown): Promise<Tree> {
		return treeOf(this.projectService(), task);
	}

	/** The most recent earlier task this conversation left open that still exists; null for none. */
	private async openPreviousTask(conversation: {
		suspendedTasks(): readonly string[];
	}): Promise<Tree | null> {
		const service = this.projectService();
		for (const prev of [...conversation.suspendedTasks()].reverse()) {
			const worktree = await service.find(prev);
			if (worktree.exists) {
				return [
					prev,
					worktree.path,
					worktree.base ?? null,
					worktree.caller ?? null,
					worktree.state?.autoQueued === true,
				];
			}
		}
		return null;
	}

	/** The project task-only routes work on, never General's null one. */
	private projectService(): Project["service"] {
		if (this.#project === null) {
			fail("not_found", "General conversations have no project tasks", {});
		}
		return this.#project.service;
	}

	/**
	 * Whether a task landing on `base` is a part of `task`, or a part of one
	 * of its parts, following each base back while it is a task's branch.
	 */
	private async isPartOf(
		base: string | null,
		task: string | null,
	): Promise<boolean> {
		const service = this.projectService();
		const seen = new Set<string>();
		for (
			let parent = service.taskFor(base);
			parent !== null && !seen.has(parent);
			parent = service.taskFor((await service.find(parent)).base)
		) {
			if (parent === task) {
				return true;
			}
			seen.add(parent);
		}
		return false;
	}

	/** The conversation a `/api/conversations/<id>` path names. */
	private conversationAt(request: Request) {
		return this.held().find(new URL(request.url).pathname.split("/")[3] ?? "");
	}
}
