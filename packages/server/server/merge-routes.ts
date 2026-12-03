import { SystemWallClock } from "core/time";
import type { Conversation, Conversations } from "../conversations";
import {
	NoopConversations,
	reviewHold,
	unapprovedPlan,
} from "../conversations";
import type { ReapedCred } from "../creds";
import type { DiagramRenderer } from "../diagrams";
import { fail } from "../exit";
import {
	MergeAsk,
	merge,
	type RunMerge,
	ServedMerges,
	WorktreePs,
} from "../merge";
import { openRepository } from "../records";
import { openQuestions, type WorktreeService } from "../tasks";
import { LOCAL_WORKER } from "../workers";
import type { Project } from "./project-types";
import { refuse } from "./shared";

const wallClock = new SystemWallClock();

/** How long a read of a merge waits for something new, under a fetch's own timeout. */
const MERGE_READ_WAIT_MS = 20_000;

/**
 * The routes that run the merges `splates merge` asks the server for, so a
 * task's edits to the merge code never run its own landing. Pass the
 * project's conversations to have a merge refuse while its task has a
 * question card nobody answered or a pending merge review.
 */
// `splates merge` asks for the merge, reads what it says until it ends, then
// says it has read the end.
export class MergeRoutes {
	readonly merges: ServedMerges;

	constructor(
		readonly project: Project,
		open: typeof openRepository = openRepository,
		conversations: Conversations | null = null,
		diagrams: DiagramRenderer | null = null,
		onCredsCleared?: (reaped: ReapedCred[]) => Promise<void> | void,
	) {
		this.merges = new ServedMerges({
			storage: project.storage,
			log: project.log,
			run: servedMerge(project, open, conversations, diagrams, onCredsCleared),
		});
	}

	readonly startMerge = async (request: Request): Promise<Response> => {
		const parsed = MergeAsk.safeParse(await request.json().catch(() => null));
		if (!parsed.success) {
			return refuse(
				400,
				"usage",
				`not a merge to run: ${parsed.error.message}`,
			);
		}
		// A worker whose checkout does not live on this server's disk merges on its own.
		if (!(await this.project.fs.exists(parsed.data.cwd))) {
			return new Response("Not Found", { status: 404 });
		}
		await this.merges.start(parsed.data);
		return Response.json({});
	};

	readonly readMerge = async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		const task = taskOf(url);
		const from = Number(url.searchParams.get("from") ?? "0");
		const wait = Number(url.searchParams.get("wait") ?? MERGE_READ_WAIT_MS);
		const answer = await this.merges.read(
			task,
			Number.isFinite(from) ? from : 0,
			Number.isFinite(wait) ? Math.min(wait, MERGE_READ_WAIT_MS) : 0,
		);
		return answer === null
			? refuse(404, "not_found", `no merge of '${task}' runs here`)
			: Response.json(answer);
	};

	readonly doneMerge = async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		await this.merges.done(
			taskOf(url),
			Number(url.searchParams.get("pid") ?? "0"),
		);
		return Response.json({});
	};
}

function taskOf(url: URL): string {
	return decodeURIComponent(url.pathname.split("/")[3] ?? "");
}

/**
 * Runs `ask`'s merge in its worktree as `splates merge` would have there,
 * with the server's process for its pid, then gives the task's lease back
 * to the command waiting on it, so its agent carries on with the task once
 * it ends.
 */
function servedMerge(
	project: Project,
	open: typeof openRepository,
	conversations: Conversations | null,
	diagrams: DiagramRenderer | null,
	onCredsCleared?: (reaped: ReapedCred[]) => Promise<void> | void,
): RunMerge {
	return async (ask, log, facts) => {
		const ps = new WorktreePs(project.ps, ask);
		const repository = await open({ fs: project.fs, ps, log }, { at: ask.cwd });
		try {
			if (repository.git.root !== project.service.git.root) {
				fail(
					"not_found",
					`${ask.cwd} is not in ${project.service.git.root}, the project asked`,
					{ task: ask.task },
				);
			}
			// The project's one premerge lock, whose tickets tell this process's
			// merges apart, and whose bumps the page sends it.
			await merge(
				{
					...repository,
					creds: project.creds,
					onCredsCleared,
					premerge: project.premerge,
					worker: ask.worker ?? ask.env.SPLATES_WORKER ?? LOCAL_WORKER,
					log,
					asking: async (task) =>
						(
							await openQuestions(
								conversations ?? new NoopConversations(),
								task,
							)
						).map((asked) => asked.number),
					unapproved: async (task) =>
						unapprovedWhy(
							(await (conversations ?? new NoopConversations()).list()).filter(
								(each) => each.state.task === task && !each.state.archived,
							),
						),
					unreviewed: async (task) =>
						unreviewedWhy(
							(await (conversations ?? new NoopConversations()).list()).filter(
								(each) => each.state.task === task && !each.state.archived,
							),
						),
					...(diagrams === null ? {} : { diagrams }),
				},
				ask.cwd,
				facts,
				{
					message: ask.message,
				},
			);
		} finally {
			try {
				await handBack(repository.service, ask);
			} finally {
				repository.dispose();
			}
		}
	};
}

/**
 * Why a task worked in `talks` cannot land before the user approves its plan:
 * one of them posted a Plan card whose latest revision has no user approval
 * since. Null when no Plan card was posted or the latest one was approved.
 */
export function unapprovedWhy(talks: readonly Conversation[]): string | null {
	const states = talks
		.map((each) => unapprovedPlan(each.state))
		.filter((each): each is "current" | "earlier" => each !== null);
	if (states.length === 0) {
		return null;
	}
	if (states.includes("earlier")) {
		return "This task has an unapproved Plan card from an earlier turn: re-post the full, updated Plan card reflecting everything settled in the conversation, then wait for the user to approve it (Approve or Approve & review) before merging.";
	}
	return "This task has a Plan card the user has not approved yet: wait for their approval on the Plan card (Approve or Approve & review) before merging.";
}

/**
 * Why a task worked in `talks` cannot land before the user reviews it: one
 * of them approved its plan with Approve & review or has a One-way or
 * Invasive plan without a merge review approval since. Null when none did.
 */
export function unreviewedWhy(talks: readonly Conversation[]): string | null {
	const hold = talks
		.map((each) => reviewHold(each.state))
		.find((each) => each !== null);
	if (hold === undefined) {
		return null;
	}
	const lead =
		hold === "one-way"
			? "This plan carries the One-way tag, so it lands only after the user approves a merge review"
			: hold === "invasive"
				? "This plan carries the Invasive tag, so it lands only after the user approves a merge review"
				: "The user approved this plan with Approve & review, so it lands only after they approve a merge review";
	return `${lead}: send the Ready to merge report, keeping \`- [ ] Show the user before merging\` under \`## Next\`, and end your turn; merge once they reply \`[SPLATES MERGE]\`.`;
}

/** Gives a task the server's merge holds back to the `splates merge` that asked. */
async function handBack(
	service: WorktreeService,
	ask: MergeAsk,
): Promise<void> {
	const worktree = await service.find(ask.task);
	const { lease } = worktree;
	if (worktree.state === null || lease === null || !worktree.leaseOurs) {
		return;
	}
	await worktree.save({
		lease: {
			...lease,
			pid: ask.pid,
			hostname: ask.hostname,
			heartbeatAt: new Date(wallClock.now()).toISOString(),
		},
	});
}
