import type { Tool } from "@splates/server/conversations";
import type { Work } from "./work";

/**
 * What Buddy is doing, as its pose shows it: the agent's live activity in a
 * thread, from reading to napping after a long idle stretch.
 */
export type BuddyPose =
	| "idle"
	| "working"
	| "reading"
	| "editing"
	| "testing"
	| "passed"
	| "stuck"
	| "waiting"
	| "listening"
	| "offer"
	| "peek"
	| "merged"
	| "napping";

/** Poses that play once on arriving and then settle back to `working`. */
export const MOMENTS: ReadonlySet<BuddyPose> = new Set(["passed", "stuck"]);

const READING_KINDS = new Set(["read", "search", "fetch"]);
const EDITING_KINDS = new Set(["edit", "delete", "move"]);
// The first words of a shell command that only looks at files, as agents
// whose harness has no read tool of its own often read.
const READING_COMMANDS = new Set([
	"cat",
	"sed",
	"grep",
	"rg",
	"find",
	"ls",
	"head",
	"tail",
	"wc",
	"tree",
]);
// A check whose outcome Buddy reacts to: tests, builds, typechecks, lint,
// and a merge, whose gate runs them.
const CHECK =
	/(^|[\s/])(test|tests|vitest|jest|pytest|tsc|typecheck|lint|build|check|fix|premerge|prelock)(\s|$)|splates\s+merge\b/;

/** Buddy's pose for a live work row: what its latest tool call does or did. */
export function poseOfWork(work: Work): BuddyPose {
	if (work.waits?.some((wait) => wait.to === null) === true) {
		return "waiting";
	}
	const last = work.parts.findLast(
		(part): part is Tool => part.type === "tool",
	);
	return last === undefined ? "working" : poseOfTool(last);
}

/** Buddy's pose for one tool call, running or finished. */
export function poseOfTool(tool: Tool): BuddyPose {
	if (tool.kind !== null && READING_KINDS.has(tool.kind)) {
		return "reading";
	}
	if (tool.kind !== null && EDITING_KINDS.has(tool.kind)) {
		return "editing";
	}
	const command = (tool.command ?? "").trim();
	if (tool.kind !== "execute" || command === "") {
		return "working";
	}
	if (CHECK.test(command)) {
		if (tool.status === "pending" || tool.status === "in_progress") {
			return "testing";
		}
		return tool.status === "failed" ||
			(tool.exitCode !== undefined && tool.exitCode !== 0)
			? "stuck"
			: "passed";
	}
	return READING_COMMANDS.has(firstWord(command)) ? "reading" : "working";
}

function firstWord(command: string): string {
	// A `cd <dir> &&` prefix says where, not what.
	const ran = command.replace(/^cd\s+\S+\s*&&\s*/, "");
	return ran.split(/\s+/, 1)[0] ?? "";
}
