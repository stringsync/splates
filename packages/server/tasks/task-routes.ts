import { basename, dirname } from "node:path";
import { SystemTimer } from "core/time";
import type { DeferralDestination } from "../board";
import type { ConversationList } from "../conversations";
import type { ReapedCred } from "../creds";
import { fail } from "../exit";
import { mergeEstimates, quarantinedTests, TaskBranches } from "../merge";
import type { Project, ProjectWatch } from "../server/shared";
import {
	fileStreamResponse,
	isLocal,
	MEDIA_TYPES,
	refuse,
	revealCommand,
} from "../server/shared";
import type { LocalMediaStore } from "../uploads";
import { type DeferResult, defer } from "./defer";
import { parseDiff } from "./diff";
import { editorOf } from "./editors";
import { grantRetry } from "./grant-retry";
import { mergeOutput } from "./merge-output";
import { inTree } from "./open";
import { openQuestions } from "./open-questions";
import { remove } from "./remove";

/**
 * What a project's page reads of its tasks, and what it does to them. Each
 * handler is a property, so `serveProject` spreads them into the project's
 * routes; what they work on stays private, out of the spread.
 */
export class TaskRoutes {
	readonly #project: Project;
	readonly #conversations: ConversationList;
	readonly #watch: ProjectWatch;
	readonly #timer = new SystemTimer();
	readonly #onCredsCleared?: (reaped: ReapedCred[]) => Promise<void> | void;
	readonly #media: LocalMediaStore | null;

	constructor(
		project: Project,
		conversations: ConversationList,
		watch: ProjectWatch,
		onCredsCleared?: (reaped: ReapedCred[]) => Promise<void> | void,
		media: LocalMediaStore | null = null,
	) {
		this.#project = project;
		this.#conversations = conversations;
		this.#watch = watch;
		this.#onCredsCleared = onCredsCleared;
		this.#media = media;
	}

	/** The question cards a task's conversation asked that nobody has answered. */
	readonly questions = async (request: Request): Promise<Response> => {
		const task = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		const open = await openQuestions(this.#conversations, task);
		return Response.json({
			questions: open.map(({ number, text }) => ({ number, text })),
		});
	};

	// Only a file a queued or started task holds, or one kept with a finished
	// task's plan, so the page, and whoever a tunnel lets reach it, can read
	// nothing on this machine that was not put there on purpose.
	readonly file = async (request: Request): Promise<Response> => {
		const { fs } = this.#project;
		const params = new URL(request.url).searchParams;
		const path = params.get("path") ?? "";
		const type = MEDIA_TYPES[path.split(".").at(-1)?.toLowerCase() ?? ""];
		const target = await this.resolveOwnedFile(path);
		const stat =
			target === null ? null : await fs.stat(target).catch(() => null);
		if (target === null || stat === null || stat.isDirectory()) {
			return refuse(404, "not_found", `nothing here shows ${path}`);
		}
		return fileStreamResponse(request, target, stat.size, fs, type, {});
	};

	// Reveals a served media file in Finder / Explorer / Files on this machine.
	// Strictly local-only (`isLocal(host)`); remote/tunnel visitors are refused.
	readonly revealFile = async (request: Request): Promise<Response> => {
		if (!isLocal(request.headers.get("host") ?? "")) {
			return refuse(
				403,
				"forbidden",
				"revealing files is only available on this machine",
			);
		}
		const { ps } = this.#project;
		const body = (await request.json().catch(() => ({}))) as {
			path?: unknown;
		};
		const path = typeof body.path === "string" ? body.path : "";
		const resolved = await this.resolveOwnedFile(path);
		if (resolved === null) {
			return refuse(404, "not_found", `nothing here shows ${path}`);
		}
		const argv = revealCommand(ps.platform, resolved, dirname(resolved));
		if (argv === null) {
			return refuse(
				501,
				"unsupported",
				`revealing files is not supported on ${ps.platform}`,
			);
		}
		const { exitCode } = await ps
			.spawnCapture(argv)
			.catch(() => ({ exitCode: null }));
		if (exitCode !== 0) {
			return refuse(
				503,
				"reveal_failed",
				`\`${argv[0]}\` could not reveal ${basename(resolved)}`,
			);
		}
		return new Response(null, { status: 204 });
	};

	/** Resolves an owned file path on disk (active task, queued task, uploaded media, or finished archive). */
	private async resolveOwnedFile(path: string): Promise<string | null> {
		const { tasks: queue, service, fs } = this.#project;
		if (queue.owns(path) || service.owns(path) || this.#media?.owns(path)) {
			if (await fs.exists(path).catch(() => false)) {
				return path;
			}
		}
		if (service.finished.owns(path)) {
			const resolved = await service.finished.resolveMedia(path);
			if (resolved !== null && (await fs.exists(resolved).catch(() => false))) {
				return resolved;
			}
		}
		const task = service.owns(path)
			? heldBy(path)
			: queue.owns(path)
				? Number(basename(dirname(path)))
				: null;
		if (task !== null) {
			// A task's own file went when it ended; its finished record kept a copy.
			const copy = await service.finished.copyOf(task, basename(path));
			if (copy !== null && (await fs.exists(copy).catch(() => false))) {
				return copy;
			}
		}
		return null;
	}

	// A file the page names, in the person's editor inside the tree it belongs
	// to, which a link cannot say. Only a file under this project's trees, so
	// the page can open nothing else on this machine.
	readonly open = async (request: Request): Promise<Response> => {
		const { service, fs, ps } = this.#project;
		const body = (await request.json().catch(() => ({}))) as {
			editor?: unknown;
			path?: unknown;
			line?: unknown;
		};
		const editor = editorOf(String(body.editor));
		if (editor === null) {
			return refuse(400, "usage", `no editor '${String(body.editor)}'`);
		}
		const path = typeof body.path === "string" ? body.path : "";
		const line = Number.isInteger(body.line) ? Number(body.line) : null;
		const found = path.startsWith("/")
			? await inTree(
					path,
					{ root: service.git.root, worktrees: service.config.worktreeRoot },
					(tree) => fs.exists(tree),
				)
			: null;
		if (found === null) {
			return refuse(
				404,
				"not_found",
				`${path} is in none of this project's trees`,
			);
		}
		const argv = editor.argv(found.tree, found.file, line);
		const { exitCode } = await ps
			.spawnCapture(argv)
			.catch(() => ({ exitCode: null }));
		if (exitCode !== 0) {
			return refuse(
				503,
				"no_editor",
				`\`${argv[0]}\` did not open ${found.file}: is its command installed?`,
			);
		}
		return new Response(null, { status: 204 });
	};

	// Names only, and only what git would show anyone with the repo: enough to
	// point an agent at a file with `@`, and nothing inside one.
	readonly paths = async (request: Request): Promise<Response> => {
		const { service } = this.#project;
		const task = new URL(request.url).searchParams.get("task") ?? "";
		const worktree = task === "" ? null : await service.find(task);
		if (worktree !== null && !worktree.exists) {
			fail("not_found", `no worktree for '${task}'`, { task });
		}
		return Response.json(
			await service.git.paths(worktree?.path ?? service.git.root),
		);
	};

	// Every task that merged or was removed here, newest first, for the Tasks
	// page to look back on.
	readonly finishedTasks = async (): Promise<Response> =>
		Response.json(await this.#project.service.finished.list());

	// How long each step of a merge usually takes here, for the card of one
	// under way, from as far back in the journal as a few hundred tasks reach.
	readonly mergeEstimates = async (): Promise<Response> =>
		Response.json(mergeEstimates(await this.#project.journal.tail(5000)));

	// The tests that flaked in merges often enough that their failures no
	// longer refuse one, for the Stats page.
	readonly quarantined = async (): Promise<Response> =>
		Response.json(await quarantinedTests(this.#project.journal));

	// What a step of a task's merge under way printed, as it prints it, for
	// the merge card's step to open: its checks, or its premerge.
	readonly mergeOutput = async (request: Request): Promise<Response> => {
		const [, , , task = "", , index = ""] = new URL(request.url).pathname.split(
			"/",
		);
		const { service, fs } = this.#project;
		const output = await mergeOutput(
			{ service, fs, timer: this.#timer },
			decodeURIComponent(task),
			Number.parseInt(index, 10),
		);
		if (output === null) {
			return refuse(404, "not_found", "that merge step printed nothing here");
		}
		return new Response(output, {
			headers: { "content-type": "text/plain; charset=utf-8" },
		});
	};

	// One finished task with the SPLATES.md it ended on, by key or archived task name.
	readonly finishedTask = async (request: Request): Promise<Response> => {
		const key = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		const found =
			(await this.#project.service.finished.read(key)) ??
			(await this.#project.service.finished.findByTask(key));
		if (found === null) {
			return refuse(404, "not_found", `no finished task ${key}`);
		}
		return Response.json(found);
	};

	// What a task changed against its base, for its review in the page.
	readonly diff = async (request: Request): Promise<Response> => {
		const task = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		const worktree = await this.#project.service.find(task);
		const files = worktree.hasBranch ? await worktree.diff() : null;
		if (files === null) {
			fail("not_found", `no branch for '${task}'`, { task });
		}
		return Response.json(files);
	};

	// What a landed commit changed, for the Done card of an eval loop.
	readonly commitDiff = async (request: Request): Promise<Response> => {
		const sha = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		const text = /^[0-9a-f]{7,40}$/u.test(sha)
			? await this.#project.service.git.commitDiff(sha)
			: null;
		if (text === null) {
			return refuse(404, "not_found", `no commit ${sha}`);
		}
		return Response.json(
			parseDiff(text).map((file) => ({ ...file, uncommitted: false })),
		);
	};

	// `splates retry` from the page: another round of merge attempts for a
	// task that spent its own.
	readonly retryTask = async (request: Request): Promise<Response> => {
		const { journal, service } = this.#project;
		const task = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		const { worktree } = await journal.record(
			"retry",
			task,
			() => grantRetry(service, task),
			({ attempts }) => ({ attempts }),
		);
		this.#watch.tick();
		return Response.json(worktree.state);
	};

	// A merge waiting for the premerge lock moved to the front of the line,
	// for a critical merge. The waiting `splates merge` takes the request on
	// its next look at the line.
	readonly bumpMerge = async (request: Request): Promise<Response> => {
		const task = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		const { service, premerge } = this.#project;
		const worktree = await service.find(task);
		if (worktree === null || worktree.mergePlace === null) {
			return refuse(409, "not_waiting", `'${task}' is not waiting to merge`);
		}
		await premerge.bump?.(task);
		return Response.json({});
	};

	// `splates remove` from the page, which asks first while an agent works on
	// the task, so it goes past an external agent's lease. Each conversation
	// in its tree stops before the tree goes, and carries on in the main tree.
	readonly removeTask = async (request: Request): Promise<Response> => {
		await this.removeNamed(
			decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? ""),
		);
		return Response.json({});
	};

	/** Removes `task` as the page's remove does, stopping each conversation in it. */
	readonly removeNamed = async (task: string): Promise<void> => {
		const { journal, service, log, tasks: queue, slots, creds } = this.#project;
		const on = (await this.#conversations.list()).filter(
			(each) => each.state.task === task,
		);
		for (const conversation of on) {
			await conversation.cancel();
			await conversation.stop();
		}
		const { reapedCreds } = await journal.record(
			"remove",
			task,
			() =>
				remove(
					{
						service,
						log,
						tasks: queue,
						slots,
						branches: TaskBranches.of({
							git: service.git,
							config: service.config,
							creds,
						}),
						creds,
					},
					task,
					{ force: true, conversation: on[0]?.id },
				),
			({ released }) => ({ why: null, released }),
		);
		if (reapedCreds.length > 0) {
			await this.#onCredsCleared?.(reapedCreds);
		}
		for (const conversation of on) {
			conversation.move(null, service.git.root);
		}
		this.#watch.tick();
	};

	// `splates defer` from the page: stops any active agent immediately,
	// discards the worktree, preserves notes on the board task, returns the
	// task to queue (with empty-queue fallback) or board, and optionally
	// archives the conversation.
	readonly deferTask = async (request: Request): Promise<Response> => {
		const task = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		const body = (await request.json().catch(() => ({}))) as {
			destination?: unknown;
			conversation?: unknown;
			why?: unknown;
			archive?: unknown;
		};
		if (body.destination !== "queue" && body.destination !== "board") {
			return refuse(400, "usage", "destination must be 'queue' or 'board'");
		}
		const conversation =
			typeof body.conversation === "string" && body.conversation !== ""
				? body.conversation
				: undefined;
		const why = typeof body.why === "string" ? body.why : "";
		const archive = body.archive === true;
		const result = await this.deferNamed(task, {
			destination: body.destination,
			conversation,
			why,
			archive,
		});
		return Response.json({
			task,
			destination: result.destination,
			fallback: result.fallback,
			released: result.released,
		});
	};

	/** Defers `task` from the page, stopping each conversation on it first. */
	readonly deferNamed = async (
		task: string,
		{
			destination,
			conversation,
			why = "",
			archive = false,
		}: {
			destination: DeferralDestination;
			conversation?: string;
			why?: string;
			archive?: boolean;
		},
	): Promise<DeferResult> => {
		const { journal, service, log, tasks: queue, slots, creds } = this.#project;
		const allConversations = await this.#conversations.list();
		const on = allConversations.filter((each) => each.state.task === task);
		if (
			conversation !== undefined &&
			!on.some((each) => each.id === conversation)
		) {
			const named = allConversations.find((each) => each.id === conversation);
			if (named !== undefined) {
				on.push(named);
			}
		}
		for (const each of on) {
			await each.cancel();
			await each.stop();
		}
		const result = await journal.record(
			"defer",
			task,
			() =>
				defer(
					{
						service,
						log,
						tasks: queue,
						slots,
						branches: TaskBranches.of({
							git: service.git,
							config: service.config,
							creds,
						}),
						creds,
					},
					task,
					{
						force: true,
						conversation: conversation ?? on[0]?.id,
						destination,
						why,
						requireWhy: false,
					},
				),
			({ destination: actual, fallback, released }) => ({
				why,
				destination: actual,
				fallback,
				released,
			}),
		);
		if (result.reapedCreds.length > 0) {
			await this.#onCredsCleared?.(result.reapedCreds);
		}
		for (const each of on) {
			each.move(null, service.git.root);
			if (archive) {
				await each.archive();
			}
		}
		this.#watch.tick();
		return result;
	};
}

/** The task whose attached file `path` is: `<task>/started/<file>` or `attached/<task>/<file>`. */
function heldBy(path: string): string | null {
	const parts = path.split("/");
	const attached = parts.lastIndexOf("attached");
	if (attached !== -1) {
		return parts[attached + 1] ?? null;
	}
	const started = parts.lastIndexOf("started");
	return started > 0 ? (parts[started - 1] ?? null) : null;
}
