import { messageOf } from "core/error";
import type { Logger } from "core/log";
import type { Fs, Ps } from "core/system";
import type { Git } from "../git";
import type { Projects } from "../projects";
import { serverOf } from "../workers";
import type { RemoveReason } from "./worktree";

/**
 * How long a server is waited on before it counts as unreachable: one that
 * stalled would otherwise hold the task command for fetch's own five minutes.
 */
export const SERVER_WAIT_MS = 30_000;

/** What `fetch` is used for here, so a test can stand in for it. */
type Send = (url: string, init: RequestInit) => Promise<Response>;

export class ConversationFollower {
	readonly #deps: { ps: Ps; fs?: Fs; log: Logger; send?: Send };

	constructor(deps: { ps: Ps; fs?: Fs; log: Logger; send?: Send }) {
		this.#deps = deps;
	}

	/**
	 * Tells `splates server` that the agent in a conversation took or left a task, so
	 * the conversation follows it into that worktree, or back to the main tree.
	 * An agent started from the page runs with its conversation and the server
	 * in its env; any other `splates` has neither, and says nothing. A server that
	 * cannot be reached is worth a line, never a failure: the task command has
	 * done its work.
	 */
	async follow(
		task: string | null,
		{
			from,
			base,
			ended,
			reason,
		}: {
			/** The task being left; given, the conversation moves only out of it. */
			from?: string;
			/**
			 * The branch `task` lands on, for an add to send before the task's
			 * record names it, so the server can tell a part from a task to follow.
			 */
			base?: string;
			/** How `from` ended when `task` is null (`merged` or `removed`). */
			ended?: "merged" | "removed";
			/** Why `from` was removed when `ended` is `removed`. */
			reason?: RemoveReason;
		} = {},
	): Promise<void> {
		const id = this.#deps.ps.env("SPLATES_CONVERSATION");
		const server = id === undefined ? null : await serverOf(this.#deps);
		if (id === undefined || server === null) {
			return;
		}
		const { url } = server;
		try {
			const response = await server.send(
				`${url}/api/conversations/${id}/task`,
				{
					method: "PUT",
					// The server refuses a write from any other origin than its own.
					headers: { "content-type": "application/json", origin: url },
					body: JSON.stringify({
						task,
						from,
						base,
						...(ended === undefined ? {} : { ended }),
						...(reason === undefined ? {} : { reason }),
					}),
					signal: AbortSignal.timeout(SERVER_WAIT_MS),
				},
			);
			if (!response.ok) {
				this.#deps.log.error(
					`splates server did not move the conversation: ${response.status}`,
				);
			}
		} catch (error) {
			this.#deps.log.error(
				`splates server at ${url} could not be told of the move: ${messageOf(error)}`,
			);
		}
	}

	/**
	 * Asks `splates server` to serve the project `git` is in, so the agent a task
	 * there was just handed to from another project starts: the server opens a
	 * project only once something asks for it. Outside `splates server` it says
	 * nothing; a server that cannot be reached is worth a line.
	 */
	async serveProject({
		git,
		projects,
	}: {
		git: Git;
		projects: Projects;
	}): Promise<void> {
		const server = await serverOf(this.#deps);
		const slug = (await projects.list()).find(
			(each) => each.root === git.root,
		)?.slug;
		if (server === null || slug === undefined) {
			return;
		}
		const { url } = server;
		try {
			const response = await server.send(`${url}/api/projects/${slug}/serve`, {
				method: "POST",
				headers: { origin: url },
				signal: AbortSignal.timeout(SERVER_WAIT_MS),
			});
			if (!response.ok) {
				this.#deps.log.error(
					`splates server did not serve ${slug}: ${response.status}`,
				);
			}
		} catch (error) {
			this.#deps.log.error(
				`splates server at ${url} could not be asked to serve ${slug}: ${messageOf(error)}`,
			);
		}
	}
}
