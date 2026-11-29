import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type {
	BreakerEvent,
	ClosedWindow,
	Decision,
	Flag,
	HealthState,
	LeaseView,
	MemoryGuardrails,
	TriageLink,
} from "@splates/server/governor";
import {
	DEFAULT_MEMORY_GUARDRAILS,
	MEMORY_GUARDRAIL_BOUNDS,
} from "@splates/server/governor/browser";
import { ChevronDownIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { type JSX, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import { cn } from "#web/lib/utils.ts";
import type { GovernorEnvelope, GovernorScorecard } from "./api";
import type { DetailSheet } from "./resources-controls";
import {
	BAR_ORDER,
	CAPABILITIES,
	CATEGORY_META,
	capabilityStatus,
	formatContaminationRule,
	formatDecisionTime,
	formatSeconds,
	formatTrialSummary,
} from "./resources-format";

const GUARDRAIL_STEP = 0.01;

/**
 * Responsive detail sheet for a capability or the circuit breaker: bottom
 * sheet on phone, right side sheet on desktop. Holds lockout/triage details,
 * memory-pressure guardrails, exclusive benchmark telemetry & verdicts,
 * head-to-head trial scorecard, watchdog verdicts, breaker history, and
 * recent decision log.
 */
export function ResourcesSheet({
	sheet,
	state,
	scorecard,
	decisions,
	events,
	leases = [],
	saving = false,
	onClose,
	onMemoryGuardrails,
	onResetDefaults,
	onUnlock,
	onRunTrialsAgain,
	onToggleTrials,
	onOpenTriage,
	// vet-ignore objects-over-callbacks: a React component's props
}: {
	sheet: DetailSheet | null;
	state: GovernorEnvelope | null;
	scorecard: GovernorScorecard | null;
	decisions: readonly Decision[];
	events: readonly BreakerEvent[];
	leases?: readonly LeaseView[];
	saving?: boolean;
	onClose: () => void;
	onMemoryGuardrails?: (guardrails: Partial<MemoryGuardrails>) => void;
	onResetDefaults?: () => void;
	onUnlock?: (flag: Flag) => void;
	onRunTrialsAgain?: (flag: Flag) => void;
	onToggleTrials?: (paused: boolean) => void;
	onOpenTriage?: (link: TriageLink) => void;
}): JSX.Element {
	const open = sheet !== null;
	return (
		<DialogPrimitive.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) {
					onClose();
				}
			}}
		>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/35 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<DialogPrimitive.Popup className="fixed inset-x-0 bottom-0 z-50 flex max-h-[90dvh] flex-col rounded-t-2xl border-t bg-card text-card-foreground shadow-xl outline-none transition-transform duration-200 ease-out data-ending-style:translate-y-full data-starting-style:translate-y-full md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:w-[440px] md:rounded-none md:border-t-0 md:border-l md:data-ending-style:translate-y-0 md:data-ending-style:translate-x-full md:data-starting-style:translate-y-0 md:data-starting-style:translate-x-full">
					<div
						aria-hidden
						className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-input md:hidden"
					/>
					{sheet?.kind === "capability" && state !== null && (
						<CapabilityContent
							flag={sheet.flag}
							state={state}
							scorecard={scorecard}
							decisions={decisions}
							leases={leases}
							saving={saving}
							onMemoryGuardrails={onMemoryGuardrails}
							onResetDefaults={onResetDefaults}
							onUnlock={onUnlock}
							onRunTrialsAgain={onRunTrialsAgain}
							onToggleTrials={onToggleTrials}
							onOpenTriage={onOpenTriage}
						/>
					)}
					{sheet?.kind === "breaker" && state !== null && (
						<BreakerContent
							state={state}
							scorecard={scorecard}
							decisions={decisions}
							events={events}
							onOpenTriage={onOpenTriage}
						/>
					)}
				</DialogPrimitive.Popup>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}

function CapabilityContent({
	flag,
	state,
	scorecard,
	decisions,
	leases,
	saving,
	onMemoryGuardrails,
	onResetDefaults,
	onUnlock,
	onRunTrialsAgain,
	onToggleTrials,
	onOpenTriage,
}: {
	flag: Flag;
	state: GovernorEnvelope;
	scorecard: GovernorScorecard | null;
	decisions: readonly Decision[];
	leases: readonly LeaseView[];
	saving: boolean;
	onMemoryGuardrails?: (guardrails: Partial<MemoryGuardrails>) => void;
	onResetDefaults?: () => void;
	onUnlock?: (flag: Flag) => void;
	onRunTrialsAgain?: (flag: Flag) => void;
	onToggleTrials?: (paused: boolean) => void;
	onOpenTriage?: (link: TriageLink) => void;
}): JSX.Element {
	const meta = CAPABILITIES.find((each) => each.id === flag) ?? {
		id: flag,
		label: flag,
		description: "",
	};
	const enabled = state.settings.flags[flag];
	const lock = state.settings.lockouts?.[flag];
	const health = state.health ?? null;
	const triage = state.triage?.[0] ?? null;
	const inTrial = Boolean(health?.running && health.flags.includes(flag));
	const status = capabilityStatus(state.settings.mode, enabled, {
		locked: lock,
		inTrial,
	});
	const relevant = decisions
		.filter((each) => each.flag === flag)
		.slice(-20)
		.reverse();
	const shownDecisions =
		relevant.length > 0 ? relevant : decisions.slice(-15).reverse();

	return (
		<>
			<SheetHeader
				title={meta.label}
				badge={lock !== undefined ? "Locked" : status.text}
				badgeTone={
					lock !== undefined ? "destructive" : status.active ? "info" : "muted"
				}
				description={meta.description}
			/>
			<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
				{lock !== undefined && (
					<div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs leading-relaxed">
						<p className="text-foreground">
							<strong>
								{lock.reason === "regressed" ? "Switched back" : "Locked"}{" "}
								{formatDecisionTime(lock.at)}:
							</strong>{" "}
							{lock.detail}.
							{triage !== null && onOpenTriage !== undefined && (
								<>
									{" "}
									<button
										type="button"
										onClick={() => onOpenTriage(triage)}
										className="font-medium text-info hover:underline"
									>
										Open triage
									</button>
								</>
							)}
						</p>
					</div>
				)}

				{flag === "memoryControl" && onMemoryGuardrails !== undefined && (
					<MemoryGuardrailsSection
						memory={state.settings.memory ?? DEFAULT_MEMORY_GUARDRAILS}
						saving={saving}
						onChange={onMemoryGuardrails}
						onReset={onResetDefaults}
					/>
				)}

				{flag === "exclusiveBenchmarks" && (
					<BenchmarksSection leases={leases} />
				)}

				<ScorecardSection
					scorecard={scorecard}
					health={health}
					trips={state.breaker.trips}
					saving={saving}
					onToggleTrials={onToggleTrials}
				/>

				<DecisionList
					title={
						relevant.length > 0 ? "Recent decisions" : "Recent host decisions"
					}
					decisions={shownDecisions}
				/>
			</div>

			{lock !== undefined &&
				(onUnlock !== undefined || onRunTrialsAgain !== undefined) && (
					<div className="flex items-center gap-2 border-t px-4 py-3">
						{onRunTrialsAgain !== undefined && (
							<Button
								variant="outline"
								disabled={saving}
								onClick={() => onRunTrialsAgain(flag)}
								className="h-10 md:h-9"
							>
								Run trials again
							</Button>
						)}
						{onUnlock !== undefined && (
							<Button
								disabled={saving}
								onClick={() => onUnlock(flag)}
								className="h-10 flex-1 md:h-9"
							>
								Unlock
							</Button>
						)}
					</div>
				)}
		</>
	);
}

function MemoryGuardrailsSection({
	memory,
	saving,
	onChange,
	onReset,
}: {
	memory: MemoryGuardrails;
	saving: boolean;
	onChange: (patch: Partial<MemoryGuardrails>) => void;
	onReset?: () => void;
}): JSX.Element {
	const changed =
		Math.abs(memory.watchAvailable - DEFAULT_MEMORY_GUARDRAILS.watchAvailable) >
			0.001 ||
		Math.abs(
			memory.constrainedAvailable -
				DEFAULT_MEMORY_GUARDRAILS.constrainedAvailable,
		) > 0.001 ||
		Math.abs(
			memory.criticalAvailable - DEFAULT_MEMORY_GUARDRAILS.criticalAvailable,
		) > 0.001;

	const rows: {
		key: keyof MemoryGuardrails;
		label: string;
		hint: string;
		value: number;
		min: number;
		max: number;
	}[] = [
		{
			key: "watchAvailable",
			label: "Watch below",
			hint: "Tracks trend & biggest growers",
			value: memory.watchAvailable,
			min: Math.max(
				MEMORY_GUARDRAIL_BOUNDS.watchAvailable.min,
				memory.constrainedAvailable + GUARDRAIL_STEP,
			),
			max: MEMORY_GUARDRAIL_BOUNDS.watchAvailable.max,
		},
		{
			key: "constrainedAvailable",
			label: "Constrained below",
			hint: "Pauses admission & drains safely",
			value: memory.constrainedAvailable,
			min: Math.max(
				MEMORY_GUARDRAIL_BOUNDS.constrainedAvailable.min,
				memory.criticalAvailable + GUARDRAIL_STEP,
			),
			max: Math.min(
				MEMORY_GUARDRAIL_BOUNDS.constrainedAvailable.max,
				memory.watchAvailable - GUARDRAIL_STEP,
			),
		},
		{
			key: "criticalAvailable",
			label: "Critical below",
			hint: "Reclaims ownerless leftovers",
			value: memory.criticalAvailable,
			min: MEMORY_GUARDRAIL_BOUNDS.criticalAvailable.min,
			max: Math.min(
				MEMORY_GUARDRAIL_BOUNDS.criticalAvailable.max,
				memory.constrainedAvailable - GUARDRAIL_STEP,
			),
		},
	];

	const step = (
		key: keyof MemoryGuardrails,
		current: number,
		delta: number,
		min: number,
		max: number,
	) => {
		const next = Math.round((current + delta) * 100) / 100;
		const clamped = Math.min(max, Math.max(min, next));
		if (Math.abs(clamped - current) > 0.001) {
			onChange({ [key]: clamped });
		}
	};

	return (
		<div>
			<div className="mb-2 flex items-center justify-between gap-2">
				<h3 className="font-semibold text-[11.5px] text-muted-foreground uppercase tracking-wide">
					Memory-pressure guardrails
				</h3>
				{changed && onReset !== undefined && (
					<button
						type="button"
						disabled={saving}
						onClick={onReset}
						className="font-medium text-info text-xs hover:underline disabled:opacity-50"
					>
						Reset defaults
					</button>
				)}
			</div>
			<div className="divide-y overflow-hidden rounded-xl border text-xs tabular-nums">
				{rows.map((row) => {
					const pct = Math.round(row.value * 100);
					const canDec = row.value > row.min + 0.001;
					const canInc = row.value < row.max - 0.001;
					return (
						<div
							key={row.key}
							className="flex items-center justify-between gap-3 px-3 py-2"
						>
							<div className="min-w-0">
								<div className="font-medium text-foreground">{row.label}</div>
								<div className="text-[11px] text-muted-foreground">
									{row.hint}
								</div>
							</div>
							<div className="inline-flex shrink-0 items-center overflow-hidden rounded-md border bg-card">
								<button
									type="button"
									aria-label={`Decrease ${row.label}`}
									disabled={saving || !canDec}
									onClick={() =>
										step(row.key, row.value, -GUARDRAIL_STEP, row.min, row.max)
									}
									className="px-2 py-0.5 font-medium text-foreground hover:bg-muted disabled:opacity-40"
								>
									−
								</button>
								<span className="border-x px-2 py-0.5 font-medium text-foreground">
									{pct}%
								</span>
								<button
									type="button"
									aria-label={`Increase ${row.label}`}
									disabled={saving || !canInc}
									onClick={() =>
										step(row.key, row.value, GUARDRAIL_STEP, row.min, row.max)
									}
									className="px-2 py-0.5 font-medium text-foreground hover:bg-muted disabled:opacity-40"
								>
									+
								</button>
							</div>
						</div>
					);
				})}
			</div>
		</div>
	);
}

function BenchmarksSection({
	leases,
}: {
	leases: readonly LeaseView[];
}): JSX.Element {
	const active = leases.filter(
		(each) =>
			each.state === "running" ||
			each.state === "draining" ||
			each.state === "queued",
	);
	const recent = leases
		.filter(
			(each) =>
				each.state === "released" ||
				each.state === "inconclusive" ||
				each.state === "cancelled",
		)
		.slice()
		.reverse();

	return (
		<div className="space-y-3">
			<h3 className="font-semibold text-[11.5px] text-muted-foreground uppercase tracking-wide">
				Exclusive benchmarks
			</h3>
			{active.length === 0 && recent.length === 0 ? (
				<p className="rounded-xl border px-3 py-2.5 text-muted-foreground text-xs">
					No benchmark leases recorded yet. Run a benchmark with{" "}
					<code className="font-mono">splates exclusive -- &lt;cmd&gt;</code>.
				</p>
			) : (
				<>
					{active.map((lease) => {
						const sample = lease.latestSample;
						const tainted =
							lease.reasons.length > 0 ||
							lease.runs.some((run) => run.verdict.verdict !== "clean");
						return (
							<div
								key={lease.id}
								className="space-y-2.5 rounded-xl border border-purple-500/30 bg-purple-500/6 p-3 text-xs"
							>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex items-center gap-2">
										<span className="rounded-full border border-purple-500/30 bg-purple-500/15 px-2 py-0.5 font-semibold text-[11px] text-purple-700 capitalize dark:text-purple-300">
											{lease.state}
										</span>
										<strong className="font-medium text-foreground">
											{lease.label}
										</strong>
									</div>
									<VerdictPill verdict={tainted ? "inconclusive" : "clean"} />
								</div>
								<p className="text-muted-foreground">{lease.why}</p>
								{sample !== null && sample !== undefined && (
									<div className="grid grid-cols-2 gap-2 tabular-nums">
										<TelemetryMetric
											label="Other CPU"
											value={`${(sample.other * 100).toFixed(1)}%`}
											warn={sample.other > 0.1}
										/>
										<TelemetryMetric
											label="P-core share"
											value={
												sample.performance === null || sample.cpu <= 0
													? "-"
													: `${Math.round(Math.min(1, sample.performance / sample.cpu) * 100)}%`
											}
											warn={
												sample.performance !== null &&
												sample.cpu > 0 &&
												sample.performance / sample.cpu < 0.9
											}
										/>
										<TelemetryMetric
											label="Pressure / swap"
											value={`${sample.pressure ?? "normal"} · ${sample.swapouts !== null && sample.swapouts > 0 ? `${sample.swapouts.toFixed(1)}/s` : "0"}`}
											warn={
												sample.pressure === "warn" ||
												sample.pressure === "critical" ||
												(sample.swapouts !== null && sample.swapouts > 0)
											}
										/>
										<TelemetryMetric
											label="Power / thermal"
											value={`${sample.battery === false ? "AC" : sample.battery === true ? "Battery" : "Unknown"} · ${sample.thermal === true ? "Warning" : sample.thermal === false ? "Nominal" : "Unknown"}`}
											warn={sample.battery === true || sample.thermal === true}
										/>
									</div>
								)}
								{lease.reasons.length > 0 && (
									<p className="text-amber-700 dark:text-amber-400">
										Contamination:{" "}
										{lease.reasons
											.map((each) => formatContaminationRule(each.rule))
											.join("; ")}
									</p>
								)}
							</div>
						);
					})}

					{recent.length > 0 && (
						<div className="divide-y overflow-hidden rounded-xl border text-xs">
							{recent.map((lease) => {
								const firstRule =
									lease.reasons[0]?.rule ??
									lease.runs.find((run) => run.verdict.verdict !== "clean")
										?.verdict.reasons[0]?.rule ??
									null;
								return (
									<div key={lease.id} className="space-y-1 px-3 py-2.5">
										<div className="flex items-center justify-between gap-2">
											<span className="font-medium text-foreground">
												{lease.label}
											</span>
											<VerdictPill verdict={lease.verdict ?? "inconclusive"} />
										</div>
										<div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
											<span>
												{lease.runs.length}{" "}
												{lease.runs.length === 1 ? "run" : "runs"}
												{lease.comparison !== null &&
												lease.comparison.medianRatio !== null
													? ` · median ${lease.comparison.medianRatio > 0 ? "+" : ""}${Math.round(lease.comparison.medianRatio * 100)}% (${lease.comparison.cleanPairs} clean pairs)`
													: ""}
											</span>
											{lease.endedAt !== null && (
												<span>{formatDecisionTime(lease.endedAt)}</span>
											)}
										</div>
										{lease.verdict !== "clean" && firstRule !== null && (
											<p className="text-[11px] text-amber-700 dark:text-amber-400">
												{formatContaminationRule(firstRule)}
											</p>
										)}
									</div>
								);
							})}
						</div>
					)}
				</>
			)}
		</div>
	);
}

function TelemetryMetric({
	label,
	value,
	warn,
}: {
	label: string;
	value: string;
	warn: boolean;
}): JSX.Element {
	return (
		<Card className="gap-0 rounded-lg px-2.5 py-1.5 shadow-none">
			<div className="text-[10.5px] text-muted-foreground">{label}</div>
			<div
				className={cn(
					"mt-0.5 font-medium text-xs capitalize",
					warn ? "text-amber-700 dark:text-amber-400" : "text-foreground",
				)}
			>
				{value}
			</div>
		</Card>
	);
}

function VerdictPill({
	verdict,
}: {
	verdict: "clean" | "inconclusive";
}): JSX.Element {
	return (
		<span
			className={cn(
				"shrink-0 rounded-full border px-2 py-0.5 font-medium text-[11px] capitalize",
				verdict === "clean"
					? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
					: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-400",
			)}
		>
			{verdict}
		</span>
	);
}

function BreakerContent({
	state,
	scorecard,
	decisions,
	events,
	onOpenTriage,
}: {
	state: GovernorEnvelope;
	scorecard: GovernorScorecard | null;
	decisions: readonly Decision[];
	events: readonly BreakerEvent[];
	onOpenTriage?: (link: TriageLink) => void;
}): JSX.Element {
	const tripped = state.breaker.tripped;
	const watchdogs = scorecard?.watchdogs ?? [];
	const recentEvents = [...events].reverse();
	const recentDecisions = decisions.slice(-20).reverse();
	const triage = state.triage?.[0] ?? null;

	return (
		<>
			<SheetHeader
				title="Circuit breaker"
				badge={tripped ? "Tripped" : "Closed"}
				badgeTone={tripped ? "destructive" : "success"}
				description="Falls back to observe, restores every priority, and releases all holds if the governor stalls, errors, or regresses."
			/>
			<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
				{tripped && state.breaker.last !== null && (
					<div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-destructive text-xs leading-relaxed">
						<strong>Tripped:</strong> {state.breaker.last.reason}
						{triage !== null && onOpenTriage !== undefined && (
							<>
								{" "}
								<button
									type="button"
									onClick={() => onOpenTriage(triage)}
									className="font-medium text-info underline"
								>
									Open triage
								</button>
							</>
						)}
					</div>
				)}
				{watchdogs.length > 0 && (
					<div>
						<h3 className="mb-2 font-semibold text-[11.5px] text-muted-foreground uppercase tracking-wide">
							Watchdogs
						</h3>
						<div className="divide-y overflow-hidden rounded-xl border">
							{watchdogs.map((each) => (
								<div
									key={each.name}
									className="flex items-start justify-between gap-3 px-3 py-2 text-xs"
								>
									<div className="min-w-0">
										<div className="font-medium text-foreground">
											{each.name}
										</div>
										<div className="text-muted-foreground">{each.detail}</div>
									</div>
									<span
										className={cn(
											"shrink-0 rounded-full border px-2 py-0.5 font-medium text-[11px] capitalize",
											each.state === "fired"
												? "border-destructive/30 bg-destructive/10 text-destructive"
												: each.state === "ok"
													? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
													: "border-border bg-muted text-muted-foreground",
										)}
									>
										{each.state === "ok" ? "OK" : each.state}
									</span>
								</div>
							))}
						</div>
					</div>
				)}
				<div>
					<h3 className="mb-2 font-semibold text-[11.5px] text-muted-foreground uppercase tracking-wide">
						Trip history
					</h3>
					{recentEvents.length === 0 ? (
						<p className="rounded-xl border px-3 py-2.5 text-muted-foreground text-xs">
							No breaker trips recorded.
						</p>
					) : (
						<div className="divide-y overflow-hidden rounded-xl border text-xs">
							{recentEvents.map((event) => (
								<div key={event.at} className="space-y-0.5 px-3 py-2">
									<div className="flex items-center justify-between gap-2">
										<span className="font-medium text-destructive">
											{event.trigger}
										</span>
										<span className="text-muted-foreground tabular-nums">
											{formatDecisionTime(event.at)}
										</span>
									</div>
									<p className="text-foreground">{event.reason}</p>
									<p className="text-muted-foreground">
										Restored {event.restored} · released {event.released}
										{event.verifyFailures > 0
											? ` · ${event.verifyFailures} unverified`
											: ""}
									</p>
								</div>
							))}
						</div>
					)}
				</div>
				<DecisionList title="Recent decisions" decisions={recentDecisions} />
			</div>
		</>
	);
}

function SheetHeader({
	title,
	badge,
	badgeTone,
	description,
}: {
	title: string;
	badge: string;
	badgeTone: "info" | "muted" | "destructive" | "success";
	description: string;
}): JSX.Element {
	return (
		<div className="flex items-start gap-3 border-b px-4 pt-3.5 pb-3">
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-2">
					<DialogPrimitive.Title className="font-semibold text-base">
						{title}
					</DialogPrimitive.Title>
					<span
						className={cn(
							"rounded-full border px-2 py-0.5 font-medium text-[11px]",
							badgeTone === "info" && "border-info/30 bg-info/10 text-info",
							badgeTone === "muted" &&
								"border-border bg-muted text-muted-foreground",
							badgeTone === "destructive" &&
								"border-destructive/30 bg-destructive/10 text-destructive",
							badgeTone === "success" &&
								"border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
						)}
					>
						{badge}
					</span>
				</div>
				<DialogPrimitive.Description className="mt-1 text-muted-foreground text-xs leading-relaxed">
					{description}
				</DialogPrimitive.Description>
			</div>
			<DialogPrimitive.Close
				aria-label="Close"
				className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
			>
				<XIcon className="size-4" />
			</DialogPrimitive.Close>
		</div>
	);
}

function ScorecardSection({
	scorecard,
	health,
	trips,
	saving,
	onToggleTrials,
}: {
	scorecard: GovernorScorecard | null;
	health: HealthState | null;
	trips: number;
	saving: boolean;
	onToggleTrials?: (paused: boolean) => void;
}): JSX.Element {
	const [showWindows, setShowWindows] = useState(false);
	const gov = scorecard?.governor;
	const leg = scorecard?.legacy;
	const deltas = scorecard?.deltas;
	const matched = health?.pairs.matched ?? 0;
	const trial = formatTrialSummary(health);
	const verdictCall = health?.verdict?.call ?? null;
	const verdictLabel =
		verdictCall === "regressed"
			? "Regressed"
			: verdictCall === "not-worse"
				? "Not worse"
				: "Too early to call";

	const rows = [
		{
			label: "Merges per hour",
			on: gov?.mergesPerHour == null ? "-" : gov.mergesPerHour.toFixed(1),
			off: leg?.mergesPerHour == null ? "-" : leg.mergesPerHour.toFixed(1),
			delta: formatDelta(deltas?.mergesPerHour ?? null, true),
		},
		{
			label: "CPU wait per merge",
			on:
				gov?.cpuWaitSecondsPerMerge == null
					? "-"
					: formatSeconds(gov.cpuWaitSecondsPerMerge),
			off:
				leg?.cpuWaitSecondsPerMerge == null
					? "-"
					: formatSeconds(leg.cpuWaitSecondsPerMerge),
			delta: formatDelta(deltas?.cpuWaitSecondsPerMerge ?? null, false),
		},
		{
			label: "Page loop lag, p99",
			on: gov?.lagP99Ms == null ? "-" : `${Math.round(gov.lagP99Ms)} ms`,
			off: leg?.lagP99Ms == null ? "-" : `${Math.round(leg.lagP99Ms)} ms`,
			delta: formatDelta(deltas?.lagP99 ?? null, false),
		},
		{
			label: "Merge check median",
			on:
				gov?.mergeCheck.medianMs == null
					? "-"
					: formatSeconds(gov.mergeCheck.medianMs / 1000),
			off:
				leg?.mergeCheck.medianMs == null
					? "-"
					: formatSeconds(leg.mergeCheck.medianMs / 1000),
			delta: formatDelta(deltas?.mergeCheckMedian ?? null, false),
		},
		{
			label: "Starved per hour",
			on: gov?.starvedPerHour == null ? "-" : gov.starvedPerHour.toFixed(1),
			off: leg?.starvedPerHour == null ? "-" : leg.starvedPerHour.toFixed(1),
			delta: formatDelta(deltas?.starvedPerHour ?? null, false),
		},
		{
			label: "Breaker trips",
			on: trips > 0 ? String(trips) : "-",
			off: "-",
			delta: { text: "", className: "text-muted-foreground" },
		},
	];

	const categoryShifts =
		gov?.shares !== undefined &&
		leg?.shares !== undefined &&
		gov.windows > 0 &&
		leg.windows > 0
			? BAR_ORDER.filter((id) => id !== "unattributed")
					.map((id) => ({
						meta: CATEGORY_META[id],
						diffPts: Math.round(
							((gov.shares[id] ?? 0) - (leg.shares[id] ?? 0)) * 100,
						),
					}))
					.filter((each) => Math.abs(each.diffPts) >= 1)
			: [];

	const windows = health?.windows ?? [];

	return (
		<div className="space-y-2.5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="font-semibold text-[11.5px] text-muted-foreground uppercase tracking-wide">
					Trial results ·{" "}
					{matched > 0
						? `${matched} matched ${matched === 1 ? "pair" : "pairs"}`
						: `${gov?.windows ?? 0} governor / ${leg?.windows ?? 0} legacy windows`}
				</h3>
				{health !== null && (
					<span
						className={cn(
							"rounded-full border px-2 py-0.5 font-medium text-[10.5px]",
							verdictCall === "regressed" &&
								"border-destructive/30 bg-destructive/10 text-destructive",
							verdictCall === "not-worse" &&
								"border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
							verdictCall === null &&
								"border-border bg-muted text-muted-foreground",
						)}
					>
						{verdictLabel}
					</span>
				)}
			</div>

			{health !== null && (trial.running || trial.paused) && (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs tabular-nums">
					<span className="text-muted-foreground">
						<strong className="font-medium text-foreground">
							{trial.windowLabel}
						</strong>
						{trial.detail}
					</span>
					{onToggleTrials !== undefined && (
						<button
							type="button"
							disabled={saving}
							onClick={() => onToggleTrials(!trial.paused)}
							className="font-medium text-info hover:underline disabled:opacity-50"
						>
							{trial.paused ? "Resume trials" : "Pause trials"}
						</button>
					)}
				</div>
			)}

			<div className="overflow-hidden rounded-xl border">
				<table className="w-full border-collapse text-xs tabular-nums">
					<thead>
						<tr className="border-b bg-muted/30 text-muted-foreground">
							<th className="px-3 py-2 text-left font-medium">Per window</th>
							<th className="px-2.5 py-2 text-right font-medium">On</th>
							<th className="px-2.5 py-2 text-right font-medium">Off</th>
							<th className="px-3 py-2 text-right font-medium">Change</th>
						</tr>
					</thead>
					<tbody className="divide-y">
						{rows.map((row) => (
							<tr key={row.label}>
								<td className="px-3 py-2 text-foreground">{row.label}</td>
								<td className="px-2.5 py-2 text-right">{row.on}</td>
								<td className="px-2.5 py-2 text-right">{row.off}</td>
								<td className={cn("px-3 py-2 text-right", row.delta.className)}>
									{row.delta.text}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>

			{categoryShifts.length > 0 && (
				<div className="space-y-1.5 rounded-xl border bg-muted/20 px-3 py-2 text-xs tabular-nums">
					<div className="font-medium text-[11px] text-muted-foreground">
						Wait-time shift by category (governor vs legacy)
					</div>
					<div className="flex flex-wrap gap-x-3 gap-y-1">
						{categoryShifts.map(({ meta, diffPts }) => (
							<span
								key={meta.id}
								className="inline-flex items-center gap-1 text-[11.5px]"
							>
								<span
									aria-hidden
									className="size-2 rounded-[2px]"
									style={{ backgroundColor: meta.color }}
								/>
								<span>{meta.short}</span>
								<strong
									className={cn(
										"font-medium",
										meta.group === "compute"
											? diffPts < 0
												? "text-emerald-700 dark:text-emerald-400"
												: "text-destructive"
											: "text-muted-foreground",
									)}
								>
									{diffPts > 0 ? `+${diffPts}` : diffPts} pts
								</strong>
							</span>
						))}
					</div>
				</div>
			)}

			{windows.length > 0 && (
				<div>
					<button
						type="button"
						onClick={() => setShowWindows((prev) => !prev)}
						className="inline-flex items-center gap-1 font-medium text-muted-foreground text-xs hover:text-foreground"
					>
						{showWindows ? (
							<ChevronDownIcon className="size-3.5" />
						) : (
							<ChevronRightIcon className="size-3.5" />
						)}
						{windows.length} recorded{" "}
						{windows.length === 1 ? "window" : "windows"}
					</button>
					{showWindows && (
						<div className="mt-2 divide-y overflow-hidden rounded-xl border text-xs tabular-nums">
							{[...windows]
								.reverse()
								.slice(0, 10)
								.map((win: ClosedWindow) => (
									<div
										key={win.id}
										className="flex items-center justify-between gap-2 px-3 py-1.5"
									>
										<div className="min-w-0">
											<span className="font-medium capitalize">{win.arm}</span>{" "}
											<span className="text-muted-foreground">
												· {win.numbers.merges} merges ·{" "}
												{win.numbers.lagP99Ms == null
													? "-"
													: `${Math.round(win.numbers.lagP99Ms)} ms lag`}
											</span>
										</div>
										<span className="shrink-0 text-[11px] text-muted-foreground">
											{win.pairedWith !== null ? "paired" : "unmatched"}
										</span>
									</div>
								))}
						</div>
					)}
				</div>
			)}
		</div>
	);
}

function formatDelta(
	value: number | null,
	higherIsBetter: boolean,
): { text: string; className: string } {
	if (value === null) {
		return { text: "-", className: "text-muted-foreground" };
	}
	const pct = Math.round(value * 100);
	if (Math.abs(pct) < 2) {
		return { text: "same", className: "text-muted-foreground" };
	}
	const good = higherIsBetter ? pct > 0 : pct < 0;
	return {
		text: `${pct > 0 ? "+" : ""}${pct}%`,
		className: good
			? "text-emerald-700 dark:text-emerald-400"
			: "text-destructive",
	};
}

function DecisionList({
	title,
	decisions,
}: {
	title: string;
	decisions: readonly Decision[];
}): JSX.Element {
	return (
		<div>
			<h3 className="mb-2 font-semibold text-[11.5px] text-muted-foreground uppercase tracking-wide">
				{title}
			</h3>
			{decisions.length === 0 ? (
				<p className="rounded-xl border px-3 py-2.5 text-muted-foreground text-xs">
					No decisions logged yet. Switch to Simulate or Active to record
					scheduling decisions.
				</p>
			) : (
				<div className="divide-y overflow-hidden rounded-xl border text-xs">
					{decisions.map((decision) => (
						<div
							key={`${decision.at}-${decision.kind}-${decision.workload ?? ""}-${decision.reason}`}
							className="flex items-start gap-2.5 px-3 py-2"
						>
							<span className="w-12 shrink-0 text-muted-foreground tabular-nums">
								{formatDecisionTime(decision.at)}
							</span>
							<div className="min-w-0 flex-1">
								<div className="text-foreground">{decision.reason}</div>
								<div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
									<span className="capitalize">{decision.outcome}</span>
									<span>·</span>
									<span>{Math.round(decision.cpu * 100)}% CPU</span>
								</div>
							</div>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
