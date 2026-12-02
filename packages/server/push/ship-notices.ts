import type { RunState, StepState, TargetState, Waiting } from "../ship";
import { waitingIn } from "../ship/browser";
import { plain } from "./notices";

/** Something a ship did worth telling the person about, away from the page. */
export interface ShipNotice {
	run: string;
	/** What tells this notice apart from every other, in a notification and its click. */
	key: string;
	title: string;
	body: string;
}

interface SeenShips {
	prompts: Set<string>;
	runs: Map<string, RunState["status"]>;
}

/**
 * Tells which ship prompts opened, and which ships failed or finished, since
 * the last look, so a browser or phone hears of each once. The first look tells
 * nothing, as `Notices` does.
 */
export class ShipNotices {
	private seen: SeenShips | null = null;

	look(runs: readonly RunState[]): ShipNotice[] {
		const waiting = runs.flatMap(waitingIn);
		const before = this.seen;
		this.seen = {
			prompts: new Set(waiting.map(keyOfWaiting)),
			runs: new Map(runs.map((run) => [run.id, run.status])),
		};
		if (before === null) {
			return [];
		}
		const notices: ShipNotice[] = [];
		for (const each of waiting) {
			const key = keyOfWaiting(each);
			if (!before.prompts.has(key)) {
				notices.push({
					run: each.run,
					key,
					title: plain(`Ship needs you: ${each.does}`, 40),
					body: plain(`${each.target}: ${said(each)}`, 80),
				});
			}
		}
		for (const run of runs) {
			const was = before.runs.get(run.id);
			if (run.status === "failed" && was !== "failed") {
				const failed = failedStepIn(run);
				notices.push({
					run: run.id,
					key: `ship ${run.id} failed`,
					title:
						failed === null
							? "Ship failed"
							: plain(`Ship failed: ${failed.step.does}`, 40),
					body: plain(
						failed === null
							? targetNames(run)
							: failed.step.error
								? `${failed.target.name}: ${failed.step.error}`
								: failed.target.name,
						80,
					),
				});
			} else if (run.status === "done" && was !== "done") {
				notices.push({
					run: run.id,
					key: `ship ${run.id} done`,
					title: "Shipped",
					body: plain(shippedSummary(run), 80),
				});
			}
		}
		return notices;
	}
}

/** What tells a prompt apart from every other, in a notification and its click. */
function keyOfWaiting(waiting: Waiting): string {
	return `ship ${waiting.run} ${waiting.target} ${waiting.step} ${waiting.id}`;
}

function said({ prompt }: Waiting): string {
	switch (prompt.kind) {
		case "confirm":
		case "ask":
			return prompt.question;
		case "link":
			return "Sign in";
	}
}

function failedStepIn(
	run: RunState,
): { target: TargetState; step: StepState } | null {
	for (const target of run.targets) {
		const step = target.steps.find((each) => each.status === "failed");
		if (step !== undefined) {
			return { target, step };
		}
	}
	return null;
}

function targetNames(run: RunState): string {
	return run.targets.map((target) => target.name).join(", ");
}

function shippedSummary(run: RunState): string {
	const parts = run.targets.map((target) =>
		target.released !== undefined
			? `${target.name} ${target.released}`
			: target.name,
	);
	return parts.length > 0 ? parts.join(", ") : "All targets finished";
}
