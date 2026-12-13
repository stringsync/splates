import { describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { Duration } from "core/time";
import { FakeWallClock } from "core/time/testing";
import { MemoryStorage } from "../storage/testing";
import { WorkflowStore } from "./index";

describe("WorkflowStore", () => {
	it("auto-versions on content hash change, computes step diffs, and keeps active runs pinned", async () => {
		const { fs, clock, store, setSha } = await makeStore();
		await fs.write(
			"/repo/.agents/workflows/ship/WORKFLOW.md",
			[
				"---",
				"name: ship",
				"description: Ship a release",
				"group: splates",
				"---",
				"1. [Verify](steps/verify.md)",
				"2. Tag release",
			].join("\n"),
		);
		await fs.write(
			"/repo/.agents/workflows/ship/steps/verify.md",
			"Run unit tests (v1).",
		);

		const runV1 = await store.startRun({ workflow: "ship", owner: "conv-1" });
		expect(runV1.run.version).toBe(1);
		expect(runV1.activeBody).toBe("Run unit tests (v1).");

		// Starting again without content changes reuses v1 rather than creating v2.
		const runV1Again = await store.startRun({
			workflow: "ship",
			owner: "conv-2",
		});
		expect(runV1Again.run.version).toBe(1);

		// Mutating step content creates v2 on the next sync/start while runV1 stays pinned to v1.
		clock.advance(Duration.secs(60));
		setSha("2222222");
		await fs.write(
			"/repo/.agents/workflows/ship/steps/verify.md",
			"Run unit tests and check changelog (v2).",
		);
		await fs.write(
			"/repo/.agents/workflows/ship/WORKFLOW.md",
			[
				"---",
				"name: ship",
				"description: Ship a release",
				"group: splates",
				"---",
				"1. [Verify](steps/verify.md)",
				"2. Tag release",
				"3. Announce release (external)",
			].join("\n"),
		);

		const runV2 = await store.startRun({
			workflow: "ship",
			owner: "conv-3",
			versionSummary: "Added announcement step",
		});
		expect(runV2.run.version).toBe(2);
		expect(runV2.activeBody).toBe("Run unit tests and check changelog (v2).");

		const pinnedView = await store.currentRun(runV1.run.id);
		expect(pinnedView.run.version).toBe(1);
		expect(pinnedView.run.steps).toHaveLength(2);
		expect(pinnedView.activeBody).toBe("Run unit tests (v1).");

		const versions = await store.listVersions("ship", { limit: 1 });
		expect(versions.total).toBe(2);
		expect(versions.items[0]?.version).toBe(2);
		expect(versions.items[0]?.commit).toBe("2222222");
		expect(versions.items[0]?.summary).toBe("Added announcement step");
		expect(versions.nextCursor).not.toBeNull();

		const diff = await store.diffVersions("ship", 1, 2);
		expect(diff.changedCount).toBe(2);
		expect(diff.steps.find((step) => step.id === "verify")?.status).toBe(
			"changed",
		);
		expect(
			diff.steps.find((step) => step.id === "announce-release")?.status,
		).toBe("added");
	});

	it("enforces single-owner leases with clean pause/resume handoff and non-mutating linkTask", async () => {
		const { fs, store } = await makeStore();
		await fs.write(
			"/repo/.agents/workflows/audit/WORKFLOW.md",
			[
				"---",
				"description: Audit flow",
				"---",
				"1. Gather findings",
				"2. Human sign-off (external)",
				"3. Close out",
			].join("\n"),
		);

		const started = await store.startRun({
			workflow: "audit",
			owner: "conv-a",
			conversationId: "conv-a",
		});

		let conflictError: unknown;
		try {
			await store.nextStep(started.run.id, { owner: "conv-b", note: "hijack" });
		} catch (caught) {
			conflictError = caught;
		}
		expect(String(conflictError)).toContain("is owned by 'conv-a'");

		// Child tasks can link to a step without acquiring the lease or mutating progress.
		const linked = await store.linkTask(started.run.id, {
			task: "fix-header",
			label: "header cleanup",
		});
		expect(linked.owner?.id).toBe("conv-a");
		expect(linked.currentStepIndex).toBe(0);
		expect(linked.steps[0]?.linkedTasks[0]?.task).toBe("fix-header");

		// Pause releases the lease so conv-b can cleanly resume.
		const paused = await store.pauseRun(started.run.id, {
			owner: "conv-a",
			reason: "waiting on review",
		});
		expect(paused.status).toBe("paused");
		expect(paused.owner).toBeNull();

		const resumed = await store.nextStep(started.run.id, {
			owner: "conv-b",
			conversationId: "conv-b",
			note: "Findings gathered",
		});
		expect(resumed.run.owner?.id).toBe("conv-b");
		expect(resumed.run.linkedConversations).toEqual(["conv-a", "conv-b"]);
		expect(resumed.activeStep?.id).toBe("human-sign-off");

		// Quiet escape hatch completes an (external) step without needing the lease.
		const afterExternal = await store.completeExternalStep(started.run.id, {
			note: "Approved in person",
		});
		expect(afterExternal.activeStep?.id).toBe("close-out");
		expect(afterExternal.run.steps[1]?.note).toBe("Approved in person");
	});

	it("tracks loop rounds until explicitly advanced and snapshots copy-by-value detours", async () => {
		const { fs, store } = await makeStore();
		await fs.write(
			"/repo/.agents/workflows/edit/WORKFLOW.md",
			[
				"---",
				"description: Edit loop",
				"---",
				"1. Polish draft (loop)",
				"2. Publish",
			].join("\n"),
		);
		await fs.write(
			"/repo/.agents/workflows/critique/WORKFLOW.md",
			[
				"---",
				"description: Critique subflow",
				"---",
				"1. Check hook",
				"2. Check pacing",
			].join("\n"),
		);

		const started = await store.startRun({ workflow: "edit", owner: "conv-1" });
		expect(started.activeStep?.round).toBe(1);

		// Advancing a loop step without `done: true` records a round and stays on step 1.
		const r2 = await store.nextStep(started.run.id, {
			owner: "conv-1",
			note: "Tightened intro",
		});
		expect(r2.activeStep?.index).toBe(1);
		expect(r2.activeStep?.round).toBe(2);
		expect(r2.activeStep?.rounds).toHaveLength(1);
		expect(r2.activeStep?.rounds[0]?.note).toBe("Tightened intro");

		// Start a template detour by value, then delete the template on disk to prove zero FK coupling.
		const detourView = await store.startDetour(started.run.id, {
			owner: "conv-1",
			template: "critique",
		});
		expect(detourView.activeDetour?.name).toBe("critique");
		expect(detourView.activeDetourStep?.title).toBe("Check hook");

		await fs.rm("/repo/.agents/workflows/critique", {
			recursive: true,
			force: true,
		});

		const detourStep2 = await store.nextStep(started.run.id, {
			owner: "conv-1",
			note: "Hook works",
		});
		expect(detourStep2.activeDetourStep?.title).toBe("Check pacing");

		// Finishing the last detour step returns its settled outcome to the parent step.
		const returned = await store.nextStep(started.run.id, {
			owner: "conv-1",
			note: "Pacing approved after 2 cuts",
		});
		expect(returned.activeDetour).toBeNull();
		expect(returned.activeStep?.index).toBe(1);
		expect(returned.activeStep?.detours[0]?.status).toBe("done");
		expect(returned.activeStep?.detours[0]?.outcome).toBe(
			"Pacing approved after 2 cuts",
		);

		// Explicitly advancing out of the loop step enters step 2.
		const step2 = await store.nextStep(started.run.id, {
			owner: "conv-1",
			done: true,
			note: "Draft finalized",
		});
		expect(step2.activeStep?.title).toBe("Publish");
	});

	it("supports v0 one-offs, search, cloning, promotion, workflow/version notes, and pagination", async () => {
		const { fs, clock, store } = await makeStore();
		const oneOff = await store.startRun({
			title: "Migrate legacy webhooks",
			description: "Move webhook secrets off env vars",
			group: "billing",
			steps: [
				{
					title: "Audit endpoints",
					body: "List all webhook handlers\nCheck secrets",
				},
				{ title: "Cut over", markers: ["external"] },
			],
			owner: "conv-1",
			conversationId: "conv-1",
		});
		expect(oneOff.run.workflow).toBeNull();
		expect(oneOff.run.version).toBe(0);

		clock.advance(Duration.secs(1));
		const cloned = await store.startRun({
			fromRunId: oneOff.run.id,
			title: "Migrate legacy webhooks (retry)",
			owner: "conv-2",
		});
		expect(cloned.run.clonedFromRunId).toBe(oneOff.run.id);
		expect(cloned.run.version).toBe(0);
		expect(cloned.run.steps.map((step) => step.title)).toEqual([
			"Audit endpoints",
			"Cut over",
		]);

		const searched = await store.searchRuns("webhooks", {
			oneOffsOnly: true,
			limit: 1,
		});
		expect(searched.total).toBe(2);
		expect(searched.items).toHaveLength(1);
		expect(searched.nextCursor).not.toBeNull();

		const promoted = await store.promoteRun(oneOff.run.id, "migrate-webhooks", {
			paths: ["billing/**"],
		});
		expect(promoted.version.version).toBe(1);
		expect(promoted.run.promotedToWorkflow).toBe("migrate-webhooks");
		expect(
			await fs.exists("/repo/.agents/workflows/migrate-webhooks/WORKFLOW.md"),
		).toBe(true);
		expect(
			await fs.exists(
				"/repo/.agents/workflows/migrate-webhooks/steps/audit-endpoints.md",
			),
		).toBe(true);

		await store.addNote({
			workflow: "migrate-webhooks",
			version: null,
			body: "Always verify replay protection.",
		});
		clock.advance(Duration.secs(1));
		await store.addNote({
			workflow: "migrate-webhooks",
			version: 1,
			body: "v1 worked cleanly on staging.",
			runId: oneOff.run.id,
		});

		const allNotes = await store.listNotes("migrate-webhooks", { limit: 1 });
		expect(allNotes.total).toBe(2);
		expect(allNotes.items[0]?.version).toBe(1);
		const versionNotes = await store.listNotes("migrate-webhooks", {
			version: 1,
		});
		expect(versionNotes.total).toBe(1);
	});
});

async function makeStore() {
	const fs = new FakeFs();
	const storage = new MemoryStorage();
	const clock = new FakeWallClock(Date.parse("2026-12-13T12:00:00.000Z"));
	const ids = new CounterIdProvider();
	let sha = "1111111";
	const store = new WorkflowStore(storage, {
		fs,
		root: "/repo",
		clock,
		ids,
		headCommit: async () => sha,
	});
	return {
		fs,
		storage,
		clock,
		store,
		setSha: (next: string) => {
			sha = next;
		},
	};
}
