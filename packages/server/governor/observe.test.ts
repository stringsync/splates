import { describe, expect, it } from "bun:test";
import type { TaskRecord } from "../board";
import type { ConversationState, Message, QueueSpot } from "../conversations";
import type { SignalWait } from "../signals";
import { attribute, Observer, queueHold } from "./index";
import { liveTask, said, talk } from "./testing";

describe("Observer", () => {
	it("puts a turn ended on a plan card in waiting on you", () => {
		expect(categoryOf(talk({ status: "idle", messages: [said(PLAN)] }))).toBe(
			"human",
		);
	});

	it("puts a native ask in waiting on you, even mid-turn", () => {
		expect(
			categoryOf(
				talk({
					ask: {
						type: "permission",
						id: "p1",
						title: "rm -rf dist",
						options: [],
						at: "2026-11-28T10:08:00.000Z",
					},
				}),
			),
		).toBe("human");
	});

	it("puts a signal wait or a task wait in blocked by tasks", () => {
		expect(
			categoryOf(
				talk({ status: "idle", signals: [waiting("splates.deploy")] }),
			),
		).toBe("dependency");
		expect(
			categoryOf(
				talk({
					status: "idle",
					messages: [said("Waiting.\n\n[SPLATES WAIT task beta]")],
				}),
			),
		).toBe("dependency");
	});

	it("puts a wait on quota.restored, or a spent plan window, in rate limits", () => {
		expect(
			categoryOf(
				talk({ status: "idle", signals: [waiting("splates.quota.restored")] }),
			),
		).toBe("rate-limit");
		const usage = talk().usage;
		expect(
			categoryOf(
				talk({
					status: "idle",
					usage: {
						...usage,
						limits: [
							{
								window: "five_hour",
								used: 1,
								resets: "2026-11-28T11:00:00.000Z",
								at: null,
							},
						],
					},
				}),
			),
		).toBe("rate-limit");
	});

	it("does not count a spent window that has reset as rate-limited", () => {
		const usage = talk().usage;
		expect(
			categoryOf(
				talk({
					status: "idle",
					usage: {
						...usage,
						limits: [
							{
								window: "five_hour",
								used: 1,
								resets: "2026-11-28T10:00:00.000Z",
								at: null,
							},
						],
					},
				}),
			),
		).toBe("human");
	});

	it("puts a board-blocked task in blocked by tasks while idle, not mid-turn", () => {
		const blockedTodo = todo({ id: 4783, takenBy: "alpha", blockedBy: [4886] });
		expect(
			categoryOf(
				talk({ status: "idle", messages: [said("Waiting on blockers.")] }),
				liveTask({ task: "alpha", number: 4783 }),
				null,
				[blockedTodo],
			),
		).toBe("dependency");
		expect(
			categoryOf(
				talk({ status: "running", messages: [running(null)] }),
				liveTask({ task: "alpha", number: 4783 }),
				null,
				[blockedTodo],
			),
		).toBe("inference");
		const elsewhereTodo = todo({
			id: 4784,
			takenBy: "beta",
			blockedElsewhere: [{ project: "/other", id: 9, subject: "Upstream" }],
		});
		expect(
			categoryOf(
				talk({ status: "idle", messages: [said("Waiting elsewhere.")] }),
				liveTask({ task: "beta", number: 4784 }),
				null,
				[elsewhereTodo],
			),
		).toBe("dependency");
		const settledElsewhere = todo({
			id: 4785,
			takenBy: "gamma",
			blockedElsewhere: [
				{ project: "/other", id: 9, subject: "Done", landed: "abc123" },
				{ project: "/other", id: 10, subject: "Gone", lost: true },
			],
		});
		expect(
			categoryOf(
				talk({ status: "idle", messages: [said("All clear.")] }),
				liveTask({ task: "gamma", number: 4785 }),
				null,
				[settledElsewhere],
			),
		).toBe("human");
	});

	it("maps queued starts on live tasks by their hold reason", () => {
		const queued = (reason: string, memory = 0.5) =>
			talk({
				status: "idle",
				queue: {
					position: 1,
					of: 2,
					since: "2026-11-28T10:00:00.000Z",
					reason,
					capacity: {
						cpu: 0.95,
						memory,
						load: 10,
						cores: 8,
						recoverySeconds: 0,
					},
				},
			});
		expect(categoryOf(queued("machine busy", 0.5))).toBe("cpu");
		expect(categoryOf(queued("machine busy", 0.94))).toBe("memory");
		expect(categoryOf(queued("paused"))).toBe("human");
		expect(categoryOf(queued("starting"))).toBe("inference");
	});

	it("puts quota errors and bare quota refusals in rate limits, and other failures in waiting on you", () => {
		expect(
			categoryOf(
				talk({
					status: "failed",
					error: "Error 429: insufficient_quota",
				}),
			),
		).toBe("rate-limit");
		expect(
			categoryOf(
				talk({
					status: "idle",
					messages: [said("You've hit your limit · resets 2pm")],
				}),
			),
		).toBe("rate-limit");
		expect(
			categoryOf(
				talk({
					status: "failed",
					error: "Process exited with code 1",
				}),
			),
		).toBe("human");
	});

	it("puts an idle conversation with a running background command in tests and checks", () => {
		expect(
			categoryOf(
				talk({
					status: "idle",
					background: [
						{
							id: "bg1",
							name: "suite",
							command: "bun test",
							subagent: null,
							state: "running",
							output: null,
						},
					],
				}),
			),
		).toBe("validation");
	});

	it("counts an external agent holding a lease or a dispatched task as AI thinking", () => {
		expect(categoryOf(null, liveTask({ lease: "held" }))).toBe("inference");
		expect(
			categoryOf(null, liveTask({ lease: "none", dispatched: true })),
		).toBe("inference");
	});

	it("puts paging under memory pressure in memory, and CPU starvation or a machine-idle wait in CPU", () => {
		const turn = talk({ messages: [running("in_progress")] });
		expect(
			categoryOf(turn, liveTask(), { cpuStarved: true, memoryPaging: true }),
		).toBe("memory");
		expect(
			categoryOf(turn, liveTask(), { cpuStarved: true, memoryPaging: false }),
		).toBe("cpu");
		expect(
			categoryOf(
				talk({
					status: "idle",
					messages: [said("Heavy next.\n\n[SPLATES WAIT machine idle 5m]")],
				}),
			),
		).toBe("cpu");
	});

	it("puts a merge waiting for the lock in merge queue, and one testing in tests and checks", () => {
		const idle = talk({ status: "idle", messages: [running(null)] });
		expect(
			categoryOf(
				idle,
				liveTask({
					gate: "queued",
					mergePlace: 2,
					mergeSince: "2026-11-28T10:09:00.000Z",
				}),
			),
		).toBe("merge");
		expect(
			categoryOf(
				idle,
				liveTask({ gate: "running", mergeSince: "2026-11-28T10:09:00.000Z" }),
			),
		).toBe("validation");
	});

	it("puts a running tool in tests and checks, and a turn with none in AI thinking", () => {
		expect(categoryOf(talk({ messages: [running("in_progress")] }))).toBe(
			"validation",
		);
		expect(categoryOf(talk({ messages: [running("completed")] }))).toBe(
			"inference",
		);
		expect(categoryOf(talk({ messages: [running(null)] }))).toBe("inference");
	});

	it("puts an idle conversation awaiting a reply in waiting on you, and marks stopped or orphaned worktrees with nothing pending as not live", () => {
		const idle = new Observer().see(
			liveTask(),
			talk({ status: "idle", messages: [said("Done.")] }),
			{ now: NOW },
		);
		expect(idle.live).toBe(true);
		expect(attribute(idle.observed)).toBe("human");

		const stopped = new Observer().see(
			liveTask(),
			talk({ status: "stopped", messages: [said("Done.")] }),
			{ now: NOW },
		);
		expect(stopped.live).toBe(false);

		const stoppedWithPlan = new Observer().see(
			liveTask(),
			talk({ status: "stopped", messages: [said(PLAN)] }),
			{ now: NOW },
		);
		expect(stoppedWithPlan.live).toBe(true);
		expect(attribute(stoppedWithPlan.observed)).toBe("human");

		const orphaned = new Observer().see(
			liveTask({ lease: "stale", dispatched: false }),
			null,
			{ now: NOW },
		);
		expect(orphaned.live).toBe(false);
	});

	it("tells a busy run-command card apart from a risky one", () => {
		const observer = new Observer();
		const busy = observer.see(
			liveTask(),
			talk({ status: "idle", messages: [said(BUSY)] }),
			{ now: NOW },
		);
		expect(attribute(busy.observed)).toBe("human");
		expect(busy.busyCard).toBe(true);
		const risky = observer.see(
			liveTask(),
			talk({
				id: "c2",
				status: "idle",
				messages: [said(BUSY.replace("busy", "risk"))],
			}),
			{ now: NOW },
		);
		expect(risky.busyCard).toBe(false);
	});

	it("reads a conversation's cards again once its reply changes", () => {
		const observer = new Observer();
		const conversation = talk({ status: "stopped", messages: [said("Done.")] });
		expect(observer.see(liveTask(), conversation, { now: NOW }).live).toBe(
			false,
		);
		conversation.messages = [said(PLAN)];
		const after = observer.see(liveTask(), conversation, { now: NOW });
		expect(after.live).toBe(true);
		expect(attribute(after.observed)).toBe("human");
	});
});

describe("queueHold", () => {
	const spot = (reason: string, memory = 0.5): QueueSpot => ({
		position: 1,
		of: 1,
		since: "2026-11-28T10:00:00.000Z",
		reason,
		capacity: { cpu: 0.95, memory, load: 9, cores: 8, recoverySeconds: 0 },
	});

	it("splits a busy machine's hold by which limit it went over", () => {
		expect(queueHold(spot("machine busy"))).toBe("cpu");
		expect(queueHold(spot("machine busy", 0.93))).toBe("memory");
		expect(queueHold(spot("paused"))).toBe("paused");
		expect(queueHold(spot("starting"))).toBe("starting");
		expect(queueHold(spot("could not start: no agent"))).toBe("starting");
	});

	it("counts a governor admission hold as CPU or memory, by its reason", () => {
		expect(
			queueHold(spot("waits on the governor: CPU 90% is above the 85% target")),
		).toBe("cpu");
		expect(
			queueHold(spot("waits on the governor: memory is constrained, as x", 0)),
		).toBe("memory");
	});
});

const NOW = Date.parse("2026-11-28T10:10:00.000Z");

function categoryOf(
	conversation: ConversationState | null,
	task = liveTask(),
	pressure: { cpuStarved: boolean; memoryPaging: boolean } | null = null,
	todos?: readonly TaskRecord[],
): string {
	return attribute(
		new Observer().see(task, conversation, { now: NOW, pressure, todos })
			.observed,
	);
}

function todo(
	overrides: Partial<TaskRecord> & Pick<TaskRecord, "id">,
): TaskRecord {
	return {
		subject: "Task",
		text: "",
		position: 1,
		from: null,
		createdAt: "2026-11-28T09:00:00.000Z",
		takenBy: null,
		files: [],
		blockedBy: [],
		lane: null,
		stage: "running",
		...overrides,
	};
}

function waiting(name: string): SignalWait {
	return {
		id: "w1",
		name,
		description: "waits",
		state: "waiting",
		startedAt: "2026-11-28T10:00:00.000Z",
		deadline: "2026-11-28T12:00:00.000Z",
	} as SignalWait;
}

function running(tool: "in_progress" | "completed" | null): Message {
	return {
		role: "agent",
		parts:
			tool === null
				? [{ type: "text", text: "Thinking." }]
				: [
						{
							type: "tool",
							id: "t1",
							title: "bun test",
							status: tool,
							kind: "execute",
							command: "bun test",
							target: null,
							output: "",
							edits: [],
							paths: [],
							parent: null,
							at: "2026-11-28T10:09:00.000Z",
							until: null,
							flags: [],
							decision: null,
						},
					],
		plan: null,
		at: "2026-11-28T10:09:00.000Z",
		until: null,
	};
}

const PLAN =
	"## 📝 Plan: retry scans\n\n**Goal:** Retry failed scans.\n\n**Details:**\n- **Retry** three times.\n";
const BUSY =
	"## 🔐 Permission: run command: the suite\n\n`bin/mono test`\n\nReason: busy\n\nThe machine is busy.";
