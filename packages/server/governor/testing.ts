import { type ConversationState, type Message, unused } from "../conversations";
import type { Details } from "../tasks";
import type { Actuated, PriorityActuator, RestoreToken } from "./actuator";
import type { ProcessRow } from "./probe";
import type { Tick } from "./windows";

/** An actuator that keeps each pid's priority in a map. */
export class FakeActuator implements PriorityActuator {
	readonly platform = "fake";
	readonly lowered = new Set<number>();
	readonly calls: string[] = [];
	refuse = new Set<number>();
	failLower = new Set<number>();
	failRestore = new Set<number>();
	stuck = new Set<number>();

	async prepare(row: ProcessRow): Promise<RestoreToken | { refused: string }> {
		return this.refuse.has(row.pid) ? { refused: "not undoable" } : { was: 0 };
	}

	async lower(row: ProcessRow): Promise<Actuated> {
		this.calls.push(`lower ${row.pid}`);
		if (this.failLower.has(row.pid)) {
			return { ok: false, reason: "EPERM" };
		}
		this.lowered.add(row.pid);
		return { ok: true };
	}

	async restore(row: ProcessRow): Promise<Actuated> {
		this.calls.push(`restore ${row.pid}`);
		if (this.failRestore.has(row.pid)) {
			return { ok: false, reason: "EPERM" };
		}
		if (!this.stuck.has(row.pid)) {
			this.lowered.delete(row.pid);
		}
		return { ok: true };
	}

	async restored(row: ProcessRow): Promise<boolean> {
		return !this.lowered.has(row.pid);
	}
}

/** A live worktree task, as `splates show` gives one. */
export function liveTask(overrides: Partial<Details> = {}): Details {
	return {
		task: "alpha",
		number: null,
		project: null,
		status: "working",
		branch: "task/alpha",
		base: "main",
		caller: null,
		takenBy: null,
		worktree: "/tmp/alpha",
		lease: "held",
		gate: null,
		mergeSince: null,
		mergePlace: null,
		mergeSteps: null,
		ahead: 1,
		unmerged: true,
		added: 1,
		removed: 0,
		age: "3m",
		createdAt: "2026-11-28T09:57:00.000Z",
		activeAt: null,
		mergeAttempts: 0,
		mergeAttemptLimit: 3,
		conflictAttempts: 0,
		conflictAttemptLimit: 10,
		budgetSpent: false,
		ready: false,
		plan: null,
		planProblems: [],
		dispatched: false,
		handedTo: null,
		autoPick: null,
		...overrides,
	};
}

/** A conversation on task `alpha`, its turn running unless `overrides` says. */
export function talk(
	overrides: Partial<ConversationState> = {},
): ConversationState {
	return {
		id: "c1",
		agent: "claude",
		task: "alpha",
		lastTask: "alpha",
		lastBase: "main",
		lastCaller: null,
		title: null,
		name: null,
		status: "running",
		error: null,
		stoppedIdle: null,
		queue: null,
		messages: [],
		events: [],
		ask: null,
		settings: [],
		commands: [],
		createdAt: "2026-11-28T10:00:00.000Z",
		archived: false,
		archivedAt: null,
		archivedWith: null,
		pinned: false,
		parent: null,
		startedBy: null,
		skill: null,
		assigned: false,
		picking: false,
		autoPick: null,
		automatic: false,
		heldForTask: null,
		queuedTask: null,
		unread: false,
		seen: 0,
		read: null,
		visited: null,
		reminders: [],
		checkpoint: null,
		pausing: false,
		budgetStop: null,
		taking: "start",
		usage: unused(),
		background: [],
		signals: [],
		probes: [],
		artifacts: [],
		...overrides,
	};
}

/** An agent reply saying `text`, ended at `at`. */
export function said(text: string, at = "2026-11-28T10:05:00.000Z"): Message {
	return {
		role: "agent",
		parts: [{ type: "text", text }],
		plan: null,
		at,
		until: at,
	};
}

/** A sample at `at` of one second, with nothing in it unless `overrides` says. */
export function tick(at: number, overrides: Partial<Tick> = {}): Tick {
	return {
		at,
		seconds: 1,
		tasks: [],
		holds: [],
		demand: null,
		machine: { cpu: 0.5, memory: 0.5 },
		lagMs: 0,
		apiMs: [],
		...overrides,
	};
}
