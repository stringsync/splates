import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeTimer } from "core/time/testing";
import type { Classification } from "../autopick";
import type { TaskRecord } from "../board";
import { QueueRunner } from "./queue-runner";
import { FakePicker, type QueueStart, queuePrompt } from "./testing";

describe("queuePrompt planning hints", () => {
	it("omits any planning hint when no classification ran or scores are inconclusive", () => {
		expect(queuePrompt(queuedTask())).not.toContain("Planning hint:");
		expect(
			queuePrompt(queuedTask(), {
				kinds: { bugfix: 0.5, design: 0.5, open: 0.5, devops: 0.5 },
				depth: { shallow: 0.5, moderate: 0.5, deep: 0.5 },
				clarity: { settled: 0.5, unresolved: 0.5 },
				stakes: { routine: 0.5, sensitive: 0.5 },
				verification: { automated: 0.5, visual: 0.5 },
			}),
		).not.toContain("Planning hint:");
	});

	it("includes the settled/routine/automated hint when passed a confident classification", () => {
		const prompt = queuePrompt(queuedTask(), settledRoutine());
		expect(prompt).toContain("Planning hint:");
		expect(prompt).toContain("skip a Plan card and build directly");
	});

	it("includes the unresolved and visual hints from cached autoPick classification", () => {
		const unresolvedPrompt = queuePrompt(
			queuedTask({
				autoPick: {
					pick: { agent: "claude" },
					kind: "design",
					depth: "moderate",
					reasons: [],
					at: "2026-10-19T12:00:00.000Z",
					classified: { key: "k", classification: unresolved() },
				},
			}),
		);
		expect(unresolvedPrompt).toContain("Planning hint:");
		expect(unresolvedPrompt).toContain("question card");

		const visualPrompt = queuePrompt(
			queuedTask({
				autoPick: {
					pick: { agent: "claude" },
					kind: "design",
					depth: "moderate",
					reasons: [],
					at: "2026-10-19T12:00:00.000Z",
					classified: { key: "k", classification: visual() },
				},
			}),
		);
		expect(visualPrompt).toContain("Planning hint:");
		expect(visualPrompt).toContain("before/after mockups");
	});

	it("passes fresh picker classification into QueueRunner's opening prompt without falling back to stale cache", async () => {
		const started: QueueStart[] = [];
		const picker = new FakePicker();
		picker.classification = settledRoutine();
		const runner = QueueRunner.watch({
			queued: async () => [queuedTask()],
			tasks: async () => [],
			picker,
			start: async (start) => {
				started.push(start);
			},
			log: new MemoryLogger(),
			timer: new FakeTimer(),
		});
		await runner.sweep();
		runner.dispose();
		expect(started).toHaveLength(1);
		expect(started[0]?.prompt).toContain("skip a Plan card and build directly");

		// When a fresh decision has no classification (judge failed / absent), do not reuse a stale cached hint.
		const startedNoJudge: QueueStart[] = [];
		const pickerNoJudge = new FakePicker();
		pickerNoJudge.classification = null;
		const runnerNoJudge = QueueRunner.watch({
			queued: async () => [
				queuedTask({
					autoPick: {
						pick: { agent: "claude" },
						kind: "bugfix",
						depth: "shallow",
						reasons: [],
						at: "2026-10-19T12:00:00.000Z",
						classified: { key: "stale", classification: settledRoutine() },
					},
				}),
			],
			tasks: async () => [],
			picker: pickerNoJudge,
			start: async (start) => {
				startedNoJudge.push(start);
			},
			log: new MemoryLogger(),
			timer: new FakeTimer(),
		});
		await runnerNoJudge.sweep();
		runnerNoJudge.dispose();
		expect(startedNoJudge).toHaveLength(1);
		expect(startedNoJudge[0]?.prompt).not.toContain("Planning hint:");
	});
});

function queuedTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
	return {
		id: 42,
		subject: "Tighten parser edge case",
		text: "Handle trailing commas.",
		stage: "queued",
		position: 1,
		from: null,
		takenBy: null,
		files: [],
		blockedBy: [],
		lane: 1,
		createdAt: "2026-10-19T12:00:00.000Z",
		...overrides,
	};
}

function settledRoutine(): Classification {
	return {
		kinds: { bugfix: 0.9, design: 0.1, open: 0.1, devops: 0.1 },
		depth: { shallow: 0.85, moderate: 0.2, deep: 0.1 },
		clarity: { settled: 0.9, unresolved: 0.1 },
		stakes: { routine: 0.9, sensitive: 0.1 },
		verification: { automated: 0.9, visual: 0.1 },
	};
}

function unresolved(): Classification {
	return {
		kinds: { bugfix: 0.1, design: 0.8, open: 0.8, devops: 0.1 },
		depth: { shallow: 0.1, moderate: 0.7, deep: 0.3 },
		clarity: { settled: 0.2, unresolved: 0.85 },
		stakes: { routine: 0.7, sensitive: 0.2 },
		verification: { automated: 0.7, visual: 0.2 },
	};
}

function visual(): Classification {
	return {
		kinds: { bugfix: 0.2, design: 0.5, open: 0.1, devops: 0.1 },
		depth: { shallow: 0.5, moderate: 0.5, deep: 0.1 },
		clarity: { settled: 0.8, unresolved: 0.2 },
		stakes: { routine: 0.9, sensitive: 0.1 },
		verification: { automated: 0.3, visual: 0.85 },
	};
}
