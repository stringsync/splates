import { describe, expect, it } from "bun:test";
import {
	diffWorkflowVersions,
	formatActiveRunView,
	formatWorkflowCatalog,
	isValidWorkflowName,
	paginate,
	parseWorkflowMarkdown,
} from "./parse";
import type { WorkflowRun, WorkflowVersion } from "./types";

describe("parseWorkflowMarkdown", () => {
	it("parses frontmatter metadata, multiline paths, linked steps, markers, and inline continuations", () => {
		const md = [
			"---",
			"name: release-check",
			'description: "Verify release readiness before shipping"',
			"group: splates",
			"paths:",
			"  - splates/packages/**",
			"  - core/**",
			"---",
			"",
			"1. [Draft checklist](steps/draft.md) (loop)",
			"   Keep each round tight.",
			"2. Run smoke suite: Execute `bin/mono test` in staging.",
			"3. Human sign-off (external) (user)",
			"   Wait for the reviewer to confirm.",
		].join("\n");

		const parsed = parseWorkflowMarkdown(md, "fallback");
		expect(parsed.name).toBe("release-check");
		expect(parsed.description).toBe("Verify release readiness before shipping");
		expect(parsed.group).toBe("splates");
		expect(parsed.paths).toEqual(["splates/packages/**", "core/**"]);
		expect(parsed.steps).toEqual([
			{
				index: 1,
				id: "draft",
				title: "Draft checklist",
				markers: ["loop"],
				file: "steps/draft.md",
				inline: "Keep each round tight.",
				body: "Draft checklist\n\nKeep each round tight.",
			},
			{
				index: 2,
				id: "run-smoke-suite",
				title: "Run smoke suite",
				markers: [],
				file: null,
				inline: "Execute `bin/mono test` in staging.",
				body: "Run smoke suite\n\nExecute `bin/mono test` in staging.",
			},
			{
				index: 3,
				id: "human-sign-off",
				title: "Human sign-off",
				markers: ["external", "user"],
				file: null,
				inline: "Wait for the reviewer to confirm.",
				body: "Human sign-off\n\nWait for the reviewer to confirm.",
			},
		]);
	});

	it("supports inline YAML paths lists and deduplicates colliding step slugs", () => {
		const md = [
			"---",
			"description: Quick checks",
			"paths: [app/**, docs/**]",
			"---",
			"1. Review (loop, user)",
			"2. Review",
		].join("\n");

		const parsed = parseWorkflowMarkdown(md, "quick-checks");
		expect(parsed.name).toBe("quick-checks");
		expect(parsed.paths).toEqual(["app/**", "docs/**"]);
		expect(parsed.steps.map((step) => step.id)).toEqual(["review", "review-2"]);
		expect(parsed.steps[0]?.markers).toEqual(["loop", "user"]);
	});
});

describe("isValidWorkflowName", () => {
	it("accepts clean slugs and rejects traversal or separators", () => {
		expect(isValidWorkflowName("release-check")).toBe(true);
		expect(isValidWorkflowName("v2_audit.run")).toBe(true);
		expect(isValidWorkflowName("../escape")).toBe(false);
		expect(isValidWorkflowName("a/b")).toBe(false);
		expect(isValidWorkflowName("UpperCase")).toBe(false);
	});
});

describe("diffWorkflowVersions", () => {
	it("classifies added, removed, changed, and unchanged steps", () => {
		const v1: WorkflowVersion = {
			workflow: "ship",
			version: 1,
			hash: "h1",
			description: "Ship",
			paths: [],
			group: null,
			scripts: [],
			assets: [],
			commit: null,
			summary: null,
			createdAt: "2026-12-13T00:00:00.000Z",
			steps: [
				{
					index: 1,
					id: "build",
					title: "Build",
					markers: [],
					file: null,
					inline: "",
					body: "Run build",
				},
				{
					index: 2,
					id: "qa",
					title: "QA",
					markers: [],
					file: null,
					inline: "",
					body: "Check QA",
				},
				{
					index: 3,
					id: "old",
					title: "Old step",
					markers: [],
					file: null,
					inline: "",
					body: "Legacy",
				},
			],
		};
		const [firstStep, secondStep] = v1.steps;
		if (firstStep === undefined || secondStep === undefined) {
			throw new Error("expected initial steps");
		}
		const v2: WorkflowVersion = {
			...v1,
			version: 2,
			hash: "h2",
			steps: [
				firstStep,
				{
					...secondStep,
					markers: ["loop"],
					body: "Check QA carefully",
				},
				{
					index: 3,
					id: "announce",
					title: "Announce",
					markers: ["external"],
					file: null,
					inline: "",
					body: "Post update",
				},
			],
		};

		const diff = diffWorkflowVersions(v1, v2);
		expect(diff.changedCount).toBe(3);
		expect(diff.steps).toEqual([
			{
				id: "build",
				title: "Build",
				status: "unchanged",
				fromIndex: 1,
				toIndex: 1,
				markersChanged: false,
				bodyChanged: false,
			},
			{
				id: "qa",
				title: "QA",
				status: "changed",
				fromIndex: 2,
				toIndex: 2,
				markersChanged: true,
				bodyChanged: true,
			},
			{
				id: "announce",
				title: "Announce",
				status: "added",
				fromIndex: null,
				toIndex: 3,
				markersChanged: false,
				bodyChanged: false,
			},
			{
				id: "old",
				title: "Old step",
				status: "removed",
				fromIndex: 3,
				toIndex: null,
				markersChanged: false,
				bodyChanged: false,
			},
		]);
	});
});

describe("paginate", () => {
	it("walks all items across cursors and tolerates malformed cursors", () => {
		const items = ["a", "b", "c", "d", "e"];
		const p1 = paginate(items, { limit: 2 });
		expect(p1.items).toEqual(["a", "b"]);
		expect(p1.total).toBe(5);
		expect(p1.nextCursor).not.toBeNull();

		const p2 = paginate(items, {
			cursor: p1.nextCursor ?? undefined,
			limit: 2,
		});
		expect(p2.items).toEqual(["c", "d"]);
		expect(p2.nextCursor).not.toBeNull();

		const p3 = paginate(items, {
			cursor: p2.nextCursor ?? undefined,
			limit: 2,
		});
		expect(p3.items).toEqual(["e"]);
		expect(p3.nextCursor).toBeNull();

		const fallback = paginate(items, { cursor: "not-valid-base64", limit: 2 });
		expect(fallback.items).toEqual(["a", "b"]);
	});
});

describe("formatWorkflowCatalog & formatActiveRunView", () => {
	it("renders empty string for empty catalog and compact lines when templates exist", () => {
		expect(formatWorkflowCatalog([])).toBe("");
		const text = formatWorkflowCatalog([
			{
				name: "beta-grad",
				description: "Verify beta graduation readiness",
				paths: ["sound2score/**"],
				group: "sound2score",
			},
		]);
		expect(text).toContain("beta-grad: Verify beta graduation readiness");
		expect(text).toContain("paths: sound2score/**");
		expect(text).toContain("splates workflow start <name>");
	});

	it("renders outline, settled notes, active detour, and fresh step body", () => {
		const run: WorkflowRun = {
			id: "run-1",
			workflow: "edit-video",
			title: "edit-video",
			description: "Video workflow",
			version: 2,
			versionHash: "abc",
			group: "encore",
			status: "active",
			pauseReason: null,
			owner: {
				id: "conv-1",
				conversationId: "conv-1",
				acquiredAt: "2026-12-13T10:00:00.000Z",
			},
			attachment: { conversationId: "conv-1", task: "ep-1", lane: 4 },
			currentStepIndex: 1,
			steps: [
				{
					index: 1,
					id: "hook",
					title: "Write hook",
					markers: [],
					file: null,
					body: "Write hook",
					status: "done",
					note: "Settled on 3-second opener",
					round: 0,
					rounds: [],
					detours: [],
					linkedTasks: [],
					startedAt: "2026-12-13T10:00:00.000Z",
					completedAt: "2026-12-13T10:05:00.000Z",
				},
				{
					index: 2,
					id: "review",
					title: "Review cut",
					markers: ["loop"],
					file: "steps/review.md",
					body: "Old snapshot",
					status: "active",
					note: null,
					round: 2,
					rounds: [
						{
							round: 1,
							note: "Tightened pacing",
							recordedAt: "2026-12-13T10:07:00.000Z",
						},
					],
					detours: [],
					linkedTasks: [
						{
							task: "fix-audio",
							label: null,
							linkedAt: "2026-12-13T10:08:00.000Z",
						},
					],
					startedAt: "2026-12-13T10:05:00.000Z",
					completedAt: null,
				},
			],
			linkedConversations: ["conv-1"],
			clonedFromRunId: null,
			promotedToWorkflow: null,
			createdAt: "2026-12-13T10:00:00.000Z",
			updatedAt: "2026-12-13T10:08:00.000Z",
			completedAt: null,
		};

		const output = formatActiveRunView({
			run,
			activeStep: run.steps[1] ?? null,
			activeDetour: null,
			activeDetourStep: null,
			activeBody: "# Fresh Review Instructions\nCheck captions and levels.",
		});
		expect(output).toContain("[x] 1. Write hook - Settled on 3-second opener");
		expect(output).toContain("[>] 2. Review cut (loop) [round 2]");
		expect(output).toContain("round 1: Tightened pacing");
		expect(output).toContain("tasks: fix-audio");
		expect(output).toContain("# Fresh Review Instructions");
	});
});
