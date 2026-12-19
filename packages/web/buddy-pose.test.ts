import { describe, expect, it } from "bun:test";
import type { Tool } from "@splates/server/conversations";
import { tool } from "@splates/server/fixtures";
import { momentOf } from "./buddy-motion";
import { type BuddyPose, poseOfTool, poseOfWork } from "./buddy-pose";
import type { Work } from "./work";

function work(parts: Tool[], waits: Work["waits"] = []): Work {
	return {
		parts,
		waits,
		plan: null,
		at: null,
		until: null,
		running: true,
		working: true,
		going: true,
	};
}

describe("poseOfTool", () => {
	it.each<[string, Partial<Tool>, BuddyPose]>([
		["a read", { kind: "read" }, "reading"],
		["a search", { kind: "search" }, "reading"],
		["a fetch", { kind: "fetch" }, "reading"],
		["an edit", { kind: "edit" }, "editing"],
		["a thought", { kind: "think" }, "working"],
		[
			"a command that reads",
			{ command: "cd web && sed -n 1,40p a.ts" },
			"reading",
		],
		["any other command", { command: "git status" }, "working"],
		[
			"tests running",
			{ command: "bun test web/a.test.ts", status: "in_progress" },
			"testing",
		],
		[
			"a build running",
			{ command: "bin/splates build", status: "pending" },
			"testing",
		],
		["tests that passed", { command: "bun test", exitCode: 0 }, "passed"],
		[
			"a typecheck that failed",
			{ command: "bunx tsc", status: "failed" },
			"stuck",
		],
		[
			"a check exiting nonzero",
			{ command: "bun run check", exitCode: 1 },
			"stuck",
		],
		[
			"a refused merge",
			{ command: "SPLATES_ROOT=x splates merge --message m", exitCode: 1 },
			"stuck",
		],
		[
			"a failed grep",
			{ command: "grep -rn foo .", status: "failed" },
			"reading",
		],
	])("poses %s", (_, overrides, pose) => {
		expect(poseOfTool(tool({ kind: "execute", ...overrides }))).toBe(pose);
	});
});

describe("poseOfWork", () => {
	it("follows the latest tool call", () => {
		expect(
			poseOfWork(
				work([
					tool({ id: "a", kind: "read" }),
					tool({ id: "b", kind: "edit", status: "in_progress" }),
				]),
			),
		).toBe("editing");
	});

	it("works with no tool call yet", () => {
		expect(poseOfWork(work([]))).toBe("working");
	});

	it("waits on the user while a permission is open, whatever ran last", () => {
		expect(
			poseOfWork(
				work(
					[tool({ kind: "read" })],
					[{ from: "2026-12-04T10:00:00Z", to: null }],
				),
			),
		).toBe("waiting");
		expect(
			poseOfWork(
				work(
					[tool({ kind: "read" })],
					[{ from: "2026-12-04T10:00:00Z", to: "2026-12-04T10:01:00Z" }],
				),
			),
		).toBe("reading");
	});
});

describe("momentOf", () => {
	it("plays only on a real change of pose", () => {
		expect([
			momentOf(undefined, "merged"),
			momentOf("merged", "merged"),
			momentOf("working", "merged"),
			momentOf("napping", "idle"),
			momentOf("working", "idle"),
			momentOf("testing", "passed"),
			momentOf("testing", "stuck"),
			momentOf("reading", "editing"),
		]).toEqual([null, null, "hop", "wake", null, "passed", "stuck", null]);
	});
});
