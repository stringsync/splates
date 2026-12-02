import type { Logger } from "core/log";
import type { Fs } from "core/system";
import { SystemWallClock } from "core/time";
import type { Config } from "../config";
import { type DiagramRenderer, validateD2Blocks } from "../diagrams";
import { fail } from "../exit";
import type { Git } from "../git";
import { PLAN_FILE, Plans, ready, unfinished, whatIsLeft } from "../plans";
import type { Worktree } from "../tasks";

const wallClock = new SystemWallClock();

/**
 * Refuses a merge before it spends anything: an unapproved plan, a review the user asked for and has not
 * approved, a dirty tree, a branch tracking the plan, an exhausted budget, a lease held elsewhere,
 * unchecked questions and steps, or invalid D2 diagrams in `SPLATES.md`.
 */
export async function refuseUnready(
	{ git, fs, config }: { git: Git; fs: Fs; config: Config; log: Logger },
	worktree: Worktree,
	/** The numbers of the question cards its conversation asked that nobody answered. */
	asking: () => Promise<string[]> = async () => [],
	/** What the task's work is blocked on that has not ended, each as a line. */
	blockers: () => Promise<string[]> = async () => [],
	/** Why the task waits for the user's merge review; null when it does not. */
	unreviewed: () => Promise<string | null> = async () => null,
	/** Shared D2 renderer for validating `d2` blocks in `SPLATES.md`; absent creates one only when needed. */
	diagrams?: DiagramRenderer,
	/** Why the task's latest Plan card still needs the user's approval; null when it does not. */
	unapproved: () => Promise<string | null> = async () => null,
): Promise<void> {
	const { task, base } = worktree;
	const unapprovedWhy = await unapproved();
	if (unapprovedWhy !== null) {
		fail("blocked", `${unapprovedWhy} No merge attempt was spent.`, {
			task,
		});
	}
	const unreviewedWhy = await unreviewed();
	if (unreviewedWhy !== null) {
		fail("review", `${unreviewedWhy} No merge attempt was spent.`, {
			task,
		});
	}
	const dirty = await worktree.uncommitted();
	if (dirty.length > 0) {
		fail(
			"dirty",
			`'${task}' has uncommitted changes: commit them before merging`,
			{ task, paths: dirty },
		);
	}
	// The plan is the task's own, kept beside the code and never in it: a
	// branch that tracks it would land it on the base for every task to share.
	const plans = await git.tracked(`refs/heads/${worktree.branch}`, [PLAN_FILE]);
	if (plans.length > 0) {
		fail(
			"blocked",
			`'${task}' tracks ${plans.join(" and ")}, which must never land on ${base}: \`git rm --cached ${plans.join(" ")}\`, commit, and merge again. No merge attempt was spent.`,
			{ task, paths: plans },
		);
	}
	if (worktree.budgetSpent) {
		// Once per budget: an agent that keeps trying is one refusal, not many.
		if (worktree.state?.gateFailures?.at(-1)?.reason !== "budget_exhausted") {
			await worktree.save({
				gateFailures: [
					...(worktree.state?.gateFailures ?? []),
					{
						reason: "budget_exhausted",
						at: new Date(wallClock.now()).toISOString(),
					},
				],
			});
		}
		const spent =
			worktree.mergeAttempts >= config.mergeRetryCount
				? `its ${config.mergeRetryCount} merge attempts`
				: `its ${config.mergeConflictCount} conflicted rebases`;
		fail(
			"budget_exhausted",
			`'${task}' has used ${spent}: ask the user for more with a run-command card naming \`splates retry ${task}\`, which only the user runs, from its Grant, and end your turn; or \`splates remove ${task}\` and start over against current ${base}`,
			{
				task,
				mergeAttempts: worktree.mergeAttempts,
				conflictAttempts: worktree.conflictAttempts,
			},
		);
	}
	if (worktree.leaseHeldByOther) {
		fail(
			"lease_held",
			`'${task}' is held by pid ${worktree.lease?.pid} on ${worktree.lease?.hostname}: another agent is driving this tree`,
			{ task, lease: worktree.lease },
		);
	}
	const waiting = await blockers();
	if (waiting.length > 0) {
		fail(
			"blocked",
			`'${task}' waits on ${waiting.join(" and ")}: work on what does not need ${waiting.length === 1 ? "it" : "them"}, and merge again once ${waiting.length === 1 ? "it ends" : "they end"}; a notice comes to the conversation when the last one does. No merge attempt was spent.`,
			{ task, blockers: waiting },
		);
	}
	// An unchecked question is one the user has yet to answer, or an answer
	// the agent has yet to act on; an unchecked step is work not yet done.
	// A legacy `## Blocked` still counts beside the conversation's own cards.
	const plan = (await new Plans(fs).read(worktree.path)) ?? "";
	const found = unfinished(plan);
	const asked = (await asking()).filter(
		(number) => !found.questions.includes(number),
	);
	const left = { ...found, questions: [...found.questions, ...asked] };
	if (!ready(left)) {
		fail(
			"blocked",
			`'${task}' is not ready to merge: ${whatIsLeft(left)}. Act on each answer and check it off, or ask the user and end your turn; finish each step and check it off, or \`splates task add\` it and drop it; then merge again`,
			{ task, blocked: left.questions, steps: left.steps },
		);
	}
	const badDiagrams = await validateD2Blocks(plan, diagrams);
	if (badDiagrams.length > 0) {
		fail(
			"blocked",
			`'${task}' has invalid D2 diagrams in ${PLAN_FILE}:\n${badDiagrams.map((each) => `  - ${each}`).join("\n")}\nFix each diagram in ${PLAN_FILE} and merge again. No merge attempt was spent.`,
			{ task, diagrams: badDiagrams },
		);
	}
}
