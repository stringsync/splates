import { fail } from "../exit";
import type { Worktree } from "./worktree";
import type { WorktreeService } from "./worktree-service";

/** A retry that was granted: the task back to working, and the attempts it had spent. */
export interface Granted {
	worktree: Worktree;
	/** The merge attempts it had spent before the grant. */
	attempts: number;
}

/** What `retry` does, without the printing, for `splates server`'s page too. */
export async function grantRetry(
	service: WorktreeService,
	task: string,
): Promise<Granted> {
	const found = await service.find(task);
	if (found.gone) {
		fail("not_found", `no task '${task}'`, { task });
	}
	if (!found.budgetSpent) {
		fail(
			"usage",
			`'${task}' has spent ${found.mergeAttempts} of its ${found.mergeAttemptLimit} merge attempts and ${found.conflictAttempts} of its ${found.conflictAttemptLimit} conflicted rebases: only a task that spent one budget can be granted more`,
			{ task, attempts: found.mergeAttempts },
		);
	}

	// Whoever picks the task up takes it with `claim`, the same as any other
	// resume.
	return {
		worktree: await found.save({
			status: "working",
			mergeAttempts: 0,
			conflictAttempts: 0,
			retries: (found.state?.retries ?? 0) + 1,
		}),
		attempts: found.mergeAttempts,
	};
}
