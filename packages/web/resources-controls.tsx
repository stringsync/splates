import type { Flag, Lockout, Mode, TriageLink } from "@splates/server/governor";
import {
	MODES,
	OVERRIDE_MINUTES,
	TARGET_RANGE,
} from "@splates/server/governor/browser";
import { ChevronDownIcon, PauseIcon, PlayIcon } from "lucide-react";
import { type JSX, useRef } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { Switch } from "#web/components/ui/switch.tsx";
import { cn } from "#web/lib/utils.ts";
import type { GovernorEnvelope } from "./api";
import { PageSection } from "./page-section";
import {
	CAPABILITIES,
	capabilityStatus,
	formatMemoryGuardrails,
	formatTimeLeft,
	formatTrialSummary,
	MODE_LABELS,
} from "./resources-format";

export type DetailSheet =
	| { kind: "capability"; flag: Flag }
	| { kind: "breaker" };

const TARGET_STEP = 0.05;
const DEFAULT_TARGET = 0.85;

/**
 * Controls section for the Resources page: lockout/regression alert banner,
 * mode segmented switch with temporary Pause override, five capability
 * switches with trial and lockout states, interactive CPU target stepper
 * (60–95% with reset), alternating trial pause/resume, and breaker link.
 */
export function ControlsSection({
	state,
	activeLeaseCount = 0,
	saving,
	error,
	onMode,
	onFlag,
	onTarget,
	onResetDefaults,
	onPauseOverride,
	onClearPause,
	onToggleTrials,
	onOpenSheet,
	onOpenTriage,
	// vet-ignore objects-over-callbacks: a React component's props
}: {
	state: GovernorEnvelope;
	activeLeaseCount?: number;
	saving: boolean;
	error: string | null;
	onMode: (mode: Mode) => void;
	onFlag: (flag: Flag, enabled: boolean) => void;
	onTarget: (target: number) => void;
	onResetDefaults: () => void;
	onPauseOverride: (minutes: number) => void;
	onClearPause: () => void;
	onToggleTrials: (paused: boolean) => void;
	onOpenSheet: (sheet: DetailSheet) => void;
	onOpenTriage?: (link: TriageLink) => void;
}): JSX.Element {
	const { mode, flags, target, lockouts } = state.settings;
	const tripped = state.breaker.tripped;
	const health = state.health ?? null;
	const triage = state.triage?.[0] ?? null;
	const pauseUntil = state.overrides?.pauseUntil ?? null;
	const trialFlags = new Set(health?.running ? health.flags : []);
	const lockedEntries = (
		Object.entries(lockouts ?? {}) as [Flag, Lockout | undefined][]
	).filter((entry): entry is [Flag, Lockout] => entry[1] !== undefined);
	const trial = formatTrialSummary(health);
	const targetPct = Math.round(target * 100);
	const canLowerTarget = target > TARGET_RANGE.min + 0.001;
	const canRaiseTarget = target < TARGET_RANGE.max - 0.001;
	const targetChanged = Math.abs(target - DEFAULT_TARGET) > 0.001;
	const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	const stepTarget = (delta: number) => {
		const next = Math.round((target + delta) * 100) / 100;
		const clamped = Math.min(
			TARGET_RANGE.max,
			Math.max(TARGET_RANGE.min, next),
		);
		if (Math.abs(clamped - target) > 0.001) {
			onTarget(clamped);
		}
	};

	const clearLongPress = () => {
		if (holdTimer.current !== null) {
			clearTimeout(holdTimer.current);
			holdTimer.current = null;
		}
	};

	const startLongPress = () => {
		clearLongPress();
		if (!targetChanged || saving) {
			return;
		}
		holdTimer.current = setTimeout(() => {
			holdTimer.current = null;
			onTarget(DEFAULT_TARGET);
		}, 550);
	};

	return (
		<div className="flex min-w-0 flex-col gap-4">
			{lockedEntries.length > 0 && (
				<LockoutBanner
					locked={lockedEntries}
					triage={triage}
					onOpenSheet={onOpenSheet}
					onOpenTriage={onOpenTriage}
				/>
			)}

			<PageSection title="Controls">
				<Card className="gap-0 py-0">
					<div className="flex flex-wrap items-center gap-3 px-4 py-3">
						<span className="font-medium text-sm">Governor</span>
						<fieldset
							aria-label="Governor mode"
							className="grid min-w-0 basis-full grid-cols-4 rounded-lg border-0 bg-muted p-0.5 md:max-w-md md:flex-1 md:basis-auto"
						>
							{MODES.map((each) => {
								const selected = mode === each;
								return (
									<button
										key={each}
										type="button"
										aria-pressed={selected}
										disabled={saving}
										onClick={() => {
											if (!selected) {
												onMode(each);
											}
										}}
										className={cn(
											"rounded-md px-2.5 py-1.5 font-medium text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
											selected
												? "bg-card text-foreground shadow-xs"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										{MODE_LABELS[each]}
									</button>
								);
							})}
						</fieldset>

						<div className="ml-auto flex flex-wrap items-center gap-2">
							{pauseUntil !== null ? (
								<div className="flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/10 py-0.5 pr-1.5 pl-2.5 text-amber-700 text-xs dark:text-amber-400">
									<span className="font-medium tabular-nums">
										Paused · {formatTimeLeft(pauseUntil)}
									</span>
									<Button
										size="xs"
										variant="ghost"
										disabled={saving}
										onClick={onClearPause}
										className="h-5 rounded-full px-2 text-amber-800 hover:bg-amber-500/20 dark:text-amber-300"
									>
										Resume
									</Button>
								</div>
							) : mode === "active" ? (
								<DropdownMenu>
									<DropdownMenuTrigger
										render={
											<Button
												size="xs"
												variant="outline"
												disabled={saving}
												aria-label="Pause governance"
											/>
										}
									>
										<PauseIcon aria-hidden className="size-3" />
										Pause
										<ChevronDownIcon aria-hidden className="size-3" />
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" className="w-40">
										{OVERRIDE_MINUTES.map((mins) => (
											<DropdownMenuItem
												key={mins}
												onClick={() => onPauseOverride(mins)}
											>
												Pause for {formatOverrideDuration(mins)}
											</DropdownMenuItem>
										))}
									</DropdownMenuContent>
								</DropdownMenu>
							) : mode === "off" ? (
								<span className="text-muted-foreground text-xs">
									Legacy behavior · no governor ticks
								</span>
							) : null}
						</div>
					</div>

					<div className="grid grid-cols-1 divide-y border-t md:grid-cols-5 md:divide-x md:divide-y-0">
						{CAPABILITIES.map((cap) => {
							const enabled = flags[cap.id];
							const lock = lockouts?.[cap.id];
							const inTrial = trialFlags.has(cap.id);
							const extra =
								cap.id === "memoryControl" && state.settings.memory
									? formatMemoryGuardrails(state.settings.memory)
									: cap.id === "exclusiveBenchmarks" && activeLeaseCount > 0
										? `${activeLeaseCount} running`
										: null;
							const status = capabilityStatus(mode, enabled, {
								locked: lock,
								inTrial,
								extra,
							});
							return (
								<div
									key={cap.id}
									className="flex items-center justify-between gap-2 px-4 py-2.5 md:flex-col md:items-stretch md:justify-between md:gap-1.5 md:px-3"
								>
									<div className="flex min-w-0 flex-1 items-center justify-between gap-2">
										<div className="min-w-0 flex-1">
											<button
												type="button"
												onClick={() =>
													onOpenSheet({ kind: "capability", flag: cap.id })
												}
												className="block max-w-full truncate text-left font-medium text-[13px] hover:underline focus-visible:underline focus-visible:outline-none"
											>
												{cap.label}
											</button>
											{(lock !== undefined || inTrial) && (
												<span
													className={cn(
														"block text-[11px] md:hidden",
														status.tone === "locked"
															? "text-destructive"
															: "text-info",
													)}
												>
													{status.text}
												</span>
											)}
										</div>
										{lock !== undefined ? (
											<button
												type="button"
												onClick={() =>
													onOpenSheet({ kind: "capability", flag: cap.id })
												}
												className="shrink-0 rounded-full border border-destructive/35 bg-destructive/10 px-2 py-0.5 font-medium text-[11px] text-destructive hover:bg-destructive/15"
											>
												Locked
											</button>
										) : (
											<Switch
												aria-label={cap.label}
												checked={enabled}
												disabled={saving}
												onCheckedChange={(checked) => onFlag(cap.id, checked)}
											/>
										)}
									</div>
									<button
										type="button"
										onClick={() =>
											onOpenSheet({ kind: "capability", flag: cap.id })
										}
										className={cn(
											"hidden text-left text-[11.5px] hover:underline md:block",
											status.tone === "locked" && "text-destructive",
											(status.tone === "trial" || status.tone === "active") &&
												"text-info",
											status.tone === "muted" && "text-muted-foreground",
										)}
									>
										{status.text}
									</button>
								</div>
							);
						})}
					</div>

					<div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t bg-muted/30 px-4 py-2.5 text-muted-foreground text-xs tabular-nums">
						<div className="inline-flex items-center gap-1.5">
							<span>Target</span>
							<div className="inline-flex items-center overflow-hidden rounded-md border bg-card">
								<button
									type="button"
									aria-label="Decrease CPU target"
									disabled={saving || !canLowerTarget}
									onClick={() => stepTarget(-TARGET_STEP)}
									className="px-2 py-0.5 font-medium text-foreground hover:bg-muted disabled:opacity-40"
								>
									−
								</button>
								<span
									title="Long-press to reset to 85%"
									onPointerDown={startLongPress}
									onPointerUp={clearLongPress}
									onPointerLeave={clearLongPress}
									onPointerCancel={clearLongPress}
									className="select-none border-x px-2 py-0.5 font-medium text-foreground"
								>
									{targetPct}%
								</span>
								<button
									type="button"
									aria-label="Increase CPU target"
									disabled={saving || !canRaiseTarget}
									onClick={() => stepTarget(TARGET_STEP)}
									className="px-2 py-0.5 font-medium text-foreground hover:bg-muted disabled:opacity-40"
								>
									+
								</button>
							</div>
							{targetChanged && (
								<button
									type="button"
									disabled={saving}
									onClick={onResetDefaults}
									className="font-medium text-info hover:underline disabled:opacity-50"
								>
									Reset
								</button>
							)}
						</div>

						{health !== null && (
							<div className="inline-flex flex-wrap items-center gap-1.5">
								<span>
									Trial:{" "}
									<strong className="font-medium text-foreground">
										{trial.windowLabel}
									</strong>
									{trial.detail}
								</span>
								{(trial.running || trial.paused) && (
									<button
										type="button"
										disabled={saving}
										onClick={() => onToggleTrials(!trial.paused)}
										className="inline-flex items-center gap-1 font-medium text-info hover:underline disabled:opacity-50"
									>
										{trial.paused ? (
											<>
												<PlayIcon aria-hidden className="size-3" />
												Resume
											</>
										) : (
											"Pause"
										)}
									</button>
								)}
							</div>
						)}

						<button
							type="button"
							onClick={() => onOpenSheet({ kind: "breaker" })}
							className="inline-flex items-center gap-1.5 hover:underline focus-visible:underline focus-visible:outline-none"
						>
							<span>Breaker</span>
							<strong
								className={cn(
									"font-medium",
									tripped ? "text-destructive" : "text-foreground",
								)}
							>
								{tripped ? "tripped" : "closed"}
							</strong>
							{state.breaker.trips > 0 && (
								<span className="text-muted-foreground">
									({state.breaker.trips}{" "}
									{state.breaker.trips === 1 ? "trip" : "trips"})
								</span>
							)}
						</button>

						{error !== null && (
							<span role="alert" className="text-destructive">
								{error}
							</span>
						)}
					</div>
				</Card>
			</PageSection>
		</div>
	);
}

function LockoutBanner({
	locked,
	triage,
	onOpenSheet,
	onOpenTriage,
}: {
	locked: [Flag, Lockout][];
	triage: TriageLink | null;
	onOpenSheet: (sheet: DetailSheet) => void;
	onOpenTriage?: (link: TriageLink) => void;
}): JSX.Element {
	const [firstFlag, firstLock] = locked[0] as [Flag, Lockout];
	const names = locked
		.map(
			([flag]) => CAPABILITIES.find((each) => each.id === flag)?.label ?? flag,
		)
		.join(", ");
	return (
		<div
			role="alert"
			className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-destructive/30 bg-destructive/8 px-4 py-2.5 text-xs"
		>
			<div className="min-w-[200px] flex-1 leading-relaxed">
				<strong className="font-semibold text-destructive">
					{names} locked
				</strong>{" "}
				<span className="text-foreground">· {firstLock.detail}</span>
			</div>
			<div className="flex shrink-0 items-center gap-2.5">
				{triage !== null && onOpenTriage !== undefined && (
					<button
						type="button"
						onClick={() => onOpenTriage(triage)}
						className="font-medium text-info hover:underline"
					>
						Open triage
					</button>
				)}
				<Button
					size="xs"
					variant="outline"
					onClick={() => onOpenSheet({ kind: "capability", flag: firstFlag })}
				>
					Review &amp; unlock
				</Button>
			</div>
		</div>
	);
}

export function formatOverrideDuration(minutes: number): string {
	return minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`;
}
