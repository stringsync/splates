import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ConversationState, Message } from "@splates/server/conversations";
import {
	cleanup,
	second,
	Testing,
	tool,
	turn,
	waitFor,
	within,
} from "./testing";
import {
	workflowMilestoneOf,
	workflowMilestonesOf,
} from "./workflow-milestones";

describe("workflowMilestoneOf", () => {
	it("formats step, loop round, pause, detour, and completion transitions", () => {
		expect(
			workflowMilestoneOf(
				tool({
					id: "s1",
					command: "splates workflow start quiz-episode",
					output: step1Output(),
				}),
			),
		).toMatchObject({
			kind: "step",
			label: "Step 1/6 · Brief and hook",
		});

		expect(
			workflowMilestoneOf(
				tool({
					id: "s4r2",
					command: "splates workflow next --note 'tighten captions'",
					output: step4Round2Output(),
				}),
			),
		).toMatchObject({
			kind: "round",
			label: "Step 4/6 · Cut and review 58/42 edit · Round 2",
		});

		expect(
			workflowMilestoneOf(
				tool({
					id: "s2p",
					command: "splates workflow next --pause",
					output: step2PausedOutput(),
				}),
			),
		).toMatchObject({
			kind: "pause",
			label: "Step 2/6 · Record screen and talking head · Paused",
		});

		expect(
			workflowMilestoneOf(
				tool({
					id: "s6d",
					command: "splates workflow detour publish-post",
					output: step6DetourOutput(),
				}),
			),
		).toMatchObject({
			kind: "detour",
			label: "Step 6/6 · Detour: publish-post (1/3)",
		});

		expect(
			workflowMilestoneOf(
				tool({
					id: "done",
					command: "splates workflow next --note 'posted'",
					output: completedOutput(),
				}),
			),
		).toMatchObject({
			kind: "completed",
			label: "Workflow completed · quiz-episode",
		});
	});

	it("carries active step context into standalone splates workflow pause and deduplicates repeated current calls", () => {
		const messages: Message[] = [
			{
				role: "agent",
				at: second(1),
				until: second(20),
				plan: null,
				parts: [
					tool({
						id: "step2",
						command: `splates workflow current --run ${RUN_ID}`,
						output: step2PausedOutput().replace(
							"status=paused",
							"status=active",
						),
					}),
					tool({
						id: "step2-dup",
						command: `splates workflow current --run ${RUN_ID}`,
						output: step2PausedOutput().replace(
							"status=paused",
							"status=active",
						),
					}),
					tool({
						id: "pause2",
						command: `splates workflow pause --run ${RUN_ID} --reason "Waiting on clips"`,
						output: `\u001b[33mpaused\u001b[0m workflow run ${RUN_ID} (Waiting on clips)`,
					}),
				],
			},
		];

		const found = workflowMilestonesOf(messages);
		expect(found.get("step2")?.label).toBe(
			"Step 2/6 · Record screen and talking head",
		);
		expect(found.has("step2-dup")).toBe(false);
		expect(found.get("pause2")?.label).toBe(
			"Step 2/6 · Record screen and talking head · Paused",
		);
	});

	it("parses --json workflow outputs", () => {
		const jsonOutput = JSON.stringify({
			run: {
				id: RUN_ID,
				workflow: "quiz-episode",
				title: "quiz-episode",
				status: "active",
				currentStepIndex: 2,
				steps: [
					{ index: 1, title: "Brief and hook", round: 0 },
					{ index: 2, title: "Record", round: 0 },
					{ index: 3, title: "Inspect footage and confirm cut plan", round: 0 },
				],
			},
			activeStep: {
				index: 3,
				title: "Inspect footage and confirm cut plan",
				round: 0,
			},
			activeDetour: null,
			activeDetourStep: null,
		});

		expect(
			workflowMilestoneOf(
				tool({
					id: "j1",
					command: "splates workflow next --json",
					output: jsonOutput,
				}),
			),
		).toMatchObject({
			kind: "step",
			label: "Step 3/3 · Inspect footage and confirm cut plan",
		});
	});

	it("ignores ordinary bash commands, read-only workflow commands, failed calls, and subagent calls", () => {
		const sample = step1Output();
		expect(
			workflowMilestoneOf(
				tool({
					id: "o1",
					command: "bun test",
					output: sample,
				}),
			),
		).toBeNull();
		expect(
			workflowMilestoneOf(
				tool({
					id: "o2",
					command: 'echo "splates workflow next"',
					output: sample,
				}),
			),
		).toBeNull();
		expect(
			workflowMilestoneOf(
				tool({
					id: "o3",
					command: "splates workflow list",
					output: sample,
				}),
			),
		).toBeNull();
		expect(
			workflowMilestoneOf(
				tool({
					id: "o4",
					command: "splates workflow next",
					status: "failed",
					output: sample,
				}),
			),
		).toBeNull();
		expect(
			workflowMilestoneOf(
				tool({
					id: "o5",
					command: "splates workflow next",
					exitCode: 1,
					output: sample,
				}),
			),
		).toBeNull();
		expect(
			workflowMilestoneOf(
				tool({
					id: "o6",
					command: "splates workflow next",
					parent: "sub-1",
					output: sample,
				}),
			),
		).toBeNull();
	});
});

describe("App's workflow thread milestones", () => {
	let testing: Testing;
	let state: ConversationState;

	beforeEach(() => {
		testing = new Testing();
		state = turn([
			tool({
				id: "w1",
				command: "splates workflow start quiz-episode",
				output: step1Output(),
				at: second(1),
				until: second(2),
			}),
			tool({
				id: "bash1",
				command: "ls cow/episodes",
				output: "ep-14\n",
				at: second(3),
				until: second(10),
			}),
			tool({
				id: "w2",
				command: `splates workflow next --run ${RUN_ID} --pause`,
				output: step2PausedOutput(),
				at: second(11),
				until: second(12),
			}),
			tool({
				id: "w3",
				command: `splates workflow current --run ${RUN_ID}`,
				output: step3Output(),
				at: second(20),
				until: second(21),
			}),
			tool({
				id: "bash2",
				command: "ffprobe raw/screen.mov",
				output: "1080p\n",
				at: second(22),
				until: second(30),
			}),
			tool({
				id: "w4",
				command: `splates workflow next --run ${RUN_ID} --note "v1 done"`,
				output: step4Round2Output(),
				at: second(31),
				until: second(32),
			}),
			tool({
				id: "w5",
				command: `splates workflow detour publish-post --run ${RUN_ID}`,
				output: step6DetourOutput(),
				at: second(40),
				until: second(41),
			}),
			tool({
				id: "w6",
				command: `splates workflow next --run ${RUN_ID} --note "posted"`,
				output: completedOutput(),
				at: second(50),
				until: second(51),
			}),
			"Episode is ready and handed off.",
		]);
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	it("renders hairline milestones in order between work rows while keeping ordinary bash commands collapsed", async () => {
		const view = await testing.openConversations([state]);
		const thread = await waitFor(() =>
			view.getByRole("region", { name: state.title ?? "" }),
		);

		const notes = within(thread).getAllByRole("note", {
			name: "workflow milestone",
		});
		expect(notes.map((each) => each.textContent)).toEqual([
			"Step 1/6 · Brief and hook",
			"Step 2/6 · Record screen and talking head · Paused",
			"Step 3/6 · Inspect footage and confirm cut plan",
			"Step 4/6 · Cut and review 58/42 edit · Round 2",
			"Step 6/6 · Detour: publish-post (1/3)",
			"Workflow completed · quiz-episode",
		]);

		const slots = [
			...thread.querySelectorAll(
				'[data-slot="work"], [data-slot="workflow-milestone"]',
			),
		].map((each) => each.getAttribute("data-slot"));
		expect(slots).toEqual([
			"workflow-milestone",
			"work",
			"workflow-milestone",
			"workflow-milestone",
			"work",
			"workflow-milestone",
			"workflow-milestone",
			"workflow-milestone",
		]);
	});
});

const RUN_ID = "run_quiz_01";

function step1Output(): string {
	return [
		`Workflow run ${RUN_ID}: quiz-episode [v2] | status=active`,
		"",
		"Outline:",
		"  [>] 1. Brief and hook",
		"  [ ] 2. Record screen and talking head (external)",
		"  [ ] 3. Inspect footage and confirm cut plan",
		"  [ ] 4. Cut and review 58/42 edit (loop)",
		"  [ ] 5. Balance audio and captions",
		"  [ ] 6. Publish episode",
		"",
		"Active step 1/6: Brief and hook",
		"---",
		"Lock the opener and beat sheet.",
	].join("\n");
}

function step2PausedOutput(): string {
	return [
		`Workflow run ${RUN_ID}: quiz-episode [v2] | status=paused`,
		"Paused: Waiting on raw clips",
		"",
		"Outline:",
		"  [x] 1. Brief and hook",
		"  [>] 2. Record screen and talking head (external)",
		"  [ ] 3. Inspect footage and confirm cut plan",
		"  [ ] 4. Cut and review 58/42 edit (loop)",
		"  [ ] 5. Balance audio and captions",
		"  [ ] 6. Publish episode",
		"",
		"Active step 2/6: Record screen and talking head",
		"---",
		"Record raw clips.",
	].join("\n");
}

function step3Output(): string {
	return [
		`Workflow run ${RUN_ID}: quiz-episode [v2] | status=active`,
		"",
		"Outline:",
		"  [x] 1. Brief and hook",
		"  [x] 2. Record screen and talking head (external)",
		"  [>] 3. Inspect footage and confirm cut plan",
		"  [ ] 4. Cut and review 58/42 edit (loop)",
		"  [ ] 5. Balance audio and captions",
		"  [ ] 6. Publish episode",
		"",
		"Active step 3/6: Inspect footage and confirm cut plan",
		"---",
		"Review footage.",
	].join("\n");
}

function step4Round2Output(): string {
	return [
		`Workflow run ${RUN_ID}: quiz-episode [v2] | status=active`,
		"",
		"Outline:",
		"  [x] 1. Brief and hook",
		"  [x] 2. Record screen and talking head (external)",
		"  [x] 3. Inspect footage and confirm cut plan",
		"  [>] 4. Cut and review 58/42 edit (loop) [round 2]",
		"  [ ] 5. Balance audio and captions",
		"  [ ] 6. Publish episode",
		"",
		"Active step 4/6: Cut and review 58/42 edit (round 2)",
		"---",
		"Iterate on the cut.",
	].join("\n");
}

function step6DetourOutput(): string {
	return [
		`Workflow run ${RUN_ID}: quiz-episode [v2] | status=active`,
		"",
		"Outline:",
		"  [x] 1. Brief and hook",
		"  [x] 2. Record screen and talking head (external)",
		"  [x] 3. Inspect footage and confirm cut plan",
		"  [x] 4. Cut and review 58/42 edit (loop)",
		"  [x] 5. Balance audio and captions",
		"  [>] 6. Publish episode",
		"       detour [>] publish-post",
		"         [>] 1. Review fit",
		"         [ ] 2. Draft copy",
		"         [ ] 3. Hand off",
		"",
		"Active detour (publish-post) step 1/3: Review fit",
		"---",
		"Check sound2score fit.",
	].join("\n");
}

function completedOutput(): string {
	return [
		`Workflow run ${RUN_ID}: quiz-episode [v2] | status=completed`,
		"",
		"Outline:",
		"  [x] 1. Brief and hook",
		"  [x] 2. Record screen and talking head (external)",
		"  [x] 3. Inspect footage and confirm cut plan",
		"  [x] 4. Cut and review 58/42 edit (loop)",
		"  [x] 5. Balance audio and captions",
		"  [x] 6. Publish episode",
		"",
		`Run ${RUN_ID} is completed.`,
	].join("\n");
}
