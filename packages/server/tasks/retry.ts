import { color, type Logger } from "core/log";
import type { Config } from "../config";
import type { Journal } from "../records";
import { type Granted, grantRetry } from "./grant-retry";
import type { WorktreeService } from "./worktree-service";

/** `retry`, recorded in the journal with the attempts the task had spent. */
export function recordRetry(
	ctx: {
		journal: Journal;
		service: WorktreeService;
		config: Config;
		log: Logger;
	},
	task: string,
): Promise<Granted> {
	return ctx.journal.record(
		"retry",
		task,
		() => retry(ctx, task),
		({ attempts }) => ({ attempts }),
	);
}

/**
 * The way back from `budget_exhausted`. A task that has spent its merge
 * attempts or its conflicted rebases gets both budgets back whole, instead of
 * `remove` and redo.
 *
 * Only once they are spent, and only for a person: the budget's whole job is
 * to make an agent stop and ask. An agent that granted itself more would be
 * back to grinding against a moving trunk forever, so the skill leaves it to
 * the person, who has looked at the tree first.
 */
async function retry(
	{
		service,
		config,
		log,
	}: { service: WorktreeService; config: Config; log: Logger },
	task: string,
): Promise<Granted> {
	const granted = await grantRetry(service, task);
	const { worktree } = granted;

	log.info(
		[
			`${color.green("retry")} ${worktree.task}`,
			`  attempts: 0 of ${config.mergeRetryCount}`,
			`  status:   working`,
			"",
			`Run \`splates claim ${worktree.task}\` to pick it up.`,
		].join("\n"),
	);
	return granted;
}
