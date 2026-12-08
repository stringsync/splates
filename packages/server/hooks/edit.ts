import { SystemWallClock } from "core/time";
import { commaList } from "../comma-list";
import { fail } from "../exit";
import type { AgentPick } from "../models";
import { expirationOf } from "../signals";
import type { TaskEventName } from "./events";
import {
	type Automation,
	type Hook,
	invokesNamed,
	lanesNamed,
	stagesNamed,
	type TaskFilter,
	type Trigger,
} from "./hook-store";

const wallClock = new SystemWallClock();

/**
 * What `splates hook edit` changes of an automation, each "" to leave it as
 * it is: a new trigger from `event`, `every` or `cron`; its event narrowed
 * anew by `stage` or `lane`, `any` for no narrowing; what an agent is told;
 * or a shell command in place of what runs.
 */
export interface HookChange {
	event: string;
	every: string;
	cron: string;
	stage: string;
	lane: string;
	/** Run on every Nth match of its event, `any` for each; "" to leave it. */
	invokes: string;
	prompt: string;
	run: string;
	/** The agent to run in place of the one it runs, when given; null for Autopick. */
	pick?: AgentPick | null;
	/** Finish this signal automation after firing once. */
	once?: boolean;
	/** Keep this signal automation running across firings. */
	recurring?: boolean;
	/** Expire this signal automation after a duration or at an ISO date/time, or `none`/`clear`/`any` to clear. */
	expires?: string;
}

/** `automation`'s trigger, hook and lifecycle fields with `change` made, refusing one that will not fit. */
export function changed(
	automation: Automation,
	change: HookChange,
	now = wallClock.now(),
): { trigger: Trigger; hook: Hook; once?: boolean; expiresAt?: string | null } {
	const trigger = retriggered(automation.trigger, change);
	const hook = rehooked(automation.hook, change);
	const onceFlag = change.once === true;
	const recurringFlag = change.recurring === true;
	const expiresText = (change.expires ?? "").trim();
	if (onceFlag && recurringFlag) {
		fail("usage", "use --once or --recurring, not both", {});
	}
	if (
		(onceFlag || recurringFlag || expiresText !== "") &&
		!("signal" in trigger)
	) {
		fail(
			"usage",
			"--once, --recurring and --expires apply only to signal hooks",
			{},
		);
	}
	const once = onceFlag ? true : recurringFlag ? false : undefined;
	const expiresAt =
		expiresText === ""
			? undefined
			: ["none", "clear", "any"].includes(expiresText)
				? null
				: expirationOf(expiresText, now);
	return {
		trigger,
		hook,
		...(once === undefined ? {} : { once }),
		...(expiresAt === undefined ? {} : { expiresAt }),
	};
}

function retriggered(trigger: Trigger, change: HookChange): Trigger {
	const { event, every, cron, stage, lane, invokes } = change;
	const given = [event, every, cron].filter((each) => each !== "");
	if (given.length > 1) {
		fail(
			"usage",
			"say what sets it off: a task event, --every or --cron, one of them",
			{},
		);
	}
	const base: Trigger =
		event !== ""
			? { event: event as TaskEventName }
			: every !== ""
				? { every }
				: cron !== ""
					? { cron }
					: trigger;
	if (stage === "" && lane === "" && invokes === "") {
		return base;
	}
	if (!("event" in base)) {
		fail(
			"usage",
			"--stage, --lane and --invokes narrow a task event, not a schedule",
			{},
		);
	}
	const count =
		invokes === ""
			? base.invokes
			: invokes === "any"
				? undefined
				: invokesNamed(invokes);
	const filter: TaskFilter = { ...base.filter };
	if (stage === "any") {
		delete filter.stages;
	} else if (stage !== "") {
		filter.stages = stagesNamed(commaList(stage));
	}
	if (lane === "any") {
		delete filter.lanes;
	} else if (lane !== "") {
		filter.lanes = lanesNamed(lane);
	}
	const every_ = count === undefined ? {} : { invokes: count };
	return Object.keys(filter).length === 0
		? { event: base.event, ...every_ }
		: { event: base.event, filter, ...every_ };
}

function rehooked(hook: Hook, { run, prompt, pick }: HookChange): Hook {
	if (run !== "") {
		if (pick !== undefined || prompt !== "") {
			fail("usage", "--run goes alone: a shell command runs no agent", {});
		}
		return { kind: "run", command: run };
	}
	if (pick === undefined && prompt === "") {
		return hook;
	}
	if (hook.kind === "agent") {
		const { kind: _, prompt: was, ...ran } = hook;
		return {
			kind: "agent",
			prompt: prompt === "" ? was : prompt,
			...(pick === undefined ? ran : (pick ?? {})),
		};
	}
	if (prompt === "") {
		fail(
			"usage",
			"a command becomes an agent with --prompt, and --agent unless Autopick picks it",
			{},
		);
	}
	return {
		kind: "agent",
		prompt,
		...(pick ?? {}),
	};
}
