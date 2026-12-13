import { afterEach, describe, expect, it } from "bun:test";
import type { WorkflowRun } from "@splates/server/workflows/browser";
import { cleanup, fireEvent, render } from "./testing-library";
import {
	type ConversationWorkflowState,
	canCompleteExternalStep,
	WorkflowStepperBar,
	WorkflowStepperCard,
} from "./workflow-stepper";

afterEach(cleanup);

describe("WorkflowStepperCard", () => {
	it("renders nothing when the conversation has no workflow run", () => {
		const { container } = render(
			<WorkflowStepperCard state={makeState(null)} />,
		);
		expect(container.innerHTML).toBe("");
	});

	it("renders desktop WidgetCard with uniform detour border (no side stripe) and no primary footer CTA", () => {
		const run = sampleRun();
		const { container, getByRole, getByText, queryByText } = render(
			<WorkflowStepperCard state={makeState(run)} />,
		);

		const section = getByRole("region", { name: "workflow" });
		expect(section.hasAttribute("data-widget")).toBe(true);
		expect(getByText("beta-graduation")).toBeTruthy();
		expect(getByText("3 / 4")).toBeTruthy();
		expect(getByText("MP4 transitions match; 0 console errors.")).toBeTruthy();
		expect(getByText("Waiting on you")).toBeTruthy();
		expect(getByText("#6402 Re-validate MV-06 · running")).toBeTruthy();
		expect(getByText("↳ creative-review")).toBeTruthy();
		expect(getByText("round 2")).toBeTruthy();
		expect(getByText("Record verification & merge")).toBeTruthy();

		// User refinement: detour containers keep a uniform border rather than a colored side stripe.
		const detourBox = container.querySelector("[data-detour-box]");
		expect(detourBox).not.toBeNull();
		expect(detourBox?.className).toContain("border-border");
		expect(detourBox?.className).not.toContain("border-l-2");
		expect(detourBox?.className).not.toContain("border-l-4");
		expect(detourBox?.className).not.toContain("border-l-amber");

		// User refinement: manual completion stays tucked away instead of a prominent footer CTA.
		expect(queryByText("Mark step done")).toBeNull();
	});

	it("shows quiet overflow escape hatch only on external/user steps with no active detour", () => {
		const withDetour = sampleRun();
		expect(canCompleteExternalStep(withDetour)).toBe(false);

		const externalNoDetour = sampleRun({
			steps: sampleRun().steps.map((step) =>
				step.index === 3 ? { ...step, detours: [] } : step,
			),
		});
		expect(canCompleteExternalStep(externalNoDetour)).toBe(true);

		const { getByRole } = render(
			<WorkflowStepperCard state={makeState(externalNoDetour)} />,
		);
		expect(getByRole("button", { name: "Workflow step actions" })).toBeTruthy();
	});
});

describe("WorkflowStepperBar", () => {
	it("renders a single-line phone ThreadBar that opens the vertical timeline bottom sheet", () => {
		const run = sampleRun();
		const { getByRole, getByText } = render(
			<WorkflowStepperBar state={makeState(run)} />,
		);

		const trigger = getByRole("button", {
			name: "Open workflow steps for beta-graduation",
		});
		expect(trigger.textContent).toContain("3/4");
		expect(trigger.textContent).toContain("Human sign-off");
		expect(trigger.textContent).toContain("creative-review r2");
		expect(trigger.textContent).toContain("Steps");

		fireEvent.click(trigger);

		const dialog = getByRole("dialog", {
			name: "beta-graduation",
		});
		expect(dialog).toBeTruthy();
		expect(getByText("Step 3 of 4")).toBeTruthy();
		expect(getByText("Verify journey on local rig")).toBeTruthy();
		expect(getByText("↳ creative-review")).toBeTruthy();
	});
});

function sampleRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
	return {
		id: "run-1",
		workflow: "beta-graduation",
		title: "beta-graduation",
		description: "Graduate a beta editor",
		version: 1,
		versionHash: "hash-1",
		group: "sound2score",
		status: "active",
		pauseReason: null,
		owner: {
			id: "conv-1",
			conversationId: "conv-1",
			acquiredAt: "2026-12-13T12:00:00.000Z",
		},
		attachment: {
			conversationId: "conv-1",
			task: "mv06-validation",
			lane: 629,
		},
		currentStepIndex: 2,
		steps: [
			{
				index: 1,
				id: "verify-journey",
				title: "Verify journey on local rig",
				markers: [],
				file: null,
				body: "Verify",
				status: "done",
				note: "MP4 transitions match; 0 console errors.",
				round: 0,
				rounds: [],
				detours: [],
				linkedTasks: [],
				startedAt: "2026-12-13T12:00:00.000Z",
				completedAt: "2026-12-13T12:05:00.000Z",
			},
			{
				index: 2,
				id: "publish-proof",
				title: "Publish calm HTML proof",
				markers: [],
				file: null,
				body: "Publish",
				status: "done",
				note: "Attached mv06-proof.html (390 & 1280px).",
				round: 0,
				rounds: [],
				detours: [],
				linkedTasks: [],
				startedAt: "2026-12-13T12:05:00.000Z",
				completedAt: "2026-12-13T12:10:00.000Z",
			},
			{
				index: 3,
				id: "human-sign-off",
				title: "Human sign-off",
				markers: ["external"],
				file: null,
				body: "Sign off",
				status: "active",
				note: null,
				round: 2,
				rounds: [],
				detours: [
					{
						id: "detour-1",
						name: "creative-review",
						source: "template",
						status: "active",
						currentStepIndex: 1,
						steps: [
							{
								index: 1,
								id: "v1",
								title: "v1",
								markers: [],
								body: "v1",
								status: "done",
								note: "intro felt slow, track quiet",
								completedAt: "2026-12-13T12:12:00.000Z",
							},
							{
								index: 2,
								id: "v2",
								title: "v2: pick version or steer",
								markers: [],
								body: "v2",
								status: "active",
								note: null,
								completedAt: null,
							},
						],
						outcome: null,
						startedAt: "2026-12-13T12:11:00.000Z",
						completedAt: null,
					},
				],
				linkedTasks: [
					{
						task: "re-validate-mv06",
						label: "#6402 Re-validate MV-06 · running",
						linkedAt: "2026-12-13T12:10:30.000Z",
					},
				],
				startedAt: "2026-12-13T12:10:00.000Z",
				completedAt: null,
			},
			{
				index: 4,
				id: "record-merge",
				title: "Record verification & merge",
				markers: [],
				file: null,
				body: "Merge",
				status: "pending",
				note: null,
				round: 0,
				rounds: [],
				detours: [],
				linkedTasks: [],
				startedAt: null,
				completedAt: null,
			},
		],
		linkedConversations: ["conv-1"],
		clonedFromRunId: null,
		promotedToWorkflow: null,
		createdAt: "2026-12-13T12:00:00.000Z",
		updatedAt: "2026-12-13T12:12:00.000Z",
		completedAt: null,
		...overrides,
	};
}

function makeState(
	run: WorkflowRun | null,
	overrides: Partial<ConversationWorkflowState> = {},
): ConversationWorkflowState {
	return {
		run,
		completing: false,
		error: null,
		completeExternal: async () => {},
		...overrides,
	};
}
