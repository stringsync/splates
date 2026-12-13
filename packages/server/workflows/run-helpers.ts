import { fail } from "../exit";
import { slugifyStep } from "./parse";
import type {
	InlineStepInput,
	WorkflowDetour,
	WorkflowRun,
	WorkflowRunStep,
	WorkflowStepSpec,
} from "./types";

/** Converts inline step inputs into normalized `WorkflowStepSpec` entries with unique slugs. */
export function buildInlineStepSpecs(
	inputs: InlineStepInput[],
): WorkflowStepSpec[] {
	const used = new Set<string>();
	return inputs.map((each, idx) => {
		const index = idx + 1;
		const title = each.title.trim();
		const baseId = slugifyStep(title, index);
		let id = baseId;
		let suffix = 2;
		while (used.has(id)) {
			id = `${baseId}-${suffix}`;
			suffix += 1;
		}
		used.add(id);
		const body = each.body?.trim() || title;
		return {
			index,
			id,
			title,
			markers: [...(each.markers ?? [])],
			file: null,
			inline: body === title ? "" : body,
			body,
		};
	});
}

/** Instantiates ordered runtime step states from parsed step specs, activating step 1. */
export function instantiateRunSteps(
	specs: WorkflowStepSpec[],
	now: string,
): WorkflowRunStep[] {
	return specs.map((spec, idx) => ({
		index: idx + 1,
		id: spec.id,
		title: spec.title,
		markers: [...spec.markers],
		file: spec.file,
		body: spec.body,
		status: idx === 0 ? "active" : "pending",
		note: null,
		round: idx === 0 && spec.markers.includes("loop") ? 1 : 0,
		rounds: [],
		detours: [],
		linkedTasks: [],
		startedAt: idx === 0 ? now : null,
		completedAt: null,
	}));
}

/** Returns the currently active detour on `step`, or null when none is open. */
export function findActiveDetour(step: WorkflowRunStep): WorkflowDetour | null {
	return step.detours.find((each) => each.status === "active") ?? null;
}

/** Resolves a target step by 1-based index or step ID, defaulting to the active or final step. */
export function resolveTargetStep(
	run: WorkflowRun,
	stepRef: number | string | undefined,
): WorkflowRunStep | null {
	if (stepRef === undefined) {
		return run.steps[run.currentStepIndex] ?? run.steps.at(-1) ?? null;
	}
	if (typeof stepRef === "number") {
		return run.steps.find((each) => each.index === stepRef) ?? null;
	}
	const numeric = Number(stepRef);
	if (Number.isInteger(numeric) && numeric >= 1) {
		const byIndex = run.steps.find((each) => each.index === numeric);
		if (byIndex !== undefined) {
			return byIndex;
		}
	}
	return run.steps.find((each) => each.id === stepRef) ?? null;
}

/** Matches a case-insensitive substring query across a run's metadata, steps, notes, detours, and links. */
export function matchesRunQuery(run: WorkflowRun, query: string): boolean {
	const parts: string[] = [
		run.id,
		run.workflow ?? "",
		run.title,
		run.description,
		run.group ?? "",
		run.attachment.task ?? "",
		run.attachment.conversationId ?? "",
		...run.linkedConversations,
	];
	for (const step of run.steps) {
		parts.push(step.id, step.title, step.note ?? "");
		for (const round of step.rounds) {
			parts.push(round.note);
		}
		for (const linked of step.linkedTasks) {
			parts.push(linked.task, linked.label ?? "");
		}
		for (const detour of step.detours) {
			parts.push(detour.name, detour.outcome ?? "");
		}
	}
	return parts.join(" ").toLowerCase().includes(query);
}

/**
 * Enforces single-owner lease semantics on `run` before a mutation, resuming
 * paused runs and refusing concurrent mutations by another active owner unless
 * `takeover` is explicitly requested.
 */
export function claimRunOwner(
	run: WorkflowRun,
	owner: string,
	now: string,
	opts: ClaimOwnerOptions = {},
): void {
	const ownerId = owner.trim();
	if (ownerId === "") {
		fail("usage", "an owner identifier is required to mutate a workflow run");
	}
	if (run.status === "completed" || run.status === "cancelled") {
		fail("conflict", `workflow run '${run.id}' is already ${run.status}`, {
			run: run.id,
		});
	}
	if (
		run.owner !== null &&
		run.owner.id !== ownerId &&
		opts.takeover !== true
	) {
		fail(
			"conflict",
			`workflow run '${run.id}' is owned by '${run.owner.id}': pause it or pass --takeover to hand off ownership`,
			{ run: run.id, owner: run.owner.id },
		);
	}
	const conversationId =
		opts.conversationId ?? run.owner?.conversationId ?? null;
	run.status = "active";
	run.pauseReason = null;
	run.owner = {
		id: ownerId,
		conversationId,
		acquiredAt: run.owner?.id === ownerId ? run.owner.acquiredAt : now,
	};
	if (
		conversationId !== null &&
		!run.linkedConversations.includes(conversationId)
	) {
		run.linkedConversations.push(conversationId);
	}
}

/** Marks `step` done with `note` and advances `run` to the next step or `completed`. */
export function advanceParentStep(
	run: WorkflowRun,
	step: WorkflowRunStep,
	note: string | null,
	now: string,
): void {
	step.status = "done";
	step.note = note;
	step.completedAt = now;
	const nextIndex = run.currentStepIndex + 1;
	if (nextIndex >= run.steps.length) {
		run.currentStepIndex = run.steps.length;
		run.status = "completed";
		run.completedAt = now;
		run.owner = null;
		return;
	}
	run.currentStepIndex = nextIndex;
	const upcoming = run.steps[nextIndex];
	if (upcoming !== undefined) {
		upcoming.status = "active";
		upcoming.startedAt = now;
		if (upcoming.markers.includes("loop") && upcoming.round === 0) {
			upcoming.round = 1;
		}
	}
}

interface ClaimOwnerOptions {
	conversationId?: string | null;
	takeover?: boolean;
}
