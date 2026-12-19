import { afterEach, describe, expect, it } from "bun:test";
import type { WorkflowRun } from "@splates/server/workflows/browser";
import type { listRuns } from "./api";
import { Board, NO_BOARD } from "./board";
import { conversation, todo } from "./fixtures";
import { act, cleanup, fireEvent, render, waitFor } from "./testing-library";
import { ThreadHeader } from "./thread-header";
import { WORKFLOW_BUS } from "./workflow-bus";
import {
	type ConversationWorkflowState,
	canCompleteExternalStep,
	useConversationWorkflowRun,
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

	it("renders Cancelled instead of active progress for cancelled runs", () => {
		const cancelled = sampleRun({ status: "cancelled" });
		const { getByText, queryByText, queryByRole } = render(
			<WorkflowStepperCard state={makeState(cancelled)} />,
		);
		expect(getByText("Cancelled")).toBeTruthy();
		expect(queryByText("3 / 4")).toBeNull();
		expect(queryByText("Waiting on you")).toBeNull();
		expect(queryByRole("button", { name: "Workflow step actions" })).toBeNull();
	});

	it("links workflow header to #workflows/<name>, shows version v<N> and custom title", () => {
		const run = sampleRun({
			workflow: "quiz-episode",
			title: "Speed-ramp rhythm quiz",
			version: 2,
		});
		const { getByRole, getByText } = render(
			<WorkflowStepperCard state={makeState(run)} />,
		);

		const link = getByRole("link", { name: "quiz-episode" });
		expect(link.getAttribute("href")).toBe("#workflows/quiz-episode");
		expect(getByText("v2")).toBeTruthy();
		expect(getByText("Speed-ramp rhythm quiz")).toBeTruthy();
	});

	it("distinguishes Paused (with pauseReason banner) and Running states", () => {
		const paused = sampleRun({
			status: "paused",
			pauseReason: "User not ready to film yet; returning task to board",
			currentStepIndex: 0,
			steps: sampleRun().steps.map((step) =>
				step.index === 1
					? { ...step, status: "active", markers: [], note: null }
					: { ...step, status: "pending", note: null },
			),
		});
		const pausedView = render(
			<WorkflowStepperCard state={makeState(paused)} />,
		);
		expect(pausedView.getByText("Paused")).toBeTruthy();
		expect(
			pausedView.getByText(
				"User not ready to film yet; returning task to board",
			),
		).toBeTruthy();
		expect(pausedView.queryByText("Waiting on you")).toBeNull();
		cleanup();

		const runningRun = sampleRun({
			currentStepIndex: 0,
			steps: sampleRun().steps.map((step) =>
				step.index === 1
					? { ...step, status: "active", markers: [], note: null }
					: { ...step, status: "pending", note: null },
			),
		});
		const runningView = render(
			<WorkflowStepperCard state={makeState(runningRun)} running />,
		);
		expect(runningView.getByText("Running")).toBeTruthy();
		expect(runningView.queryByText("Waiting on you")).toBeNull();
	});

	it("shows active loop Round 1 pill and appends active round line when prior rounds exist", () => {
		const [firstStep] = sampleRun().steps;
		if (firstStep === undefined) {
			throw new Error("expected sample step");
		}
		const roundOne = sampleRun({
			currentStepIndex: 0,
			steps: [
				{
					...firstStep,
					status: "active",
					markers: ["loop"],
					round: 0,
					rounds: [],
					note: null,
				},
			],
		});
		const firstView = render(
			<WorkflowStepperCard state={makeState(roundOne)} />,
		);
		expect(firstView.getByText("Round 1")).toBeTruthy();
		cleanup();

		const roundTwo = sampleRun({
			currentStepIndex: 0,
			steps: [
				{
					...firstStep,
					status: "active",
					markers: ["loop"],
					round: 2,
					rounds: [
						{
							round: 1,
							note: "Tighten opener by 0.6s",
							recordedAt: "2026-12-13T12:05:00.000Z",
						},
					],
					note: null,
				},
			],
		});
		const secondView = render(
			<WorkflowStepperCard state={makeState(roundTwo)} running />,
		);
		expect(secondView.getByText("Round 2")).toBeTruthy();
		expect(secondView.getByText("✓ r1: Tighten opener by 0.6s")).toBeTruthy();
		const activeLine = secondView.container.querySelector(
			"[data-active-round]",
		);
		expect(activeLine?.textContent).toContain("r2:");
	});

	it("toggles inline step disclosure for unwrapped notes and step.body instructions", () => {
		const run = sampleRun();
		const { getByRole, container, queryByText } = render(
			<WorkflowStepperCard state={makeState(run)} />,
		);

		expect(container.querySelector("[data-step-instructions]")).toBeNull();
		const stepButton = getByRole("button", {
			name: /Verify journey on local rig/,
		});
		expect(stepButton.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(stepButton);
		expect(stepButton.getAttribute("aria-expanded")).toBe("true");
		const instructions = container.querySelector("[data-step-instructions]");
		expect(instructions?.textContent).toContain("Instructions:");
		expect(instructions?.textContent).toContain("Verify");

		fireEvent.click(stepButton);
		expect(queryByText("Instructions:")).toBeNull();
	});

	it("makes resolvable linkedTasks chips clickable via Board context", () => {
		const openedTasks: string[] = [];
		const openedTodos: number[] = [];
		const run = sampleRun({
			steps: sampleRun().steps.map((step) =>
				step.index === 3
					? {
							...step,
							linkedTasks: [
								{
									task: "re-validate-mv06",
									label: "#6402 Re-validate MV-06 · running",
									linkedAt: "2026-12-13T12:10:30.000Z",
								},
								{
									task: "todo-only-task",
									label: "#6418 Todo fallback",
									linkedAt: "2026-12-13T12:10:30.000Z",
								},
							],
						}
					: step,
			),
		});
		const { getByRole } = render(
			<Board
				value={{
					...NO_BOARD,
					linked: true,
					tasks: ["re-validate-mv06"],
					todos: [todo({ id: 6418, subject: "Todo fallback" })],
					openTask: (task) => openedTasks.push(task),
					open: (id) => openedTodos.push(id),
				}}
			>
				<WorkflowStepperCard state={makeState(run)} />
			</Board>,
		);

		fireEvent.click(
			getByRole("button", { name: "#6402 Re-validate MV-06 · running" }),
		);
		fireEvent.click(getByRole("button", { name: "#6418 Todo fallback" }));
		expect(openedTasks).toEqual(["re-validate-mv06"]);
		expect(openedTodos).toEqual([6418]);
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

	it("renders Cancelled in the bar and bottom sheet for cancelled runs", () => {
		const cancelled = sampleRun({ status: "cancelled" });
		const { getByRole, getByText, queryByText } = render(
			<WorkflowStepperBar state={makeState(cancelled)} />,
		);

		const trigger = getByRole("button", {
			name: "Open workflow steps for beta-graduation",
		});
		expect(trigger.textContent).toContain("beta-graduation");
		expect(trigger.textContent).toContain("Cancelled");
		expect(trigger.textContent).not.toContain("3/4");
		expect(trigger.textContent).not.toContain("Human sign-off");

		fireEvent.click(trigger);

		expect(getByText("Cancelled")).toBeTruthy();
		expect(queryByText("Step 3 of 4")).toBeNull();
	});

	it("keeps detour chips non-truncating and uses 44px touch targets in the phone bottom sheet", () => {
		const externalNoDetour = sampleRun({
			steps: sampleRun().steps.map((step) =>
				step.index === 3 ? { ...step, detours: [] } : step,
			),
		});
		const { container, getByRole } = render(
			<WorkflowStepperBar state={makeState(externalNoDetour)} mode="sheet" />,
		);
		const chip = container.querySelector("[data-workflow-chip]");
		expect(chip?.className).toContain("shrink-0");
		expect(chip?.textContent).toBe("r2");

		fireEvent.click(
			getByRole("button", { name: "Open workflow steps for beta-graduation" }),
		);
		const actionsBtn = getByRole("button", { name: "Workflow step actions" });
		const closeBtn = getByRole("button", { name: "Close workflow steps" });
		expect(actionsBtn.className).toContain("size-11");
		expect(closeBtn.className).toContain("size-11");
	});

	it("allows dismissing a completed Done bar on phone", () => {
		const doneRun = sampleRun({ status: "completed" });
		const { container, getByRole } = render(
			<WorkflowStepperBar state={makeState(doneRun)} mode="sheet" />,
		);

		const dismiss = getByRole("button", {
			name: "Dismiss completed workflow beta-graduation",
		});
		expect(dismiss.className).toContain("size-11");
		fireEvent.click(dismiss);
		expect(container.innerHTML).toBe("");
	});

	it("expands an inline tray directly inside ThreadBar in desktop inline mode", () => {
		const run = sampleRun({ version: 2 });
		const { getByRole, getByText, queryByRole } = render(
			<WorkflowStepperBar state={makeState(run)} mode="inline" />,
		);

		const toggle = getByRole("button", {
			name: "Open workflow steps for beta-graduation",
		});
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(toggle);

		expect(queryByRole("dialog")).toBeNull();
		const hideToggle = getByRole("button", {
			name: "Hide workflow steps for beta-graduation",
		});
		expect(hideToggle.getAttribute("aria-expanded")).toBe("true");
		expect(getByRole("link", { name: "beta-graduation" })).toBeTruthy();
		expect(getByText("v2")).toBeTruthy();
		expect(getByText("Verify journey on local rig")).toBeTruthy();
	});
});

describe("ThreadHeader workflow busy dot", () => {
	it("shows a busy dot on the Widgets toggle on desktop when workflowActive is true and Widgets is closed", () => {
		const conv = conversation({ title: "Speed-ramp rhythm quiz" });
		const closedView = render(
			<ThreadHeader
				conversation={conv}
				refused={() => {}}
				widgets={{ open: false, toggle: () => {} }}
				workflowActive
				onNew={() => {}}
				onBack={null}
			/>,
		);
		const closedBtn = closedView.getByRole("button", { name: /Widgets/ });
		expect(closedBtn.querySelector(".bg-success")).not.toBeNull();
		cleanup();

		const openView = render(
			<ThreadHeader
				conversation={conv}
				refused={() => {}}
				widgets={{ open: true, toggle: () => {} }}
				workflowActive
				onNew={() => {}}
				onBack={null}
			/>,
		);
		const openBtn = openView.getByRole("button", { name: /Widgets/ });
		expect(openBtn.querySelector(".bg-success")).toBeNull();
		cleanup();

		const phoneView = render(
			<ThreadHeader
				conversation={conv}
				refused={() => {}}
				widgets={{ open: false, toggle: () => {} }}
				workflowActive
				onNew={() => {}}
				onBack={() => {}}
			/>,
		);
		const phoneBtn = phoneView.getByRole("button", { name: /Widgets/ });
		expect(phoneBtn.querySelector(".bg-success")).toBeNull();
	});
});

describe("useConversationWorkflowRun", () => {
	it("falls back to task-attached runs after handoff and refreshes on matching task SSE events", async () => {
		let currentRun = sampleRun({
			id: "run-task-1",
			attachment: {
				conversationId: "conv-original",
				task: "mv06-validation",
				lane: 629,
			},
			currentStepIndex: 1,
		});
		const calls: Array<{ conversationId?: string; task?: string }> = [];
		const fetchRuns: typeof listRuns = async (opts = {}) => {
			calls.push({ conversationId: opts.conversationId, task: opts.task });
			if (opts.conversationId !== undefined) {
				return { items: [], nextCursor: null, total: 0 };
			}
			if (opts.task === "mv06-validation") {
				return { items: [currentRun], nextCursor: null, total: 1 };
			}
			return { items: [], nextCursor: null, total: 0 };
		};

		function ConversationStepper() {
			const state = useConversationWorkflowRun(
				"conv-handed-off",
				true,
				"mv06-validation",
				fetchRuns,
			);
			return <WorkflowStepperCard state={state} />;
		}

		const { getByText } = render(<ConversationStepper />);
		await waitFor(() => {
			expect(getByText("beta-graduation")).toBeTruthy();
			expect(getByText("2 / 4")).toBeTruthy();
		});
		expect(calls).toEqual([
			{ conversationId: "conv-handed-off", task: undefined },
			{ conversationId: undefined, task: "mv06-validation" },
		]);

		currentRun = sampleRun({
			...currentRun,
			currentStepIndex: 2,
		});
		act(() => {
			WORKFLOW_BUS.dispatch("changed", {
				kind: "run",
				runId: "run-other",
				conversationId: "conv-other",
				task: "mv06-validation",
				workflow: "beta-graduation",
			});
		});
		await waitFor(() => {
			expect(getByText("3 / 4")).toBeTruthy();
		});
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
