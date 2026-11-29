import type { GovernorWorkloads, LeaseView } from "@splates/server/governor";
import type { JSX } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import { cn } from "#web/lib/utils.ts";
import type { GovernorEnvelope, TelemetrySample } from "./api";
import { PageSection } from "./page-section";
import type { DetailSheet } from "./resources-controls";
import { formatBytes, formatPercent, formatSeconds } from "./resources-format";

type CoreKind = "protected" | "normal" | "background" | "other";

const CORE_COLORS: Record<CoreKind, string> = {
	protected: "bg-emerald-600/85 dark:bg-emerald-500/85",
	normal: "bg-sky-600/85 dark:bg-sky-500/85",
	background: "bg-slate-400/90 dark:bg-slate-500/85",
	other: "bg-zinc-300 dark:bg-zinc-600",
};

/**
 * Live host telemetry section: per-core map colored by workload class,
 * sustained CPU vs 85% target headroom, memory pressure/compressed/swap/
 * reclaimable breakdown, held starts, and recent CPU/memory history chart.
 */
export function ThisMacNowSection({
	state,
	samples,
	workloads,
	leases = [],
	saving = false,
	onAdmitNow,
	onStopWorkload,
	onOpenSheet,
	// vet-ignore objects-over-callbacks: a React component's props
}: {
	state: GovernorEnvelope;
	samples: readonly TelemetrySample[];
	workloads: GovernorWorkloads | null;
	leases?: readonly LeaseView[];
	saving?: boolean;
	onAdmitNow?: (id: string) => void;
	onStopWorkload?: (id: string) => void;
	onOpenSheet?: (sheet: DetailSheet) => void;
}): JSX.Element {
	const latest = samples.at(-1) ?? null;
	const cores = latest?.cores ?? [];
	const target = state.settings.target;
	const headroom = Math.max(0, Math.round((1 - target) * 100));
	const cpuShare = state.cpu.smoothed ?? latest?.smoothed ?? 0;
	const overForSecs = state.cpu.overFor / 1000;
	const activeLease =
		leases.find(
			(each) =>
				each.state === "running" ||
				each.state === "draining" ||
				each.state === "queued",
		) ?? null;
	const memTight =
		state.memory.state === "constrained" || state.memory.state === "critical";

	const cpuByClass = sumByClass(workloads, "cpu");
	const memByClass = sumByClass(workloads, "memory");
	const coreCells = assignCores(cores, cpuByClass);

	const mem = latest?.memory ?? null;
	const totalMem = mem?.total ?? 0;
	const heldMem = mem?.held ?? 0;
	const pressureLabel =
		mem?.pressure === "critical"
			? "Critical pressure"
			: mem?.pressure === "warn"
				? "Warn pressure"
				: "Normal pressure";
	const swapLabel =
		mem?.swap && mem.swap.used > 0
			? `${formatBytes(mem.swap.used)} swap`
			: "no swap";

	return (
		<PageSection title="This Mac now" aside="each square is a core">
			<Card className="gap-0 py-0">
				<div className="flex flex-col gap-3.5 px-4 py-3.5">
					{/* Core map */}
					{coreCells.length > 0 ? (
						<div className="space-y-2">
							<div className="flex items-center justify-between text-[11.5px] text-muted-foreground tabular-nums">
								<span>Cores · {coreCells.length}</span>
								<span>
									{state.lowered.length > 0
										? `${state.lowered.length} on efficiency cores`
										: "All at default priority"}
								</span>
							</div>
							<div
								role="img"
								aria-label={`CPU core utilization across ${coreCells.length} cores`}
								className={cn(
									"grid gap-1",
									coreCells.length <= 8
										? "grid-cols-8"
										: "grid-cols-8 md:grid-cols-16",
								)}
							>
								{coreCells.map((cell) => (
									<div
										key={cell.index}
										title={`Core ${cell.index + 1}: ${Math.round(cell.share * 100)}%`}
										className="relative aspect-square overflow-hidden rounded-[5px] border bg-muted"
									>
										{cell.share > 0.01 && (
											<span
												aria-hidden
												className={cn(
													"absolute inset-x-0 bottom-0",
													CORE_COLORS[cell.kind],
												)}
												style={{
													height: `${Math.min(100, cell.share * 100)}%`,
												}}
											/>
										)}
									</div>
								))}
							</div>
							<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
								<LegendDot color={CORE_COLORS.protected} label="Protected" />
								<LegendDot color={CORE_COLORS.normal} label="Normal" />
								<LegendDot color={CORE_COLORS.background} label="Background" />
								<LegendDot color={CORE_COLORS.other} label="Other apps" />
								<LegendDot color="border border-border bg-muted" label="Free" />
							</div>
						</div>
					) : (
						<div className="text-muted-foreground text-xs">
							Waiting for host CPU samples…
						</div>
					)}

					{/* CPU vs target bar with 15% headroom visually clear */}
					<div className="space-y-1.5">
						<div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
							<span>
								<strong className="font-semibold text-foreground">
									{formatPercent(cpuShare)}
								</strong>{" "}
								<span className="text-muted-foreground">
									CPU · target {formatPercent(target)} ({headroom}% headroom)
								</span>
							</span>
							{overForSecs >= 1 ? (
								<span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-medium text-[11px] text-amber-700 dark:text-amber-400">
									Over target {formatSeconds(overForSecs)}
								</span>
							) : (
								<span className="text-[11px] text-muted-foreground capitalize">
									{state.cpu.band} band
								</span>
							)}
						</div>
						<div className="relative h-2.5 overflow-hidden rounded-full bg-muted">
							{/* Headroom zone past target */}
							<div
								aria-hidden
								className="absolute inset-y-0 right-0 bg-amber-500/10"
								style={{ width: `${Math.max(0, (1 - target) * 100)}%` }}
							/>
							<div
								className={cn(
									"absolute inset-y-0 left-0 rounded-full",
									cpuShare >= target
										? "bg-amber-500"
										: "bg-sky-600 dark:bg-sky-500",
								)}
								style={{ width: `${Math.min(100, cpuShare * 100)}%` }}
							/>
							<div
								aria-hidden
								title={`Target ${formatPercent(target)}`}
								className="absolute inset-y-0 border-foreground/60 border-l-2 border-dashed"
								style={{ left: `${target * 100}%` }}
							/>
						</div>
					</div>

					{/* Memory bar + pressure/compressed/swap/reclaimable details */}
					{mem !== null && totalMem > 0 && (
						<div className="space-y-1.5">
							<div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted-foreground tabular-nums">
								<span>
									Memory ·{" "}
									<strong className="font-medium text-foreground">
										{formatBytes(heldMem)}
									</strong>{" "}
									of {formatBytes(totalMem)}
								</span>
								<span
									className={cn(
										mem.pressure === "critical" &&
											"font-medium text-destructive",
										mem.pressure === "warn" &&
											"font-medium text-amber-700 dark:text-amber-400",
									)}
								>
									{pressureLabel} · {swapLabel}
								</span>
							</div>
							<div className="flex h-3 gap-0.5 overflow-hidden rounded-[5px] bg-muted">
								<MemSegment
									bytes={memByClass.protected}
									total={totalMem}
									className={CORE_COLORS.protected}
									label="Protected"
								/>
								<MemSegment
									bytes={memByClass.normal}
									total={totalMem}
									className={CORE_COLORS.normal}
									label="Normal"
								/>
								<MemSegment
									bytes={memByClass.background}
									total={totalMem}
									className={CORE_COLORS.background}
									label="Background"
								/>
								<MemSegment
									bytes={Math.max(
										0,
										heldMem -
											memByClass.protected -
											memByClass.normal -
											memByClass.background,
									)}
									total={totalMem}
									className={CORE_COLORS.other}
									label="Other apps"
								/>
							</div>
							<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground tabular-nums">
								<span>
									Available{" "}
									<strong className="font-medium text-foreground">
										{formatBytes(mem.available)}
									</strong>
								</span>
								{mem.compressed !== null && (
									<span>
										Compressed{" "}
										<strong className="font-medium text-foreground">
											{formatBytes(mem.compressed)}
										</strong>
									</span>
								)}
								{mem.purgeable !== null && (
									<span>
										Reclaimable{" "}
										<strong className="font-medium text-foreground">
											{formatBytes(mem.purgeable)}
										</strong>
									</span>
								)}
								{mem.swap !== null && (
									<span>
										Swap{" "}
										<strong className="font-medium text-foreground">
											{formatBytes(mem.swap.used)}
										</strong>
										{latest?.rates && latest.rates.swapouts > 0
											? ` (${latest.rates.swapouts.toFixed(1)}/s out)`
											: ""}
									</span>
								)}
							</div>
						</div>
					)}

					{/* Memory drain / critical reclamation status */}
					{memTight && (
						<div
							role="status"
							className={cn(
								"space-y-2 rounded-lg border px-3 py-2.5 text-xs",
								state.memory.state === "critical"
									? "border-destructive/35 bg-destructive/8"
									: "border-amber-500/35 bg-amber-500/8",
							)}
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span
									className={cn(
										"font-semibold",
										state.memory.state === "critical"
											? "text-destructive"
											: "text-amber-700 dark:text-amber-400",
									)}
								>
									Memory {state.memory.state}
									{state.memory.draining
										? " · admission paused, draining safely"
										: ""}
								</span>
								{state.memory.since !== null && (
									<span className="text-muted-foreground tabular-nums">
										for{" "}
										{formatSeconds((Date.now() - state.memory.since) / 1000)}
									</span>
								)}
							</div>
							{state.memory.why !== null && (
								<p className="text-muted-foreground">{state.memory.why}</p>
							)}
							{(state.memory.reclaimed?.length ?? 0) > 0 && (
								<p className="text-muted-foreground">
									Reclaimed leftovers: {state.memory.reclaimed.join(", ")}
								</p>
							)}
							{state.memory.state === "critical" &&
								(state.memory.offered?.length ?? 0) > 0 && (
									<div className="flex flex-wrap items-center gap-2 pt-0.5">
										<span className="text-muted-foreground">
											Free memory by stopping:
										</span>
										{state.memory.offered.map((item) => (
											<span
												key={item.id}
												className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-0.5 text-[11.5px]"
											>
												<span className="font-medium text-foreground">
													{item.label}
												</span>
												<span className="text-muted-foreground">
													({formatBytes(item.memory)})
												</span>
												{onStopWorkload !== undefined && (
													<button
														type="button"
														disabled={saving}
														onClick={() => onStopWorkload(item.id)}
														className="font-medium text-destructive hover:underline disabled:opacity-50"
													>
														Stop
													</button>
												)}
											</span>
										))}
									</div>
								)}
						</div>
					)}

					{/* Held starts summary */}
					{state.held.length > 0 && (
						<div className="flex flex-wrap items-center gap-1.5 text-xs">
							<span className="text-muted-foreground">Holding:</span>
							{state.held.map((each) => (
								<span
									key={each.id}
									className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 py-0.5 pr-2 pl-2.5 font-medium text-[11px] text-amber-700 dark:text-amber-400"
								>
									<span>{each.label}</span>
									{onAdmitNow !== undefined && (
										<button
											type="button"
											disabled={saving}
											onClick={() => onAdmitNow(each.id)}
											className="font-semibold text-info hover:underline disabled:opacity-50"
										>
											Start now
										</button>
									)}
								</span>
							))}
							<span className="text-muted-foreground">
								· next start when CPU settles
							</span>
						</div>
					)}
				</div>

				{/* Active exclusive benchmark bar (Variant A: shown inline only while a benchmark runs) */}
				{activeLease !== null && (
					<ActiveBenchmarkBar
						lease={activeLease}
						onOpenDetails={
							onOpenSheet === undefined
								? undefined
								: () =>
										onOpenSheet({
											kind: "capability",
											flag: "exclusiveBenchmarks",
										})
						}
					/>
				)}

				{/* Historical utilization chart */}
				<div className="border-t bg-muted/20 px-4 py-3">
					<HistoryChart samples={samples} target={target} />
				</div>
			</Card>
		</PageSection>
	);
}

function ActiveBenchmarkBar({
	lease,
	onOpenDetails,
}: {
	lease: LeaseView;
	onOpenDetails?: () => void;
}): JSX.Element {
	const sample = lease.latestSample;
	const contaminated =
		lease.reasons.length > 0 ||
		lease.runs.some((run) => run.verdict.verdict !== "clean");
	const stateLabel =
		lease.state === "running"
			? "Running"
			: lease.state === "draining"
				? "Draining"
				: "Queued";
	const envParts: string[] = [];
	if (sample !== null && sample !== undefined) {
		envParts.push(`Other CPU ${Math.round(sample.other * 100)}%`);
		if (sample.performance !== null && sample.cpu > 0) {
			const pShare = Math.min(1, sample.performance / sample.cpu);
			envParts.push(`P-core ${Math.round(pShare * 100)}%`);
		}
		if (sample.battery !== null) {
			envParts.push(sample.battery ? "Battery" : "AC");
		}
		if (sample.thermal === true) {
			envParts.push("Thermal warning");
		}
	} else {
		envParts.push(lease.why);
	}
	return (
		<div className="flex flex-wrap items-center justify-between gap-2 border-t bg-purple-500/8 px-4 py-2.5 text-xs">
			<div className="flex flex-wrap items-center gap-2">
				<span className="rounded-full border border-purple-500/30 bg-purple-500/15 px-2 py-0.5 font-semibold text-[11px] text-purple-700 dark:text-purple-300">
					Benchmark · {stateLabel}
				</span>
				<strong className="font-medium text-foreground">{lease.label}</strong>
				<span className="text-muted-foreground tabular-nums">
					{envParts.join(" · ")}
				</span>
				<span
					className={cn(
						"rounded-full border px-2 py-0.5 font-medium text-[11px]",
						contaminated
							? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-400"
							: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
					)}
				>
					{contaminated ? "Inconclusive" : "Clean"}
				</span>
			</div>
			{onOpenDetails !== undefined && (
				<Button
					size="xs"
					variant="ghost"
					onClick={onOpenDetails}
					className="h-6 px-2 text-info"
				>
					Details
				</Button>
			)}
		</div>
	);
}

function LegendDot({
	color,
	label,
}: {
	color: string;
	label: string;
}): JSX.Element {
	return (
		<span className="inline-flex items-center gap-1.5">
			<span aria-hidden className={cn("size-2 rounded-[2px]", color)} />
			{label}
		</span>
	);
}

function MemSegment({
	bytes,
	total,
	className,
	label,
}: {
	bytes: number;
	total: number;
	className: string;
	label: string;
}): JSX.Element | null {
	const pct = total > 0 ? (bytes / total) * 100 : 0;
	if (pct < 0.4) {
		return null;
	}
	return (
		<span
			title={`${label}: ${formatBytes(bytes)}`}
			className={cn("h-full", className)}
			style={{ width: `${Math.min(100, pct)}%` }}
		/>
	);
}

function HistoryChart({
	samples,
	target,
}: {
	samples: readonly TelemetrySample[];
	target: number;
}): JSX.Element {
	if (samples.length < 2) {
		return (
			<div className="text-muted-foreground text-xs">
				Collecting utilization history…
			</div>
		);
	}
	// Downsample to at most 90 points so SVG stays crisp and fast.
	const step = Math.max(1, Math.floor(samples.length / 90));
	const points = samples.filter(
		(_, index) => index % step === 0 || index === samples.length - 1,
	);
	const first = points[0];
	const last = points[points.length - 1];
	if (first === undefined || last === undefined) {
		return (
			<div className="text-muted-foreground text-xs">
				Collecting utilization history…
			</div>
		);
	}
	const spanSecs = Math.max(1, Math.round((last.at - first.at) / 1000));
	const width = 400;
	const height = 72;

	const toPath = (values: number[]): string =>
		values
			.map((value, index) => {
				const px =
					points.length === 1 ? width : (index / (points.length - 1)) * width;
				const py = height - Math.min(1, Math.max(0, value)) * height;
				return `${index === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`;
			})
			.join(" ");

	const cpuValues = points.map((each) => each.smoothed);
	const memValues = points.map((each) =>
		each.memory.total > 0 ? each.memory.held / each.memory.total : 0,
	);
	const targetY = height - target * height;
	const cpuPeak = Math.max(...cpuValues);

	return (
		<div className="space-y-1.5">
			<div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted-foreground tabular-nums">
				<span>Utilization · last {formatSeconds(spanSecs)}</span>
				<div className="flex items-center gap-3">
					<span className="inline-flex items-center gap-1.5">
						<span aria-hidden className="h-0.5 w-3 rounded-full bg-sky-500" />
						CPU (peak {formatPercent(cpuPeak)})
					</span>
					<span className="inline-flex items-center gap-1.5">
						<span
							aria-hidden
							className="h-0.5 w-3 rounded-full bg-emerald-500"
						/>
						Memory
					</span>
				</div>
			</div>
			<svg
				role="img"
				aria-label={`CPU and memory utilization over the last ${formatSeconds(spanSecs)}`}
				viewBox={`0 0 ${width} ${height}`}
				preserveAspectRatio="none"
				className="h-18 w-full overflow-visible"
			>
				<line
					x1={0}
					y1={targetY}
					x2={width}
					y2={targetY}
					stroke="currentColor"
					strokeOpacity={0.3}
					strokeDasharray="4 4"
					strokeWidth={1}
				/>
				<path
					d={toPath(memValues)}
					fill="none"
					stroke="var(--series-3)"
					strokeWidth={1.75}
					strokeLinejoin="round"
				/>
				<path
					d={toPath(cpuValues)}
					fill="none"
					stroke="var(--series-1)"
					strokeWidth={2}
					strokeLinejoin="round"
				/>
			</svg>
		</div>
	);
}

function sumByClass(
	workloads: GovernorWorkloads | null,
	field: "cpu" | "memory",
): Record<CoreKind, number> {
	const totals: Record<CoreKind, number> = {
		protected: 0,
		normal: 0,
		background: 0,
		other: 0,
	};
	if (workloads === null) {
		return totals;
	}
	for (const each of workloads.protected) {
		totals.protected += each[field];
	}
	for (const each of workloads.exclusive) {
		totals.protected += each[field];
	}
	for (const each of workloads.active) {
		if (each.class === "background") {
			totals.background += each[field];
		} else {
			totals.normal += each[field];
		}
	}
	for (const each of workloads.other) {
		totals.other += each[field];
	}
	return totals;
}

function assignCores(
	cores: readonly number[],
	byClass: Record<CoreKind, number>,
): { index: number; share: number; kind: CoreKind }[] {
	const remaining: Record<CoreKind, number> = { ...byClass };
	const order: CoreKind[] = ["protected", "normal", "background", "other"];
	return cores.map((share, index) => {
		let kind: CoreKind = "other";
		for (const candidate of order) {
			if (remaining[candidate] > 0.02) {
				kind = candidate;
				remaining[candidate] = Math.max(0, remaining[candidate] - share);
				break;
			}
		}
		return { index, share, kind };
	});
}
