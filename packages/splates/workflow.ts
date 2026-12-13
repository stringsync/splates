import { commaList } from "@splates/server/comma-list";
import { type Repository, repository } from "@splates/server/records";
import type { SplatesDeps } from "@splates/server/server";
import { WorkflowCommands, WorkflowStore } from "@splates/server/workflows";
import { cli } from "core/cmd";
import { z } from "zod";
import { here } from "./flags";

const optionalPositiveInt = z.coerce.number().int().positive().optional();

/** `splates workflow`, mounted on the root CLI for versioned workflows and single-owner runs. */
export const splatesWorkflow = cli<SplatesDeps>("workflow").description(
	"discover checked-in .agents/workflows/ templates, track auto-versioned notes and single-owner runs with loops, detours, and v0 one-offs, and print fresh active-step Markdown on start, current, and next",
);

splatesWorkflow
	.command("list")
	.use(repository({ needs: "read" }))
	.description(
		"list checked-in workflows (or runs / v0 one-offs) with cursor/limit pagination",
	)
	.option("one-offs", z.boolean(), {
		default: false,
		description: "list ad-hoc v0 one-off runs instead of checked-in templates",
	})
	.option("runs", z.boolean(), {
		default: false,
		description: "list workflow runs instead of templates",
	})
	.option("live", z.boolean(), {
		default: false,
		description: "show only workflows with live runs, or only live runs",
	})
	.option("workflow", z.string().optional(), {
		description: "list runs belonging to this workflow template",
	})
	.option("group", z.string().optional(), {
		description: "filter workflow templates by group or project",
	})
	.option("cursor", z.string().optional(), {
		description: "pagination cursor from a previous page",
	})
	.option("limit", optionalPositiveInt, {
		description: "maximum number of items per page (default 20, max 100)",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		await commands.list({
			oneOffs: opts["one-offs"],
			runs: opts.runs,
			live: opts.live,
			workflow: opts.workflow,
			group: opts.group,
			cursor: opts.cursor,
			limit: opts.limit,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("search")
	.use(repository({ needs: "read" }))
	.description(
		"search prior workflow runs and v0 one-offs by title, steps, notes, linked tasks, or conversations",
	)
	.arg("query", z.string(), { description: "text to search for" })
	.option("one-offs", z.boolean(), {
		default: false,
		description: "restrict search to v0 one-off runs",
	})
	.option("live", z.boolean(), {
		default: false,
		description: "restrict search to active and paused runs",
	})
	.option("workflow", z.string().optional(), {
		description: "restrict search to runs of this workflow template",
	})
	.option("cursor", z.string().optional(), {
		description: "pagination cursor from a previous page",
	})
	.option("limit", optionalPositiveInt, {
		description: "maximum number of results per page",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		await commands.search(opts.query, {
			oneOffs: opts["one-offs"],
			live: opts.live,
			workflow: opts.workflow,
			cursor: opts.cursor,
			limit: opts.limit,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("show")
	.use(repository({ needs: "read" }))
	.description(
		"show a workflow template (with versions, optional step diff, notes, and runs) or a single run by ID",
	)
	.arg("target", z.string(), { description: "workflow name or run ID" })
	.option("version", optionalPositiveInt, {
		description: "focus a specific numbered version (e.g. 2)",
	})
	.option("diff", optionalPositiveInt, {
		description:
			"compare the focused version against this earlier version number",
	})
	.option("cursor", z.string().optional(), {
		description: "pagination cursor for versions",
	})
	.option("limit", optionalPositiveInt, {
		description: "maximum number of versions, notes, and runs to display",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		await commands.show(opts.target, {
			version: opts.version,
			diff: opts.diff,
			cursor: opts.cursor,
			limit: opts.limit,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("start")
	.use(repository({ needs: "tasks" }))
	.description(
		"start a durable single-owner workflow run from a template, inline v0 one-off steps, or --from-run, printing outline and fresh active-step Markdown",
	)
	.arg("workflow", z.string(), {
		default: "",
		description:
			"checked-in workflow name under .agents/workflows/<name>/ (omit for a v0 one-off or --from-run)",
	})
	.option("from-run", z.string().optional(), {
		description:
			"clone steps and description from an existing run ID as a new v0 one-off",
	})
	.option("title", z.string().optional(), {
		description: "title for a v0 one-off run or cloned run",
	})
	.option("description", z.string().optional(), {
		description: "one-line description for a v0 one-off run",
	})
	.option("group", z.string().optional(), {
		description: "project or area group for a one-off run",
	})
	.repeated("step", z.string(), {
		description:
			"inline step for a v0 one-off run (repeat for multiple steps; supports (external), (user), (loop) markers)",
	})
	.option("summary", z.string().optional(), {
		description:
			"optional change summary if auto-versioning creates a new version",
	})
	.option("conversation", z.string().optional(), {
		description:
			"attach to this conversation ID (defaults to $SPLATES_CONVERSATION)",
	})
	.option("task", z.string().optional(), {
		description:
			"attach to this task slug (defaults to current task worktree if any)",
	})
	.option("lane", optionalPositiveInt, {
		description: "attach to this lane number",
	})
	.option("owner", z.string().optional(), {
		description: "explicit single-owner lease ID",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		const identity = await callerIdentity(ctx, {
			owner: opts.owner,
			conversation: opts.conversation,
			task: opts.task,
		});
		await commands.start({
			workflow: opts.workflow || undefined,
			fromRunId: opts["from-run"],
			title: opts.title,
			description: opts.description,
			group: opts.group,
			steps: opts.step,
			summary: opts.summary,
			owner: identity.owner,
			conversationId: identity.conversationId,
			task: identity.task,
			lane: opts.lane ?? null,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("current")
	.use(repository({ needs: "read" }))
	.description(
		"print the compact outline, settled step notes, and full fresh Markdown body of the active step",
	)
	.arg("run", z.string(), {
		default: "",
		description:
			"run ID (omit to use the active run for this conversation or task)",
	})
	.option("conversation", z.string().optional(), {
		description: "find active run for this conversation ID",
	})
	.option("task", z.string().optional(), {
		description: "find active run for this task slug",
	})
	.option("lane", optionalPositiveInt, {
		description: "find active run for this lane number",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		const identity = await callerIdentity(ctx, {
			conversation: opts.conversation,
			task: opts.task,
		});
		await commands.current({
			runId: opts.run || undefined,
			conversationId: identity.conversationId ?? undefined,
			task: identity.task ?? undefined,
			lane: opts.lane,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("next")
	.use(repository({ needs: "tasks" }))
	.description(
		"advance the active step, loop round, or detour step and print the fresh Markdown body of what comes next",
	)
	.arg("run", z.string(), {
		default: "",
		description:
			"run ID (omit to use the active run for this conversation or task)",
	})
	.option("note", z.string().optional(), {
		description: "concise settled note for the completed step or loop round",
	})
	.option("done", z.boolean(), {
		default: false,
		description:
			"advance out of an active (loop) step instead of starting another round",
	})
	.option("pause", z.boolean(), {
		default: false,
		description:
			"pause the run and release its single-owner lease after advancing",
	})
	.option("pause-reason", z.string().optional(), {
		description: "reason recorded when pausing the run",
	})
	.option("external-done", z.boolean(), {
		default: false,
		description:
			"quiet escape hatch: mark an active (external) or (user) step done without holding the agent lease",
	})
	.option("takeover", z.boolean(), {
		default: false,
		description:
			"explicitly transfer the single-owner lease from another active owner",
	})
	.option("owner", z.string().optional(), {
		description: "explicit single-owner lease ID",
	})
	.option("conversation", z.string().optional(), {
		description: "conversation ID (defaults to $SPLATES_CONVERSATION)",
	})
	.option("task", z.string().optional(), {
		description: "task slug used when resolving an omitted run ID",
	})
	.option("lane", optionalPositiveInt, {
		description: "lane number used when resolving an omitted run ID",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		const identity = await callerIdentity(ctx, {
			owner: opts.owner,
			conversation: opts.conversation,
			task: opts.task,
		});
		await commands.next({
			runId: opts.run || undefined,
			owner: identity.owner,
			note: opts.note,
			done: opts.done,
			pause: opts.pause,
			pauseReason: opts["pause-reason"],
			externalDone: opts["external-done"],
			takeover: opts.takeover,
			conversationId: identity.conversationId,
			task: identity.task ?? undefined,
			lane: opts.lane,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("pause")
	.use(repository({ needs: "tasks" }))
	.description(
		"pause a workflow run and release its single-owner lease for clean handoff or external waits",
	)
	.arg("run", z.string(), {
		default: "",
		description:
			"run ID (omit to use the active run for this conversation or task)",
	})
	.option("reason", z.string().optional(), {
		description: "why the run is paused",
	})
	.option("takeover", z.boolean(), {
		default: false,
		description: "allow pausing a run owned by another owner",
	})
	.option("owner", z.string().optional(), {
		description: "explicit single-owner lease ID",
	})
	.option("conversation", z.string().optional(), {
		description: "conversation ID (defaults to $SPLATES_CONVERSATION)",
	})
	.option("task", z.string().optional(), {
		description: "task slug used when resolving an omitted run ID",
	})
	.option("lane", optionalPositiveInt, {
		description: "lane number used when resolving an omitted run ID",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		const identity = await callerIdentity(ctx, {
			owner: opts.owner,
			conversation: opts.conversation,
			task: opts.task,
		});
		await commands.pause({
			runId: opts.run || undefined,
			owner: identity.owner,
			reason: opts.reason,
			takeover: opts.takeover,
			conversationId: identity.conversationId ?? undefined,
			task: identity.task ?? undefined,
			lane: opts.lane,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("detour")
	.use(repository({ needs: "tasks" }))
	.description(
		"snapshot a template or inline detour by value inside the active step; finishing it returns its settled outcome to the parent step",
	)
	.arg("target", z.string(), {
		description:
			"template name under .agents/workflows/ or label for an inline detour (with --step or --body)",
	})
	.option("run", z.string().optional(), {
		description:
			"run ID (omit to use the active run for this conversation or task)",
	})
	.repeated("step", z.string(), {
		description: "inline step for an ad-hoc detour (repeat for multiple steps)",
	})
	.option("body", z.string().optional(), {
		description:
			"single-step inline detour instructions when --step is omitted",
	})
	.option("takeover", z.boolean(), {
		default: false,
		description: "explicitly transfer the single-owner lease",
	})
	.option("owner", z.string().optional(), {
		description: "explicit single-owner lease ID",
	})
	.option("conversation", z.string().optional(), {
		description: "conversation ID (defaults to $SPLATES_CONVERSATION)",
	})
	.option("task", z.string().optional(), {
		description: "task slug used when resolving an omitted run ID",
	})
	.option("lane", optionalPositiveInt, {
		description: "lane number used when resolving an omitted run ID",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		const identity = await callerIdentity(ctx, {
			owner: opts.owner,
			conversation: opts.conversation,
			task: opts.task,
		});
		await commands.detour({
			target: opts.target,
			runId: opts.run,
			steps: opts.step,
			body: opts.body,
			owner: identity.owner,
			takeover: opts.takeover,
			conversationId: identity.conversationId,
			task: identity.task ?? undefined,
			lane: opts.lane,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("note")
	.use(repository({ needs: "tasks" }))
	.description("record a workflow-level or version-level note")
	.arg("workflow", z.string(), { description: "workflow name" })
	.arg("text", z.string(), { description: "concise note to record" })
	.option("version", optionalPositiveInt, {
		description:
			"attach the note to a specific version number (omit for workflow-level)",
	})
	.option("author", z.string().optional(), {
		description: "note author label",
	})
	.option("run", z.string().optional(), {
		description: "run ID associated with this note",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		await commands.note({
			workflow: opts.workflow,
			body: opts.text,
			version: opts.version ?? null,
			author: opts.author ?? ctx.ps.env("SPLATES_CONVERSATION") ?? null,
			runId: opts.run ?? null,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("link-task")
	.use(repository({ needs: "tasks" }))
	.description(
		"link a child task to a workflow step without taking the run lease or mutating workflow progress",
	)
	.arg("run", z.string(), { description: "workflow run ID" })
	.arg("task", z.string(), { description: "child task slug or #id to link" })
	.option("step", z.string().optional(), {
		description: "1-based step index or step ID (defaults to active step)",
	})
	.option("label", z.string().optional(), {
		description: "optional short label for the linked task",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		await commands.linkTask({
			runId: opts.run,
			task: opts.task,
			step: opts.step,
			label: opts.label ?? null,
			json: opts.json,
		});
	});

splatesWorkflow
	.command("promote")
	.use(repository({ needs: "tasks" }))
	.description(
		"promote a run (typically a v0 one-off) into a checked-in .agents/workflows/<name>/ template",
	)
	.arg("run", z.string(), { description: "workflow run ID to promote" })
	.arg("name", z.string(), {
		description: "new workflow slug under .agents/workflows/",
	})
	.option("description", z.string().optional(), {
		description: "one-line description for WORKFLOW.md frontmatter",
	})
	.option("group", z.string().optional(), {
		description: "project or area group for WORKFLOW.md frontmatter",
	})
	.option("paths", z.string().optional(), {
		description: "comma-separated path globs for WORKFLOW.md frontmatter",
	})
	.option("summary", z.string().optional(), {
		description: "optional version summary for the initial v1 snapshot",
	})
	.option("overwrite", z.boolean(), {
		default: false,
		description:
			"overwrite an existing template directory if one already exists",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const commands = await commandsOf(ctx);
		await commands.promote({
			runId: opts.run,
			name: opts.name,
			description: opts.description,
			group: opts.group,
			paths: opts.paths === undefined ? undefined : commaList(opts.paths),
			summary: opts.summary,
			overwrite: opts.overwrite,
			json: opts.json,
		});
	});

/** Builds `WorkflowCommands` scoped to the current worktree checkout when standing in one. */
async function commandsOf(
	ctx: SplatesDeps & Repository,
): Promise<WorkflowCommands> {
	const checkoutRoot = await checkoutRootOf(ctx);
	const workflows =
		checkoutRoot === ctx.git.root
			? ctx.workflows
			: new WorkflowStore(ctx.storage, {
					fs: ctx.fs,
					root: checkoutRoot,
					headCommit: () => ctx.git.head(checkoutRoot).catch(() => null),
				});
	return new WorkflowCommands({ workflows, log: ctx.log });
}

async function checkoutRootOf(ctx: SplatesDeps & Repository): Promise<string> {
	const { exitCode, stdout } = await ctx.ps.spawnCapture([
		"git",
		"-C",
		ctx.ps.cwd(),
		"rev-parse",
		"--show-toplevel",
	]);
	const top = stdout.trim();
	return exitCode === 0 && top !== "" ? top : ctx.git.root;
}

async function callerIdentity(
	ctx: SplatesDeps & Repository,
	opts: CallerIdentityOptions,
): Promise<{
	owner: string;
	conversationId: string | null;
	task: string | null;
}> {
	const conversationId =
		opts.conversation || ctx.ps.env("SPLATES_CONVERSATION") || null;
	const task = opts.task || (await here(ctx)) || null;
	const owner =
		opts.owner ||
		(conversationId !== null
			? `conversation:${conversationId}`
			: task !== null
				? `task:${task}`
				: "cli:local");
	return { owner, conversationId, task };
}

interface CallerIdentityOptions {
	owner?: string;
	conversation?: string;
	task?: string;
}
