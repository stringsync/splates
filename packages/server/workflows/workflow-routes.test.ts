import { describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { Duration } from "core/time";
import { FakeWallClock } from "core/time/testing";
import { MemoryStorage } from "../storage/testing";
import type {
	CompleteStepResponse,
	Page,
	PromoteRunResponse,
	WorkflowDetail,
	WorkflowIndexResponse,
	WorkflowNote,
	WorkflowRun,
	WorkflowStreamEvent,
	WorkflowVersion,
	WorkflowVersionDiff,
} from "./browser";
import { WorkflowRoutes, WorkflowStore } from "./index";

describe("WorkflowRoutes", () => {
	it("paginates All, Live now, and One-offs workflow index views with cursor and limit", async () => {
		const { fs, routes, store } = await makeRoutes();
		for (const name of ["alpha", "beta", "gamma"]) {
			await fs.mkdir(`/repo/.agents/workflows/${name}`, { recursive: true });
			await fs.write(
				`/repo/.agents/workflows/${name}/WORKFLOW.md`,
				[
					"---",
					`name: ${name}`,
					`description: Workflow ${name}`,
					`group: ${name === "beta" ? "sound2score" : "splates"}`,
					"---",
					"1. First step",
					"2. Second step",
				].join("\n"),
			);
		}
		await store.startRun({ workflow: "beta", owner: "conv-1" });
		await store.startRun({
			title: "One-off migration",
			owner: "conv-2",
			steps: [{ title: "Run script" }],
		});

		const allPage1 = (await (
			await routes.listWorkflows(
				new Request("http://localhost/api/workflows?tab=all&limit=2"),
			)
		).json()) as WorkflowIndexResponse;
		expect(allPage1.tab).toBe("all");
		if (allPage1.tab !== "all") {
			throw new Error("expected all tab");
		}
		expect(allPage1.total).toBe(3);
		expect(allPage1.items.map((each) => each.name)).toEqual(["alpha", "beta"]);
		expect(allPage1.nextCursor).not.toBeNull();

		const allPage2 = (await (
			await routes.listWorkflows(
				new Request(
					`http://localhost/api/workflows?tab=all&limit=2&cursor=${encodeURIComponent(allPage1.nextCursor ?? "")}`,
				),
			)
		).json()) as WorkflowIndexResponse;
		expect(allPage2.tab).toBe("all");
		if (allPage2.tab !== "all") {
			throw new Error("expected all tab");
		}
		expect(allPage2.items.map((each) => each.name)).toEqual(["gamma"]);
		expect(allPage2.nextCursor).toBeNull();

		const livePage = (await (
			await routes.listWorkflows(
				new Request("http://localhost/api/workflows?tab=live"),
			)
		).json()) as WorkflowIndexResponse;
		expect(livePage.tab).toBe("live");
		if (livePage.tab !== "live") {
			throw new Error("expected live tab");
		}
		expect(livePage.total).toBe(2);
		expect(livePage.items.map((each) => each.title).sort()).toEqual([
			"One-off migration",
			"beta",
		]);

		const oneOffsPage = (await (
			await routes.listWorkflows(
				new Request("http://localhost/api/workflows?tab=one-offs"),
			)
		).json()) as WorkflowIndexResponse;
		expect(oneOffsPage.tab).toBe("one-offs");
		if (oneOffsPage.tab !== "one-offs") {
			throw new Error("expected one-offs tab");
		}
		expect(oneOffsPage.total).toBe(1);
		expect(oneOffsPage.items[0]?.title).toBe("One-off migration");
		expect(oneOffsPage.items[0]?.version).toBe(0);
	});

	it("serves workflow detail, paginated versions, step diffs, paginated notes, and paginated runs", async () => {
		const { fs, clock, routes, events } = await makeRoutes();
		await fs.write(
			"/repo/.agents/workflows/beta-graduation/WORKFLOW.md",
			[
				"---",
				"name: beta-graduation",
				"description: Graduate a beta editor",
				"group: sound2score",
				"---",
				"1. Verify journey",
				"2. Publish proof",
			].join("\n"),
		);

		const startV1 = await routes.startRun(
			new Request("http://localhost/api/workflows/runs", {
				method: "POST",
				body: JSON.stringify({
					workflow: "beta-graduation",
					conversationId: "conv-1",
				}),
			}),
		);
		expect(startV1.status).toBe(201);

		// Modify workflow to trigger v2
		clock.advance(Duration.secs(30));
		await fs.write(
			"/repo/.agents/workflows/beta-graduation/WORKFLOW.md",
			[
				"---",
				"name: beta-graduation",
				"description: Graduate a beta editor",
				"group: sound2score",
				"---",
				"1. Verify journey",
				"2. Publish proof",
				"3. Human sign-off (external)",
			].join("\n"),
		);
		await routes.startRun(
			new Request("http://localhost/api/workflows/runs", {
				method: "POST",
				body: JSON.stringify({
					workflow: "beta-graduation",
					conversationId: "conv-2",
				}),
			}),
		);

		const detail = (await (
			await routes.getWorkflow(
				new Request("http://localhost/api/workflows/beta-graduation"),
			)
		).json()) as WorkflowDetail;
		expect(detail.summary.latestVersion).toBe(2);
		expect(detail.latestVersion?.steps).toHaveLength(3);

		const versionsP1 = (await (
			await routes.listWorkflowVersions(
				new Request(
					"http://localhost/api/workflows/beta-graduation/versions?limit=1",
				),
			)
		).json()) as Page<WorkflowVersion>;
		expect(versionsP1.total).toBe(2);
		expect(versionsP1.items[0]?.version).toBe(2);
		expect(versionsP1.nextCursor).not.toBeNull();

		const versionsP2 = (await (
			await routes.listWorkflowVersions(
				new Request(
					`http://localhost/api/workflows/beta-graduation/versions?limit=1&cursor=${encodeURIComponent(versionsP1.nextCursor ?? "")}`,
				),
			)
		).json()) as Page<WorkflowVersion>;
		expect(versionsP2.items[0]?.version).toBe(1);
		expect(versionsP2.nextCursor).toBeNull();

		const diff = (await (
			await routes.diffWorkflowVersions(
				new Request(
					"http://localhost/api/workflows/beta-graduation/diff?from=1&to=2",
				),
			)
		).json()) as WorkflowVersionDiff;
		expect(diff.changedCount).toBe(1);
		expect(diff.steps.find((step) => step.status === "added")?.title).toBe(
			"Human sign-off",
		);

		await routes.addWorkflowNote(
			new Request("http://localhost/api/workflows/beta-graduation/notes", {
				method: "POST",
				body: JSON.stringify({ body: "v1 note", version: 1 }),
			}),
		);
		clock.advance(Duration.secs(5));
		await routes.addWorkflowNote(
			new Request("http://localhost/api/workflows/beta-graduation/notes", {
				method: "POST",
				body: JSON.stringify({ body: "v2 note", version: 2 }),
			}),
		);
		const notesV2 = (await (
			await routes.listWorkflowNotes(
				new Request(
					"http://localhost/api/workflows/beta-graduation/notes?version=2&limit=10",
				),
			)
		).json()) as Page<WorkflowNote>;
		expect(notesV2.total).toBe(1);
		expect(notesV2.items[0]?.body).toBe("v2 note");

		const runsV1 = (await (
			await routes.listWorkflowRuns(
				new Request(
					"http://localhost/api/workflows/beta-graduation/runs?version=1",
				),
			)
		).json()) as Page<WorkflowRun>;
		expect(runsV1.total).toBe(1);
		expect(runsV1.items[0]?.attachment.conversationId).toBe("conv-1");
		expect(events.some((event) => event.kind === "run")).toBe(true);
		expect(events.some((event) => event.kind === "workflow")).toBe(true);
	});

	it("marks an external step done, wakes the paused owning conversation, and promotes one-offs", async () => {
		const { routes, store, woke, events } = await makeRoutes();
		const startedRes = await routes.startRun(
			new Request("http://localhost/api/workflows/runs", {
				method: "POST",
				body: JSON.stringify({
					title: "Release check",
					conversationId: "conv-9",
					steps: [
						{ title: "External approval", markers: ["external"] },
						{ title: "Finish merge" },
					],
				}),
			}),
		);
		const started = (await startedRes.json()) as { run: WorkflowRun };
		await store.pauseRun(started.run.id, {
			owner: "conversation:conv-9",
			reason: "Waiting on human approval",
		});

		const completedRes = await routes.completeRunStep(
			new Request(
				`http://localhost/api/workflows/runs/${started.run.id}/complete-step`,
				{
					method: "POST",
					body: JSON.stringify({ note: "Approved in dashboard" }),
				},
			),
		);
		const completed = (await completedRes.json()) as CompleteStepResponse;
		expect(completed.run.status).toBe("active");
		expect(completed.run.pauseReason).toBeNull();
		expect(completed.activeStep?.title).toBe("Finish merge");
		expect(completed.wokeConversationId).toBe("conv-9");
		expect(woke).toHaveLength(1);
		expect(woke[0]?.conversationId).toBe("conv-9");
		expect(woke[0]?.prompt).toContain("Approved in dashboard");

		expect(
			routes.completeRunStep(
				new Request(
					`http://localhost/api/workflows/runs/${started.run.id}/complete-step`,
					{
						method: "POST",
						body: JSON.stringify({}),
					},
				),
			),
		).rejects.toThrow("not marked (external) or (user)");

		const promotedRes = await routes.promoteRun(
			new Request(
				`http://localhost/api/workflows/runs/${started.run.id}/promote`,
				{
					method: "POST",
					body: JSON.stringify({
						name: "release-check",
						description: "Standard release check",
						group: "splates",
					}),
				},
			),
		);
		expect(promotedRes.status).toBe(201);
		const promoted = (await promotedRes.json()) as PromoteRunResponse;
		expect(promoted.template.name).toBe("release-check");
		expect(promoted.version.version).toBe(1);
		expect(promoted.run.promotedToWorkflow).toBe("release-check");
		expect(
			events.some(
				(event) =>
					event.kind === "workflow" && event.workflow === "release-check",
			),
		).toBe(true);
	});

	it("normalizes conversation-scoped run owners to conversation:<id> and includes task on run events", async () => {
		const { routes, store, events } = await makeRoutes();
		const implicitOwner = (await (
			await routes.startRun(
				new Request("http://localhost/api/workflows/runs", {
					method: "POST",
					body: JSON.stringify({
						title: "Implicit owner",
						conversationId: "conv-10",
						task: "fix-workflow",
						steps: [{ title: "Step 1" }, { title: "Step 2" }],
					}),
				}),
			)
		).json()) as { run: WorkflowRun };
		expect(implicitOwner.run.owner?.id).toBe("conversation:conv-10");
		const advanced = await store.nextStep(implicitOwner.run.id, {
			owner: "conversation:conv-10",
		});
		expect(advanced.activeStep?.title).toBe("Step 2");
		expect(
			events.some(
				(event) =>
					event.kind === "run" &&
					event.runId === implicitOwner.run.id &&
					"task" in event &&
					event.task === "fix-workflow",
			),
		).toBe(true);

		const bareUuidOwner = (await (
			await routes.startRun(
				new Request("http://localhost/api/workflows/runs", {
					method: "POST",
					body: JSON.stringify({
						title: "Bare UUID owner",
						conversationId: "conv-11",
						owner: "conv-11",
						steps: [{ title: "Step 1" }],
					}),
				}),
			)
		).json()) as { run: WorkflowRun };
		expect(bareUuidOwner.run.owner?.id).toBe("conversation:conv-11");

		const explicitOwner = (await (
			await routes.startRun(
				new Request("http://localhost/api/workflows/runs", {
					method: "POST",
					body: JSON.stringify({
						title: "Explicit owner",
						conversationId: "conv-12",
						owner: "cli:custom",
						steps: [{ title: "Step 1" }],
					}),
				}),
			)
		).json()) as { run: WorkflowRun };
		expect(explicitOwner.run.owner?.id).toBe("cli:custom");
	});

	it("returns active and paused template and v0 runs in Live now while excluding finished runs", async () => {
		const { fs, clock, routes, store } = await makeRoutes();
		await fs.mkdir("/repo/.agents/workflows/quiz-episode", { recursive: true });
		await fs.write(
			"/repo/.agents/workflows/quiz-episode/WORKFLOW.md",
			[
				"---",
				"name: quiz-episode",
				"description: Quiz episode",
				"group: cow",
				"---",
				"1. Hook",
				"2. Film (external)",
			].join("\n"),
		);

		const activeTpl = await store.startRun({
			workflow: "quiz-episode",
			title: "Active template run",
			owner: "conversation:conv-a",
			conversationId: "conv-a",
		});
		clock.advance(Duration.secs(5));
		const pausedTpl = await store.startRun({
			workflow: "quiz-episode",
			title: "Paused template run",
			owner: "conversation:conv-b",
			conversationId: "conv-b",
		});
		await store.pauseRun(pausedTpl.run.id, {
			owner: "conversation:conv-b",
			reason: "Waiting on clips",
		});
		clock.advance(Duration.secs(5));
		const liveOneOff = await store.startRun({
			title: "Live v0 run",
			owner: "conversation:conv-c",
			conversationId: "conv-c",
			steps: [{ title: "Experiment" }],
		});
		clock.advance(Duration.secs(5));
		const doneRun = await store.startRun({
			title: "Completed v0 run",
			owner: "conversation:conv-d",
			conversationId: "conv-d",
			steps: [{ title: "Only step" }],
		});
		await store.nextStep(doneRun.run.id, { owner: "conversation:conv-d" });

		const page1 = (await (
			await routes.listWorkflows(
				new Request("http://localhost/api/workflows?tab=live&limit=2"),
			)
		).json()) as WorkflowIndexResponse;
		expect(page1.tab).toBe("live");
		if (page1.tab !== "live") {
			throw new Error("expected live tab");
		}
		expect(page1.total).toBe(3);
		expect(page1.items.map((run) => run.id)).toEqual([
			liveOneOff.run.id,
			pausedTpl.run.id,
		]);
		expect(page1.items[1]?.pauseReason).toBe("Waiting on clips");
		expect(page1.nextCursor).not.toBeNull();

		const page2 = (await (
			await routes.listWorkflows(
				new Request(
					`http://localhost/api/workflows?tab=live&limit=2&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
				),
			)
		).json()) as WorkflowIndexResponse;
		expect(page2.tab).toBe("live");
		if (page2.tab !== "live") {
			throw new Error("expected live tab");
		}
		expect(page2.items.map((run) => run.id)).toEqual([activeTpl.run.id]);
		expect(page2.nextCursor).toBeNull();
	});
});

async function makeRoutes() {
	const fs = new FakeFs();
	const storage = new MemoryStorage();
	const clock = new FakeWallClock(Date.parse("2026-12-13T12:00:00.000Z"));
	const ids = new CounterIdProvider();
	const store = new WorkflowStore(storage, {
		fs,
		root: "/repo",
		clock,
		ids,
		headCommit: async () => "abc1234",
	});
	const woke: Array<{ conversationId: string; prompt: string }> = [];
	const events: WorkflowStreamEvent[] = [];
	const routes = new WorkflowRoutes({
		workflows: store,
		wakeConversation: async (conversationId, prompt) => {
			woke.push({ conversationId, prompt });
			return true;
		},
		announce: (event) => events.push(event),
	});
	return { fs, clock, store, routes, woke, events };
}
