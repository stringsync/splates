import { Markdown as Parsed } from "core/md";

/** A task's SPLATES.md split into the parts the task dialog shows. */
export interface PlanParts {
	/** `## Before`, as markdown; "" when it has none. */
	before: string;
	/** `## After`, or a legacy `## Goal`, as markdown; "" when it has none. */
	goal: string;
	/** `## Next`, as markdown; "" when it has none. */
	steps: string;
	/** `## Timeline`, what happened along the way; "" when none. */
	timeline: string;
	/** `## Verification`, what was checked and what it showed; "" when none. */
	verification: string;
	/** `## Outcome`, what came of the task; "" when it says none. */
	outcome: string;
	/**
	 * Legacy `## Notes`, still shown for finished tasks, then any other
	 * section under its heading, or the whole of
	 * a plan that keeps none of the sections the skill names.
	 */
	notes: string;
}

export function planParts(plan: string | null): PlanParts {
	if (plan === null) {
		return {
			before: "",
			goal: "",
			steps: "",
			timeline: "",
			verification: "",
			outcome: "",
			notes: "",
		};
	}
	const sections = Parsed.parse(plan).sections.filter(
		(section) => section.level === 2,
	);
	const named = (name: string) =>
		sections
			.find((section) => section.heading.toLowerCase() === name)
			?.body.trim() ?? "";
	const known = [
		"before",
		"after",
		"goal",
		"timeline",
		"next",
		"checks",
		"notes",
		"blocked",
		"verification",
		"outcome",
	];
	const others = sections.filter(
		(section) => !known.includes(section.heading.toLowerCase()),
	);
	const kept = sections.length > others.length;
	const notes = kept
		? [
				named("notes"),
				...others.map(
					(section) => `### ${section.heading}\n\n${section.body.trim()}`,
				),
			]
				.filter((part) => part !== "")
				.join("\n\n")
		: plan.replace(/^\s*#\s[^\n]*/, "").trim();
	return {
		before: named("before"),
		goal: named("after") || named("goal"),
		steps: named("next"),
		timeline: named("timeline"),
		verification: named("verification"),
		outcome: named("outcome"),
		notes,
	};
}

/** How many of the `- [ ]` steps in `steps` are checked, of how many. */
export function stepsIn(steps: string): { done: number; total: number } {
	const boxes = [...steps.matchAll(/^- \[([ xX])\]/gm)];
	return {
		done: boxes.filter(([, box]) => box !== " ").length,
		total: boxes.length,
	};
}
