import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import type {
	WorkflowDetail,
	WorkflowNote,
	WorkflowRun,
	WorkflowSummary,
	WorkflowVersion,
	WorkflowVersionDiff,
} from "@splates/server/workflows/browser";
import { cleanup, fireEvent, render, waitFor } from "./testing-library";
import { TopBarFrame } from "./top-bar";
import {
	parseInlineSteps,
	slugifyWorkflowName,
	type WorkflowsApi,
} from "./workflows-format";
import { WorkflowsPage } from "./workflows-page";

afterEach(() => {
	cleanup();
	document.body.replaceChildren();
	location.hash = "";
});

describe("workflows helpers", () => {
	it("parses inline steps with markers and builds workflow slugs", () => {
		expect(
			parseInlineSteps(
				"1. Draft angle\n2. Film clips (external) (user)\n\n3. Polish (loop)",
			),
		).toEqual([
			{ title: "Draft angle" },
			{ title: "Film clips", markers: ["external", "user"] },
			{ title: "Polish", markers: ["loop"] },
		]);
		expect(slugifyWorkflowName("Morphing transitions exploration!")).toBe(
			"morphing-transitions-exploration",
		);
	});
});

describe("WorkflowsPage index", () => {
	it("renders grouped standalone workflow cards, paginated templates and one-offs, and filter pills", async () => {
		const opened: string[] = [];
		const api = makeFakeApi();
		const view = renderWorkflows(api, (id) => opened.push(id));

		await waitFor(() => view.getByText("research-to-episode"));
		expect(view.getByText("creator-pipeline")).toBeTruthy();
		expect(view.getByText("1 live")).toBeTruthy();
		expect(view.getByText("Morphing transitions exploration")).toBeTruthy();
		expect(view.container.querySelectorAll("[data-workflow-card]").length).toBe(
			2,
		);

		fireEvent.click(view.getByRole("button", { name: "Load more workflows" }));
		await waitFor(() => view.getByText("beta-graduation"));
		expect(view.getByText("sound2score")).toBeTruthy();

		fireEvent.click(view.getByRole("button", { name: "Load more one-offs" }));
		await waitFor(() => view.getByText("Subtitle timing experiment"));

		fireEvent.click(view.getByRole("tab", { name: /Live now/ }));
		await waitFor(() =>
			expect(view.queryByText("creator-pipeline")).toBeNull(),
		);
		expect(view.getByText("Ep 14 · 4-note pitch contours")).toBeTruthy();
		expect(view.getByText("Paused")).toBeTruthy();
		expect(view.getByText("Waiting on filmed takes")).toBeTruthy();
		expect(view.getByText("Morphing transitions exploration")).toBeTruthy();
		expect(view.getByText("Waiting on you")).toBeTruthy();

		fireEvent.click(view.getByRole("button", { name: "Load more live runs" }));
		await waitFor(() => view.getByText("Beta sign-off run"));
		expect(view.getByText("Running")).toBeTruthy();

		fireEvent.click(
			view.getByRole("button", { name: "Ep 14 · 4-note pitch contours" }),
		);
		expect(opened).toEqual(["conv-ep14"]);

		fireEvent.click(view.getByRole("button", { name: /research-to-episode/ }));
		expect(location.hash).toBe("#workflows/research-to-episode");

		location.hash = "";
		fireEvent.click(view.getByRole("tab", { name: /One-offs/ }));
		await waitFor(() =>
			expect(view.queryByText("Ep 14 · 4-note pitch contours")).toBeNull(),
		);
		expect(view.getByText("Morphing transitions exploration")).toBeTruthy();
	});

	it("renders calm empty states when no workflows or one-offs exist", async () => {
		const api = makeFakeApi({
			listWorkflows: async (query = {}) =>
				query.tab === "one-offs"
					? { tab: "one-offs", items: [], nextCursor: null, total: 0 }
					: query.tab === "live"
						? { tab: "live", items: [], nextCursor: null, total: 0 }
						: { tab: "all", items: [], nextCursor: null, total: 0 },
		});
		const view = renderWorkflows(api);

		await waitFor(() => view.getByText(/No saved workflows yet/));

		fireEvent.click(view.getByRole("tab", { name: "Live now" }));
		await waitFor(() => view.getByText("No live workflow runs right now."));

		fireEvent.click(view.getByRole("tab", { name: "One-offs" }));
		await waitFor(() => view.getByText(/No one-off experiments yet/));
	});

	it("promotes a one-off run and opens the promoted workflow detail", async () => {
		let promotedName: string | null = null;
		const api = makeFakeApi({
			promoteWorkflowRun: async (_runId, input) => {
				promotedName = input.name;
				return {
					template: {
						name: input.name,
						description: input.description ?? "",
						paths: [],
						group: input.group ?? null,
						dir: `.agents/workflows/${input.name}`,
						workflowFile: `.agents/workflows/${input.name}/WORKFLOW.md`,
						steps: [],
						scripts: [],
						assets: [],
						hash: "hash-promoted",
					},
					version: { ...VERSION_1, workflow: input.name },
					run: { ...ONE_OFF_1, promotedToWorkflow: input.name },
				};
			},
		});
		const view = renderWorkflows(api);

		await waitFor(() => view.getByText("Morphing transitions exploration"));
		fireEvent.click(view.getByRole("button", { name: "Promote" }));

		const nameInput = await waitFor(
			() => view.getByLabelText("Workflow name") as HTMLInputElement,
		);
		expect(nameInput.value).toBe("morphing-transitions-exploration");
		const submitPromote = view
			.getAllByRole("button", { name: "Promote" })
			.at(-1);
		if (submitPromote === undefined) {
			throw new Error("Promote submit button not found");
		}
		fireEvent.click(submitPromote);

		await waitFor(() =>
			expect(promotedName).toBe("morphing-transitions-exploration"),
		);
		expect(location.hash).toBe("#workflows/morphing-transitions-exploration");
	});
});

describe("WorkflowsPage detail", () => {
	it("shows focused version switcher, step diff markers, inline notes, and paginated standalone run cards", async () => {
		location.hash = "#workflows/research-to-episode";
		const opened: string[] = [];
		const addedNotes: { body: string; version?: number | null }[] = [];
		const api = makeFakeApi({
			addWorkflowNote: async (workflow, input) => {
				addedNotes.push({ body: input.body, version: input.version });
				return {
					id: "note-added",
					workflow,
					version: input.version ?? null,
					body: input.body,
					author: null,
					runId: null,
					createdAt: NOW,
				};
			},
		});
		const view = renderWorkflows(api, (id) => opened.push(id));

		await waitFor(() => view.getByText("updated"));
		expect(view.getByText("Develop angle from research")).toBeTruthy();
		expect(view.getByText("2 changed from v2")).toBeTruthy();
		expect(
			view.getByText("Asking for 2 cut options up front halved review rounds."),
		).toBeTruthy();
		expect(view.getByText("Ep 14 · 4-note pitch contours")).toBeTruthy();

		expect(view.queryByText("steps/film.md")).toBeNull();
		expect(view.queryByText(/Drop raw takes into/)).toBeNull();
		const filmStepButton = view.getByRole("button", {
			name: /^2\s*Film raw clips/,
		});
		expect(filmStepButton.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(filmStepButton);
		expect(filmStepButton.getAttribute("aria-expanded")).toBe("true");
		expect(view.getByText("steps/film.md")).toBeTruthy();
		expect(view.getByText(/Drop raw takes into/)).toBeTruthy();
		fireEvent.click(filmStepButton);
		expect(filmStepButton.getAttribute("aria-expanded")).toBe("false");
		expect(view.queryByText("steps/film.md")).toBeNull();

		expect(view.queryByText("Export legacy draft")).toBeNull();
		fireEvent.click(view.getByRole("button", { name: "Diff v2 → v3" }));
		expect(view.getByText("Export legacy draft")).toBeTruthy();
		expect(view.getByText("removed")).toBeTruthy();

		fireEvent.click(view.getByRole("button", { name: "Older versions" }));
		await waitFor(() => view.getByRole("tab", { name: "v1" }));

		fireEvent.click(view.getByRole("button", { name: "Load older notes" }));
		await waitFor(() =>
			view.getByText("Keep raw clip takes under 45 seconds."),
		);

		fireEvent.click(view.getByRole("button", { name: "Load more runs" }));
		await waitFor(() => view.getByText("Ep 13 · Sight-reading cold open"));
		expect(view.container.querySelectorAll("[data-run-card]").length).toBe(2);

		fireEvent.click(view.getByText("Ep 14 · 4-note pitch contours"));
		expect(opened).toEqual(["conv-ep14"]);

		fireEvent.click(view.getByRole("button", { name: "Add note" }));
		const noteInput = view.getByLabelText("Note for v3");
		fireEvent.change(noteInput, {
			target: { value: "Film B-roll before voiceover." },
		});
		fireEvent.click(view.getByRole("button", { name: "Save note" }));
		await waitFor(() => view.getByText("Film B-roll before voiceover."));
		expect(addedNotes).toEqual([
			{ body: "Film B-roll before voiceover.", version: 3 },
		]);

		fireEvent.click(view.getByRole("tab", { name: "v2" }));
		await waitFor(() => view.getByText("Render single cut"));
		expect(view.getByText("No notes on v2 yet.")).toBeTruthy();
		expect(view.getByText("No runs on v2 yet.")).toBeTruthy();
	});
});

function renderWorkflows(
	api: WorkflowsApi,
	onOpen: (id: string) => void = () => {},
) {
	const slot = document.createElement("header");
	document.body.appendChild(slot);
	return render(
		<TopBarFrame value={{ slot, area: { page: "workflows" } }}>
			<WorkflowsPage feed={null} onOpen={onOpen} api={api} />
		</TopBarFrame>,
	);
}

const NOW = new Date().toISOString();

const SUMMARY_RESEARCH: WorkflowSummary = {
	name: "research-to-episode",
	description: "Turn research into a filmed, reviewed short-form episode.",
	paths: ["encore/**"],
	group: "encore",
	latestVersion: 3,
	stepCount: 5,
	noteCount: 2,
	runCount: 5,
	liveRunCount: 1,
	updatedAt: NOW,
	onDisk: true,
};

const SUMMARY_CREATOR: WorkflowSummary = {
	name: "creator-pipeline",
	description: "Find candidates, confirm permission, transcribe, render.",
	paths: [],
	group: "encore",
	latestVersion: 2,
	stepCount: 6,
	noteCount: 1,
	runCount: 2,
	liveRunCount: 0,
	updatedAt: NOW,
	onDisk: true,
};

const SUMMARY_BETA: WorkflowSummary = {
	name: "beta-graduation",
	description: "Verify CUJ, publish calm proof, get human sign-off.",
	paths: [],
	group: "sound2score",
	latestVersion: 4,
	stepCount: 4,
	noteCount: 3,
	runCount: 3,
	liveRunCount: 1,
	updatedAt: NOW,
	onDisk: true,
};

const ONE_OFF_1: WorkflowRun = {
	id: "run-oneoff-1",
	workflow: null,
	title: "Morphing transitions exploration",
	description: "Test morphing transitions across clips.",
	version: 0,
	versionHash: null,
	group: null,
	status: "active",
	pauseReason: null,
	owner: {
		id: "conv-oneoff-1",
		conversationId: "conv-oneoff-1",
		acquiredAt: NOW,
	},
	attachment: { conversationId: "conv-oneoff-1", task: null, lane: null },
	currentStepIndex: 1,
	steps: [
		{
			index: 1,
			id: "draft",
			title: "Draft morphs",
			markers: [],
			file: null,
			body: "",
			status: "done",
			note: null,
			round: 0,
			rounds: [],
			detours: [],
			linkedTasks: [],
			startedAt: NOW,
			completedAt: NOW,
		},
		{
			index: 2,
			id: "review",
			title: "Review morphs",
			markers: ["user"],
			file: null,
			body: "",
			status: "active",
			note: null,
			round: 0,
			rounds: [],
			detours: [],
			linkedTasks: [],
			startedAt: NOW,
			completedAt: null,
		},
	],
	linkedConversations: ["conv-oneoff-2"],
	clonedFromRunId: null,
	promotedToWorkflow: null,
	createdAt: NOW,
	updatedAt: NOW,
	completedAt: null,
};

const ONE_OFF_2: WorkflowRun = {
	...ONE_OFF_1,
	id: "run-oneoff-2",
	title: "Subtitle timing experiment",
	owner: null,
	attachment: { conversationId: null, task: null, lane: null },
	linkedConversations: [],
};

const VERSION_3: WorkflowVersion = {
	workflow: "research-to-episode",
	version: 3,
	hash: "hash-v3",
	description: SUMMARY_RESEARCH.description,
	paths: ["encore/**"],
	group: "encore",
	steps: [
		{
			index: 1,
			id: "angle",
			title: "Develop angle from research",
			markers: [],
			file: null,
			inline: "",
			body: "",
		},
		{
			index: 2,
			id: "film",
			title: "Film raw clips",
			markers: ["external"],
			file: "steps/film.md",
			inline: "",
			body: "Drop raw takes into `cow/inbox/` under 45 seconds.",
		},
		{
			index: 3,
			id: "render",
			title: "Render cut & creative review",
			markers: [],
			file: null,
			inline: "",
			body: "",
		},
	],
	scripts: [],
	assets: [],
	commit: null,
	summary: "Ask for 2 cut options up front",
	createdAt: NOW,
};

const VERSION_2: WorkflowVersion = {
	...VERSION_3,
	version: 2,
	hash: "hash-v2",
	steps: [
		...VERSION_3.steps.slice(0, 2),
		{
			index: 3,
			id: "render",
			title: "Render single cut",
			markers: [],
			file: null,
			inline: "",
			body: "",
		},
	],
};

const VERSION_1: WorkflowVersion = {
	...VERSION_2,
	version: 1,
	hash: "hash-v1",
};

const DIFF_2_TO_3: WorkflowVersionDiff = {
	workflow: "research-to-episode",
	fromVersion: 2,
	toVersion: 3,
	changedCount: 2,
	steps: [
		{
			id: "angle",
			title: "Develop angle from research",
			status: "unchanged",
			fromIndex: 1,
			toIndex: 1,
			markersChanged: false,
			bodyChanged: false,
		},
		{
			id: "film",
			title: "Film raw clips",
			status: "unchanged",
			fromIndex: 2,
			toIndex: 2,
			markersChanged: false,
			bodyChanged: false,
		},
		{
			id: "render",
			title: "Render cut & creative review",
			status: "changed",
			fromIndex: 3,
			toIndex: 3,
			markersChanged: false,
			bodyChanged: true,
		},
		{
			id: "legacy-export",
			title: "Export legacy draft",
			status: "removed",
			fromIndex: 4,
			toIndex: null,
			markersChanged: false,
			bodyChanged: false,
		},
	],
};

const NOTE_V3_1: WorkflowNote = {
	id: "note-1",
	workflow: "research-to-episode",
	version: 3,
	body: "Asking for 2 cut options up front halved review rounds.",
	author: "alex",
	runId: "Ep 12",
	createdAt: NOW,
};

const NOTE_V3_2: WorkflowNote = {
	id: "note-2",
	workflow: "research-to-episode",
	version: 3,
	body: "Keep raw clip takes under 45 seconds.",
	author: null,
	runId: null,
	createdAt: NOW,
};

const RUN_EP14: WorkflowRun = {
	...ONE_OFF_1,
	id: "run-ep14",
	workflow: "research-to-episode",
	title: "Ep 14 · 4-note pitch contours",
	version: 3,
	status: "paused",
	pauseReason: "Waiting on filmed takes",
	currentStepIndex: 1,
	steps: ONE_OFF_1.steps.map((step, index) =>
		index === 0
			? {
					...step,
					index: 1,
					title: "Develop angle from research",
					status: "done" as const,
				}
			: {
					...step,
					index: 2,
					title: "Film raw clips",
					markers: ["external"],
					status: "active" as const,
				},
	),
	owner: { id: "conv-ep14", conversationId: "conv-ep14", acquiredAt: NOW },
	attachment: { conversationId: "conv-ep14", task: null, lane: null },
	linkedConversations: ["conv-ep14-b"],
};

const RUN_EP13: WorkflowRun = {
	...RUN_EP14,
	id: "run-ep13",
	title: "Ep 13 · Sight-reading cold open",
	status: "completed",
	pauseReason: null,
	completedAt: NOW,
	owner: { id: "conv-ep13", conversationId: "conv-ep13", acquiredAt: NOW },
	attachment: { conversationId: "conv-ep13", task: null, lane: null },
	linkedConversations: [],
};

const RUN_BETA_LIVE: WorkflowRun = {
	...ONE_OFF_1,
	id: "run-beta-1",
	workflow: "beta-graduation",
	title: "Beta sign-off run",
	version: 4,
	status: "active",
	pauseReason: null,
	currentStepIndex: 0,
	steps: ONE_OFF_1.steps.map((step, index) =>
		index === 0
			? {
					...step,
					index: 1,
					title: "Verify journey",
					markers: [],
					status: "active" as const,
				}
			: {
					...step,
					index: 2,
					title: "Publish proof",
					markers: [],
					status: "pending" as const,
				},
	),
	owner: { id: "conv-beta", conversationId: "conv-beta", acquiredAt: NOW },
	attachment: { conversationId: "conv-beta", task: null, lane: null },
	linkedConversations: [],
};

function makeFakeApi(overrides: Partial<WorkflowsApi> = {}): WorkflowsApi {
	const detail: WorkflowDetail = {
		summary: SUMMARY_RESEARCH,
		latestVersion: VERSION_3,
	};
	return {
		listWorkflows: async (query = {}) => {
			if (query.tab === "one-offs") {
				if (query.cursor === "oneoff-p2") {
					return {
						tab: "one-offs",
						items: [ONE_OFF_2],
						nextCursor: null,
						total: 2,
					};
				}
				return {
					tab: "one-offs",
					items: [ONE_OFF_1],
					nextCursor: "oneoff-p2",
					total: 2,
				};
			}
			if (query.tab === "live") {
				if (query.cursor === "live-p2") {
					return {
						tab: "live",
						items: [RUN_BETA_LIVE],
						nextCursor: null,
						total: 3,
					};
				}
				return {
					tab: "live",
					items: [RUN_EP14, ONE_OFF_1],
					nextCursor: "live-p2",
					total: 3,
				};
			}
			if (query.cursor === "tpl-p2") {
				return {
					tab: "all",
					items: [SUMMARY_BETA],
					nextCursor: null,
					total: 3,
				};
			}
			return {
				tab: "all",
				items: [SUMMARY_RESEARCH, SUMMARY_CREATOR],
				nextCursor: "tpl-p2",
				total: 3,
			};
		},
		getWorkflow: async () => detail,
		listWorkflowVersions: async (_name, opts = {}) => {
			if (opts.cursor === "ver-p2") {
				return { items: [VERSION_1], nextCursor: null, total: 3 };
			}
			return {
				items: [VERSION_3, VERSION_2],
				nextCursor: "ver-p2",
				total: 3,
			};
		},
		diffWorkflowVersions: async () => DIFF_2_TO_3,
		listWorkflowNotes: async (_name, opts = {}) => {
			if (opts.version === 2) {
				return { items: [], nextCursor: null, total: 0 };
			}
			if (opts.cursor === "notes-p2") {
				return { items: [NOTE_V3_2], nextCursor: null, total: 2 };
			}
			return { items: [NOTE_V3_1], nextCursor: "notes-p2", total: 2 };
		},
		addWorkflowNote: async (workflow, input) => ({
			id: "note-new",
			workflow,
			version: input.version ?? null,
			body: input.body,
			author: input.author ?? null,
			runId: input.runId ?? null,
			createdAt: NOW,
		}),
		listWorkflowRuns: async (_name, opts = {}) => {
			if (opts.version === 2) {
				return { items: [], nextCursor: null, total: 0 };
			}
			if (opts.cursor === "runs-p2") {
				return { items: [RUN_EP13], nextCursor: null, total: 2 };
			}
			return { items: [RUN_EP14], nextCursor: "runs-p2", total: 2 };
		},
		startWorkflowRun: async (input) => ({
			run: {
				...ONE_OFF_1,
				id: "run-started",
				workflow: input.workflow ?? null,
				title: input.title ?? input.workflow ?? "New run",
			},
			activeStep: ONE_OFF_1.steps[0] ?? null,
			activeDetour: null,
			activeDetourStep: null,
			activeBody: null,
		}),
		promoteWorkflowRun: async (_runId, input) => ({
			template: {
				name: input.name,
				description: input.description ?? "",
				paths: [],
				group: input.group ?? null,
				dir: `.agents/workflows/${input.name}`,
				workflowFile: `.agents/workflows/${input.name}/WORKFLOW.md`,
				steps: [],
				scripts: [],
				assets: [],
				hash: "hash-promoted",
			},
			version: { ...VERSION_1, workflow: input.name },
			run: { ...ONE_OFF_1, promotedToWorkflow: input.name },
		}),
		...overrides,
	};
}
