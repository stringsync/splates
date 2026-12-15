import { afterEach, describe, expect, it } from "bun:test";
import { evalRunOf } from "@splates/server/conversations/testing";
import type { Event } from "@splates/server/records";
import type { SignalProbe } from "@splates/server/signals";
import { ListPlusIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ActionCard } from "./action-card";
import { AskPanel } from "./ask-panel";
import { BlockersCard } from "./blockers-card";
import { Board, NO_BOARD } from "./board";
import { ReplyContext } from "./card-reply";
import { Drafts } from "./drafts";
import { evalLiveOf } from "./eval-live";
import { EvalLiveCard } from "./eval-live-card";
import { conversation, details, todo } from "./fixtures";
import { LANDED } from "./landed-outcomes";
import { EndedMergeCard, LiveMergeCard } from "./merge-card";
import { PhoneSheets } from "./phone-sheets";
import { ProbeCard } from "./probe-card";
import { ReportCard } from "./report-cards";
import { RunCommandCard } from "./run-command-card";
import { cleanup, render, waitFor } from "./testing-library";

afterEach(() => {
	cleanup();
	LANDED.clear();
});

function renderOnPhone(children: ReactNode) {
	return render(
		<PhoneSheets conversation="c1" on={true} whole={true}>
			{children}
		</PhoneSheets>,
	);
}

describe("compact conversation cards on mobile", () => {
	it("keeps LiveMergeCard and EndedMergeCard inline without collapsing to a ThreadBar", () => {
		const now = new Date().toISOString();
		const task = details({
			task: "alpha",
			base: "main",
			gate: "running",
			mergeSince: now,
			mergeSteps: {
				steps: [{ step: "rebase", at: now }],
				phases: [],
			},
		});
		const live = renderOnPhone(<LiveMergeCard conversation="c1" task={task} />);
		expect(live.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(live.getByRole("region", { name: "Merge" })).toBeTruthy();
		expect(live.getByRole("list", { name: "Merge steps" })).toBeTruthy();
		cleanup();

		const refused: Extract<Event, { action: "merge" }> = {
			id: "m1",
			at: now,
			action: "merge",
			task: "alpha",
			reason: "tests_failed",
			conversation: "c1",
			base: "main",
			commit: "abc1234",
			files: [],
			attemptsLeft: 2,
			failedTests: [],
			stepsMs: { rebase: 2000, test: 5000 },
		};
		const ended = renderOnPhone(<EndedMergeCard end={refused} ms={7000} />);
		expect(ended.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(ended.getByRole("button", { name: "Why" })).toBeTruthy();
	});

	it("keeps Done, Removed, Escalated, and Merged reports inline", async () => {
		const done = renderOnPhone(
			<ReportCard
				report={{
					ending: "done",
					task: "",
					base: null,
					reason: "all checks passed",
					body: "Everything looks clean.",
					source: "## ✅ Done: all checks passed\n\nEverything looks clean.",
				}}
			/>,
		);
		expect(done.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(done.getByText("Everything looks clean.")).toBeTruthy();
		cleanup();

		const escalated = renderOnPhone(
			<ReportCard
				report={{
					ending: "escalated",
					task: "alpha",
					base: null,
					reason: "needs a call",
					body: "Two APIs conflict.",
					source: "## ⚠️ Escalated alpha: needs a call\n\nTwo APIs conflict.",
				}}
			/>,
		);
		expect(escalated.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(escalated.getByText("Two APIs conflict.")).toBeTruthy();
		cleanup();

		await LANDED.load("alpha", "removed");
		const removed = renderOnPhone(
			<ReportCard
				report={{
					ending: "removed",
					task: "alpha",
					base: null,
					reason: "superseded",
					body: "Fixed elsewhere.",
					source: "## 🧹 Removed alpha: superseded\n\nFixed elsewhere.",
				}}
			/>,
		);
		await waitFor(() =>
			expect(removed.getByText("Fixed elsewhere.")).toBeTruthy(),
		);
		expect(removed.container.querySelector("[data-thread-bar]")).toBeNull();
		cleanup();

		await LANDED.load("alpha", "merged");
		const merged = renderOnPhone(
			<ReportCard
				report={{
					ending: "merged",
					task: "alpha",
					base: "main",
					reason: null,
					body: "Landed the fix.",
					source: "## ✅ Merged alpha onto main\n\nLanded the fix.",
				}}
			/>,
		);
		await waitFor(() =>
			expect(merged.getByText("Landed the fix.")).toBeTruthy(),
		);
		expect(merged.container.querySelector("[data-thread-bar]")).toBeNull();
	});

	it("keeps BlockersCard and ProbeCard inline on mobile", () => {
		const blocker = todo({ id: 2, subject: "Prep helper", stage: "available" });
		const blocked = todo({
			id: 1,
			subject: "Main fix",
			stage: "queued",
			blockedBy: [2],
		});
		const blockers = renderOnPhone(
			<Board
				value={{
					...NO_BOARD,
					todos: [blocked, blocker],
				}}
			>
				<BlockersCard task={blocked} label="Blocked" />
			</Board>,
		);
		expect(blockers.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(blockers.getByText("Prep helper")).toBeTruthy();
		expect(
			blockers.getByRole("button", { name: "Queue 1 blocker" }),
		).toBeTruthy();
		cleanup();

		const probe: SignalProbe = {
			name: "deploy.ready",
			description: "Wait for rollout",
			script: "true",
			everyMs: 30_000,
			cwd: "/repo",
			conversation: "c1",
			state: "running",
			startedAt: new Date().toISOString(),
			deadline: new Date(Date.now() + 600_000).toISOString(),
			passed: false,
			subscribed: true,
			count: 1,
			runs: [{ at: new Date().toISOString(), exit: 1, output: "pending" }],
		};
		const probed = renderOnPhone(<ProbeCard probe={probe} />);
		expect(probed.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(probed.getByText("Wait for rollout")).toBeTruthy();
		expect(probed.getByRole("button", { name: "Stop polling" })).toBeTruthy();
	});

	it("keeps tool permission, ActionCard, and RunCommandCard inline on mobile", () => {
		const drafts = new Drafts();
		const askView = renderOnPhone(
			<AskPanel
				drafts={drafts}
				conversation={conversation({ id: "c1", task: "alpha" })}
				agent="Claude"
				ask={{
					id: "a1",
					at: new Date().toISOString(),
					type: "permission",
					title: "Run bun test",
					options: [
						{ id: "r1", kind: "reject_once", name: "Deny" },
						{ id: "o1", kind: "allow_once", name: "Allow once" },
						{ id: "a1", kind: "allow_always", name: "Always" },
					],
				}}
			/>,
		);
		expect(askView.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(askView.getByRole("button", { name: "Deny" })).toBeTruthy();
		expect(askView.getByRole("button", { name: "This session" })).toBeTruthy();
		expect(askView.getByRole("button", { name: "Always" })).toBeTruthy();
		cleanup();

		const questionAskView = renderOnPhone(
			<AskPanel
				drafts={drafts}
				conversation={conversation({ id: "c1", task: "alpha" })}
				agent="Codex"
				ask={{
					id: "q1",
					at: new Date().toISOString(),
					type: "question",
					message: "What audience size?",
					fields: [
						{
							key: "question_0",
							title: "Audience size",
							description: null,
							choices: [
								{ value: "small", title: "1K-50K", description: null },
								{ value: "tiny", title: "Under 10K", description: null },
							],
						},
					],
				}}
			/>,
		);
		expect(
			questionAskView.container.querySelector("[data-thread-bar]"),
		).not.toBeNull();
		expect(
			questionAskView.queryByRole("form", { name: "question" }),
		).toBeNull();
		cleanup();

		const actionView = renderOnPhone(
			<ActionCard
				label="queue tasks"
				Icon={TriangleAlertIcon}
				title="Add 2 tasks to the queue"
				body="Ready to run next."
				done={false}
				gone={null}
				action={{
					verb: "Queue 2 tasks",
					VerbIcon: ListPlusIcon,
					done: "Queued",
					run: async () => {},
					failed: "Not queued",
				}}
			/>,
		);
		expect(actionView.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(actionView.getByText("Ready to run next.")).toBeTruthy();
		expect(
			actionView.getByRole("button", { name: "Queue 2 tasks" }),
		).toBeTruthy();
		cleanup();

		const runView = renderOnPhone(
			<ReplyContext value={{ send: async () => {}, drafts }}>
				<RunCommandCard
					proposal={{
						action: "run-command",
						lane: null,
						tasks: [],
						title: "Run the test suite",
						command: "bun test",
						body: "Machine is busy.",
					}}
				/>
			</ReplyContext>,
		);
		expect(runView.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(runView.getByText("bun test")).toBeTruthy();
		expect(runView.getByRole("button", { name: "Allow" })).toBeTruthy();
		expect(runView.getByRole("button", { name: "Deny" })).toBeTruthy();
	});

	it("keeps EvalLiveCard inline while running, cancelled, or stopped, and sheets its finished report", () => {
		const start = {
			type: "start",
			at: "2026-11-26T12:00:00.000Z",
			eval: "keeps the live eval card open inline",
			group: "web",
			agent: "claude:sonnet",
			seeded: 0,
			turns: 1,
			checks: [{ id: "inline", about: "card renders inline on mobile" }],
			judge: null,
		};
		const runningText = [
			start,
			{ type: "line", line: { who: "user", text: "Open the eval." } },
		]
			.map((event) => `${JSON.stringify(event)}\n`)
			.join("");
		const run = evalRunOf("run.jsonl", runningText);
		if (run === null) {
			throw new Error("no live eval");
		}

		const running = renderOnPhone(
			<EvalLiveCard
				live={evalLiveOf({ ...run, cancellable: true })}
				onCancel={async () => {}}
			/>,
		);
		expect(running.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(running.getByText("Eval running")).toBeTruthy();
		expect(running.getByText("Open the eval.")).toBeTruthy();
		expect(running.getByRole("button", { name: /Cancel eval/ })).toBeTruthy();
		cleanup();

		const cancelled = renderOnPhone(
			<EvalLiveCard
				live={evalLiveOf({
					...run,
					cancellable: true,
					cancelled: "2026-11-26T12:00:30.000Z",
				})}
				onCancel={async () => {}}
			/>,
		);
		expect(cancelled.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(cancelled.getByText("Eval cancelled")).toBeTruthy();
		cleanup();

		const stopped = renderOnPhone(
			<EvalLiveCard live={evalLiveOf({ ...run, stopped: true })} />,
		);
		expect(stopped.container.querySelector("[data-thread-bar]")).toBeNull();
		expect(stopped.getByText("Eval stopped")).toBeTruthy();
		cleanup();

		const doneRun = evalRunOf(
			"run.jsonl",
			`${runningText}${JSON.stringify({
				type: "done",
				report: {
					eval: start.eval,
					agent: "claude:sonnet",
					status: "pass",
					error: null,
					transcript: [{ who: "user", text: "Open the eval." }],
					checks: [
						{
							id: "inline",
							about: "card renders inline on mobile",
							pass: true,
						},
					],
					judge: null,
					usage: { usd: 0.1, turns: 1, seconds: 12 },
					fault: null,
				},
			})}\n`,
		);
		if (doneRun === null) {
			throw new Error("no finished eval");
		}
		const finished = renderOnPhone(<EvalLiveCard live={evalLiveOf(doneRun)} />);
		expect(finished.container.querySelector("[data-thread-bar]")).toBeTruthy();
	});
});
