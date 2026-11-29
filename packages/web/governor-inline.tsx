import type { TaskRecord } from "@splates/server/board";
import type { ConversationState } from "@splates/server/conversations";
import { ClockIcon, GaugeIcon, ShieldIcon } from "lucide-react";
import { createContext, type JSX, useContext, useState } from "react";
import { cn } from "#web/lib/utils.ts";
import {
	admitGovernorWorkload,
	clearGovernorOverride,
	type GovernorEnvelope,
	setGovernorOverride,
} from "./api";
import { askMachineNow } from "./machine";
import { NavigationContext } from "./navigation";
import {
	formatSeconds,
	formatTimeLeft,
	parseHoldBadge,
} from "./resources-format";
import { ThreadBar } from "./thread-bar";

/** Shared host governor summary polled once at the app shell level. */
export const GovernorContext = createContext<GovernorEnvelope | null>(null);

/** Reads the shared host governor state from context (null when inactive). */
export function useGovernor(): GovernorEnvelope | null {
	return useContext(GovernorContext);
}

/** Finds a governor hold matching board task `todo`, if any. */
export function findHeldForTask(
	governor: GovernorEnvelope | null,
	todo: Pick<TaskRecord, "id" | "subject" | "takenBy">,
): GovernorEnvelope["held"][number] | null {
	if (governor === null || governor.held.length === 0) {
		return null;
	}
	const suffix = `#${todo.id}`;
	return (
		governor.held.find(
			(each) =>
				each.id.endsWith(suffix) ||
				each.label === todo.subject ||
				(todo.takenBy !== null && each.label === todo.takenBy),
		) ?? null
	);
}

/** Finds a lowered workload entry matching a task slug or conversation id. */
export function findLoweredFor(
	governor: GovernorEnvelope | null,
	match: { conversationId?: string; task?: string | null },
): GovernorEnvelope["lowered"][number] | null {
	if (governor === null || governor.lowered.length === 0) {
		return null;
	}
	const convKey = match.conversationId
		? `conversation:${match.conversationId}`
		: null;
	return (
		governor.lowered.find(
			(each) =>
				(convKey !== null && each.id === convKey) ||
				(match.conversationId !== undefined &&
					each.id === match.conversationId) ||
				(match.task !== null &&
					match.task !== undefined &&
					(each.label === match.task || each.id.includes(match.task))),
		) ?? null
	);
}

/** Finds an active manual override matching a task slug or workload id. */
export function findOverrideFor(
	governor: GovernorEnvelope | null,
	match: { workloadId?: string; task?: string | null },
): {
	id: string;
	kind: "protect" | "drain";
	label: string;
	until: number;
} | null {
	const workloads = governor?.overrides?.workloads;
	if (!workloads) {
		return null;
	}
	const now = Date.now();
	for (const [id, entry] of Object.entries(workloads)) {
		if (entry.until <= now) {
			continue;
		}
		if (
			(match.workloadId !== undefined && id === match.workloadId) ||
			(match.task !== null &&
				match.task !== undefined &&
				(entry.label === match.task || id.includes(match.task)))
		) {
			return { id, ...entry };
		}
	}
	return null;
}

/**
 * Compact inline scheduling-delay pill for Queue rows (`Held · CPU`,
 * `Held · memory`, or `Waiting for benchmark`), matching the settled inline
 * view design.
 */
export function GovernorHoldBadge({
	reason,
	title,
}: {
	reason: string;
	title?: string;
}): JSX.Element | null {
	const badge = parseHoldBadge(reason);
	if (badge === null) {
		// Also accept raw governor hold reasons from `governor.held` (which omit the "waits on the governor:" prefix).
		const lower = reason.toLowerCase();
		if (lower.includes("benchmark")) {
			return (
				<HoldPill
					label="Waiting for benchmark"
					tone="benchmark"
					title={title ?? reason}
				/>
			);
		}
		if (lower.includes("memory")) {
			return (
				<HoldPill label="Held · memory" tone="memory" title={title ?? reason} />
			);
		}
		if (
			lower.includes("cpu") ||
			lower.includes("target") ||
			lower.includes("start per")
		) {
			return <HoldPill label="Held · CPU" tone="cpu" title={title ?? reason} />;
		}
		return null;
	}
	return (
		<HoldPill
			label={badge.label}
			tone={badge.tone}
			title={title ?? badge.detail}
		/>
	);
}

function HoldPill({
	label,
	tone,
	title,
}: {
	label: string;
	tone: "cpu" | "memory" | "benchmark";
	title: string;
}): JSX.Element {
	return (
		<span
			title={title}
			className={cn(
				"inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 font-medium text-[11px] whitespace-nowrap",
				tone === "benchmark"
					? "border-purple-500/30 bg-purple-500/10 text-purple-700 dark:text-purple-300"
					: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-400",
			)}
		>
			{label}
		</span>
	);
}

/**
 * Conversation `ThreadBar` showing when this conversation is held by the
 * governor (with a one-click `Start now` override) or when its tools are
 * currently running on efficiency cores (with a `Why` link to Resources).
 */
export function GovernorThreadBar({
	conversation,
}: {
	conversation: ConversationState;
}): JSX.Element | null {
	const governor = useGovernor();
	const navigation = useContext(NavigationContext);
	const [busy, setBusy] = useState(false);

	if (governor === null) {
		return null;
	}

	const convKey = `conversation:${conversation.id}`;
	const heldEntry =
		governor.held.find(
			(each) =>
				each.id === convKey ||
				each.id === conversation.id ||
				(conversation.heldForTask !== null &&
					each.id.endsWith(`#${conversation.heldForTask}`)) ||
				(conversation.task !== null && each.label === conversation.task),
		) ?? null;

	const queueBadge =
		conversation.queue !== null
			? parseHoldBadge(conversation.queue.reason)
			: null;

	if (heldEntry !== null || queueBadge !== null) {
		const id = heldEntry?.id ?? convKey;
		const detail =
			heldEntry?.reason ?? queueBadge?.detail ?? "Waiting on governor";
		const since =
			heldEntry?.since ??
			(conversation.queue !== null
				? Date.parse(conversation.queue.since)
				: Date.now());
		const elapsed = formatSeconds((Date.now() - since) / 1000);
		return (
			<aside aria-label="Governor hold">
				<ThreadBar
					Icon={ClockIcon}
					iconTone="warning"
					label={
						<span className="flex min-w-0 items-baseline gap-1.5">
							<span className="min-w-0 truncate">
								Waiting to start: {detail}
							</span>
							<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
								· {elapsed}
							</span>
						</span>
					}
					cta={busy ? "Starting…" : "Start now"}
					ctaKind="action"
					disabled={busy}
					onPress={() => {
						setBusy(true);
						void admitGovernorWorkload(id)
							.then(() => askMachineNow())
							.catch(() => {})
							.finally(() => setBusy(false));
					}}
				/>
			</aside>
		);
	}

	const lowered = findLoweredFor(governor, {
		conversationId: conversation.id,
		task: conversation.task,
	});
	if (lowered !== null) {
		const elapsedSecs = Math.max(0, (Date.now() - lowered.since) / 1000);
		const stretchSecs = governor.settings.starvation?.lowerStretch ?? 600;
		const remSecs = Math.max(0, stretchSecs - elapsedSecs);
		return (
			<aside aria-label="Governor priority">
				<ThreadBar
					Icon={GaugeIcon}
					iconTone="info"
					label={
						<span className="flex min-w-0 items-baseline gap-1.5">
							<span className="min-w-0 truncate">
								Tools on efficiency cores while CPU is over target
							</span>
							{remSecs > 0 && (
								<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
									· back in {formatSeconds(remSecs)}
								</span>
							)}
						</span>
					}
					cta="Why"
					ctaKind="navigation"
					onPress={() => {
						const url = new URL(location.href);
						url.hash = "#resources";
						navigation.show(url.toString());
					}}
				/>
			</aside>
		);
	}

	return null;
}

/**
 * Inline status strip inside the Task dialog header showing when the task's
 * tools are deprioritized onto efficiency cores (with `Protect for 1h`) or
 * pinned by a temporary manual override (with `Clear`).
 */
export function GovernorTaskStatus({
	task,
}: {
	task: string;
}): JSX.Element | null {
	const governor = useGovernor();
	const [busy, setBusy] = useState(false);

	if (governor === null) {
		return null;
	}

	const lowered = findLoweredFor(governor, { task });
	const override = findOverrideFor(governor, {
		workloadId: lowered?.id,
		task,
	});
	const targetPct = Math.round(governor.settings.target * 100);
	const stretchMins = Math.round(
		(governor.settings.starvation?.lowerStretch ?? 600) / 60,
	);

	if (lowered !== null) {
		const elapsed = formatSeconds((Date.now() - lowered.since) / 1000);
		return (
			<div
				role="status"
				className="space-y-1 rounded-xl border bg-muted/30 px-3 py-2 text-xs"
			>
				<div className="flex flex-wrap items-center gap-2">
					<span className="rounded-full border border-border border-dashed bg-card px-2 py-0.5 font-medium text-[11px] text-muted-foreground tabular-nums">
						Background · {elapsed}
					</span>
					<span className="text-muted-foreground">
						Its tools run on efficiency cores while CPU is over the {targetPct}%
						target, rotating back within {stretchMins} minutes.
					</span>
				</div>
				<div className="flex items-center gap-3">
					<button
						type="button"
						disabled={busy}
						onClick={() => {
							setBusy(true);
							void setGovernorOverride({
								kind: "protect",
								workloadId: lowered.id,
								label: lowered.label,
								minutes: 60,
							})
								.then(() => askMachineNow())
								.catch(() => {})
								.finally(() => setBusy(false));
						}}
						className="font-medium text-info hover:underline disabled:opacity-50"
					>
						{busy ? "Protecting…" : "Protect for 1h"}
					</button>
				</div>
			</div>
		);
	}

	if (override !== null) {
		return (
			<div
				role="status"
				className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-info/30 bg-info/8 px-3 py-2 text-xs"
			>
				<span className="inline-flex items-center gap-1.5 font-medium text-info">
					<ShieldIcon aria-hidden className="size-3.5" />
					{override.kind === "protect"
						? "Protected override"
						: "Background override"}{" "}
					· {formatTimeLeft(override.until)}
				</span>
				<button
					type="button"
					disabled={busy}
					onClick={() => {
						setBusy(true);
						void clearGovernorOverride({ workloadId: override.id })
							.then(() => askMachineNow())
							.catch(() => {})
							.finally(() => setBusy(false));
					}}
					className="font-medium text-info hover:underline disabled:opacity-50"
				>
					Clear
				</button>
			</div>
		);
	}

	return null;
}

/**
 * Inline hold banner for a queued task page (`WaitingPanel`) when the
 * governor is holding that task's start, with one-click `Start now`.
 */
export function GovernorQueuedHold({
	todo,
}: {
	todo: Pick<TaskRecord, "id" | "subject" | "takenBy">;
}): JSX.Element | null {
	const governor = useGovernor();
	const [busy, setBusy] = useState(false);
	const held = findHeldForTask(governor, todo);
	if (held === null) {
		return null;
	}
	const elapsed = formatSeconds((Date.now() - held.since) / 1000);
	return (
		<ThreadBar
			Icon={ClockIcon}
			iconTone="warning"
			label={
				<span className="flex min-w-0 items-baseline gap-1.5">
					<span className="min-w-0 truncate">
						Waiting to start: {held.reason}
					</span>
					<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
						· {elapsed}
					</span>
				</span>
			}
			cta={busy ? "Starting…" : "Start now"}
			ctaKind="action"
			disabled={busy}
			onPress={() => {
				setBusy(true);
				void admitGovernorWorkload(held.id)
					.then(() => askMachineNow())
					.catch(() => {})
					.finally(() => setBusy(false));
			}}
		/>
	);
}
