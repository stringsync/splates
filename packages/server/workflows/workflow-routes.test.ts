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
		expect(livePage.items.map((each) => each.name)).toEqual(["beta"]);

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
			owner: "conv-9",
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
