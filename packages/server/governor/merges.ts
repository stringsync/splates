import type { Event } from "../records";

/** One merge attempt, as the scorecard counts it. */
export interface MergeFact {
	/** When it landed or was refused, as epoch ms. */
	at: number;
	project: string;
	task: string | null;
	/** It landed; false for a refusal. */
	landed: boolean;
	/** How long its merge check (the gate's test step) ran, in ms; null when it ran none or did not say. */
	checkMs: number | null;
	/** From the task's start (`add`) to its landing, in ms; null when unknown or refused. */
	claimToMergeMs: number | null;
}

/**
 * Every merge in `events`, one project's journal, oldest first: each
 * landing, with its check's time and the time since its task began, and
 * each refusal, so a rise in failures shows.
 */
export function mergeFacts(
	project: string,
	events: readonly Event[],
): MergeFact[] {
	const began = new Map<string, number>();
	const facts: MergeFact[] = [];
	for (const event of events) {
		if (
			event.action === "add" &&
			event.reason === null &&
			event.task !== null
		) {
			began.set(event.task, Date.parse(event.at));
			continue;
		}
		if (event.action !== "merge") {
			continue;
		}
		const at = Date.parse(event.at);
		if (Number.isNaN(at)) {
			continue;
		}
		const landed = event.reason === null;
		const test = event.stepsMs?.test ?? event.gateMs ?? null;
		const start = event.task === null ? undefined : began.get(event.task);
		facts.push({
			at,
			project,
			task: event.task,
			landed,
			checkMs: typeof test === "number" ? test : null,
			claimToMergeMs: landed && start !== undefined ? at - start : null,
		});
	}
	return facts;
}
