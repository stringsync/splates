import type {
	AttributedProcess,
	Attribution,
	GovernorWorkloads,
	WorkloadOverride,
	WorkloadView,
} from "@splates/server/governor";
import { OVERRIDE_MINUTES } from "@splates/server/governor/browser";
import { ChevronDownIcon, ChevronRightIcon, ShieldIcon } from "lucide-react";
import { Fragment, type JSX, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { cn } from "#web/lib/utils.ts";
import {
	type BottlenecksNow,
	type BottleneckWindows,
	type GovernorEnvelope,
	governorProcesses,
} from "./api";
import { PageSection } from "./page-section";
import { formatOverrideDuration } from "./resources-controls";
import {
	BAR_ORDER,
	bottleneckVerdict,
	CATEGORY_META,
	formatBytes,
	formatCores,
	formatSeconds,
	formatTimeLeft,
} from "./resources-format";

interface DisplayRow {
	key: string;
	id: string | null;
	heldId: string | null;
	kind: string;
	label: string;
	subtitle: string;
	badge: {
		text: string;
		tone: "held" | "background" | "protected" | "normal" | "exclusive";
	} | null;
	override: WorkloadOverride | null;
	isProtected: boolean;
	isServer: boolean;
	waitingOn: Attribution | null;
	cpu: number | null;
	memory: number | null;
	forText: string;
	expandable: boolean;
}

/**
 * Workloads section: 7-day 8-category bottleneck breakdown with verdict line,
 * followed by a responsive table of held, active, protected, exclusive, and
 * other workloads. Clicking any running workload expands its process tree.
 */
export function WorkloadsSection({
	state,
	workloads,
	bottlenecks,
	now,
	totalCores,
	totalMemory,
	saving = false,
	onAdmitNow,
	onProtectWorkload,
	onDrainWorkload,
	onClearOverride,
	onStopWorkload,
	// vet-ignore objects-over-callbacks: a React component's props
}: {
	state: GovernorEnvelope;
	workloads: GovernorWorkloads | null;
	bottlenecks: BottleneckWindows | null;
	now: BottlenecksNow | null;
	totalCores: number;
	totalMemory: number;
	saving?: boolean;
	onAdmitNow?: (id: string) => void;
	onProtectWorkload?: (id: string, label: string, minutes: number) => void;
	onDrainWorkload?: (id: string, label: string, minutes: number) => void;
	onClearOverride?: (id: string) => void;
	onStopWorkload?: (id: string) => void;
}): JSX.Element {
	const [expanded, setExpanded] = useState<string | null>(null);
	const [processes, setProcesses] = useState<
		Record<string, AttributedProcess[] | "loading" | "error">
	>({});

	const shares = aggregateShares(bottlenecks);
	const verdict = bottleneckVerdict(shares);
	const rows = buildRows(state, workloads, now);
	const runningCount =
		(workloads?.active.length ?? 0) +
		(workloads?.protected.length ?? 0) +
		(workloads?.exclusive.length ?? 0);
	const heldCount = workloads?.queued.length ?? 0;

	const toggleRow = (id: string) => {
		if (expanded === id) {
			setExpanded(null);
			return;
		}
		setExpanded(id);
		setProcesses((prev) => ({ ...prev, [id]: "loading" }));
		governorProcesses(id).then(
			(list) => setProcesses((prev) => ({ ...prev, [id]: list })),
			() => setProcesses((prev) => ({ ...prev, [id]: "error" })),
		);
	};

	const targetCores = totalCores * state.settings.target;
	const totalCpu = rows.reduce((sum, row) => sum + (row.cpu ?? 0), 0);

	return (
		<PageSection
			title="Workloads"
			count={
				heldCount > 0
					? `${runningCount} running · ${heldCount} held`
					: `${runningCount} running`
			}
		>
			<Card className="gap-0 py-0">
				{/* 7-day 8-category bottleneck bar */}
				<div className="space-y-2 border-b px-4 py-3">
					<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
						<span className="text-muted-foreground">
							Where tasks waited, last 7 days
						</span>
						<span className="font-medium text-foreground">{verdict}</span>
					</div>
					<BottleneckBar shares={shares} />
				</div>

				{/* Workloads table */}
				{rows.length === 0 ? (
					<div className="px-4 py-6 text-center text-muted-foreground text-xs">
						No active or held workloads right now.
					</div>
				) : (
					<table className="w-full border-collapse text-sm tabular-nums">
						<thead className="hidden md:table-header-group">
							<tr className="border-b text-left font-medium text-[11.5px] text-muted-foreground">
								<th className="py-2.5 pr-2.5 pl-4 font-medium">Workload</th>
								<th className="px-2.5 py-2.5 font-medium">Class</th>
								<th className="px-2.5 py-2.5 font-medium">Waiting on</th>
								<th className="px-2.5 py-2.5 text-right font-medium">CPU</th>
								<th className="px-2.5 py-2.5 text-right font-medium">Memory</th>
								<th className="py-2.5 pr-4 pl-2.5 text-right font-medium">
									For
								</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-border/70">
							{rows.map((row) => {
								const isOpen = row.id !== null && expanded === row.id;
								const procState =
									row.id !== null ? processes[row.id] : undefined;
								return (
									<Fragment key={row.key}>
										<tr
											className={cn(
												row.expandable &&
													"cursor-pointer transition-none hover:bg-surface-hover",
											)}
											onClick={() => {
												if (row.expandable && row.id !== null) {
													toggleRow(row.id);
												}
											}}
										>
											<td className="py-2.5 pr-2.5 pl-4 align-top">
												<div className="flex items-start gap-1.5">
													{row.expandable && (
														<button
															type="button"
															aria-expanded={isOpen}
															aria-label={`${isOpen ? "Collapse" : "Expand"} ${row.label}`}
															onClick={(event) => {
																event.stopPropagation();
																if (row.id !== null) {
																	toggleRow(row.id);
																}
															}}
															className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground"
														>
															{isOpen ? (
																<ChevronDownIcon className="size-3.5" />
															) : (
																<ChevronRightIcon className="size-3.5" />
															)}
														</button>
													)}
													<div className="min-w-0">
														<div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground text-sm">
															<span>{row.label}</span>
															{row.override !== null && (
																<span className="inline-flex items-center gap-1 rounded-full border border-info/35 bg-info/10 px-1.5 py-0.5 font-medium text-[10.5px] text-info">
																	<ShieldIcon
																		aria-hidden
																		className="size-2.5"
																	/>
																	{row.override.kind === "protect"
																		? "Protected"
																		: "Background"}{" "}
																	· {formatTimeLeft(row.override.until)}
																	{onClearOverride !== undefined &&
																		row.id !== null && (
																			<button
																				type="button"
																				disabled={saving}
																				onClick={(event) => {
																					event.stopPropagation();
																					onClearOverride(row.id as string);
																				}}
																				className="ml-0.5 underline hover:no-underline"
																			>
																				Clear
																			</button>
																		)}
																</span>
															)}
														</div>
														<div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-muted-foreground">
															<span>{row.subtitle}</span>
															{row.heldId !== null &&
																onAdmitNow !== undefined && (
																	<>
																		<span>·</span>
																		<button
																			type="button"
																			disabled={saving}
																			onClick={(event) => {
																				event.stopPropagation();
																				onAdmitNow(row.heldId as string);
																			}}
																			className="font-medium text-info hover:underline disabled:opacity-50"
																		>
																			Start now
																		</button>
																	</>
																)}
														</div>
														{/* Phone inline metadata under subtitle */}
														{(row.badge !== null || row.waitingOn !== null) && (
															<div className="mt-1.5 flex flex-wrap items-center gap-2 md:hidden">
																{row.badge !== null && (
																	<ClassBadge
																		text={row.badge.text}
																		tone={row.badge.tone}
																	/>
																)}
																{row.waitingOn !== null && (
																	<WaitingPill category={row.waitingOn} />
																)}
															</div>
														)}
													</div>
												</div>
											</td>
											<td className="hidden px-2.5 py-2.5 align-top md:table-cell">
												{row.badge !== null ? (
													<ClassBadge
														text={row.badge.text}
														tone={row.badge.tone}
													/>
												) : (
													<span className="text-muted-foreground">-</span>
												)}
											</td>
											<td className="hidden px-2.5 py-2.5 align-top md:table-cell">
												{row.waitingOn !== null ? (
													<WaitingPill category={row.waitingOn} />
												) : (
													<span className="text-muted-foreground">-</span>
												)}
											</td>
											<td className="px-2.5 py-2.5 text-right align-top whitespace-nowrap">
												{row.cpu === null ? "-" : formatCores(row.cpu)}
											</td>
											<td className="hidden px-2.5 py-2.5 text-right align-top whitespace-nowrap md:table-cell">
												{row.memory === null ? "-" : formatBytes(row.memory)}
											</td>
											<td className="py-2.5 pr-4 pl-2.5 text-right align-top whitespace-nowrap text-muted-foreground">
												{row.forText}
											</td>
										</tr>
										{isOpen && (
											<tr className="bg-muted/25">
												<td colSpan={6} className="space-y-3 px-4 py-3">
													{!row.isServer && row.id !== null && (
														<WorkloadOverrideBar
															id={row.id}
															label={row.label}
															override={row.override}
															isProtected={row.isProtected}
															memoryCritical={state.memory.state === "critical"}
															saving={saving}
															onProtect={onProtectWorkload}
															onDrain={onDrainWorkload}
															onClear={onClearOverride}
															onStop={onStopWorkload}
														/>
													)}
													<ProcessTreePanel state={procState} />
												</td>
											</tr>
										)}
									</Fragment>
								);
							})}
							<tr className="bg-muted/35 font-medium">
								<td className="py-2.5 pr-2.5 pl-4 text-xs">
									This Mac ·{" "}
									{totalCores > 0
										? `${targetCores.toFixed(1)} of ${totalCores} cores is the target`
										: "total"}
								</td>
								<td className="hidden md:table-cell" />
								<td className="hidden md:table-cell" />
								<td className="px-2.5 py-2.5 text-right text-xs whitespace-nowrap">
									{formatCores(totalCpu)}
								</td>
								<td className="hidden px-2.5 py-2.5 text-right text-xs whitespace-nowrap md:table-cell">
									{totalMemory > 0 ? formatBytes(totalMemory) : "-"}
								</td>
								<td className="py-2.5 pr-4 pl-2.5" />
							</tr>
						</tbody>
					</table>
				)}
			</Card>
		</PageSection>
	);
}

function BottleneckBar({
	shares,
}: {
	shares: Record<Attribution, number>;
}): JSX.Element {
	const items = BAR_ORDER.map((id) => ({
		meta: CATEGORY_META[id],
		share: shares[id] ?? 0,
	})).filter((each) => each.share >= 0.005);

	if (items.length === 0) {
		return (
			<div
				role="img"
				className="h-2 rounded-full bg-muted"
				aria-label="No wait data"
			/>
		);
	}

	return (
		<div className="space-y-2">
			<div
				role="img"
				aria-label="7-day bottleneck category breakdown"
				className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-muted"
			>
				{items.map(({ meta, share }) => (
					<span
						key={meta.id}
						title={`${meta.label}: ${Math.round(share * 100)}%`}
						style={{
							width: `${share * 100}%`,
							backgroundColor: meta.color,
						}}
					/>
				))}
			</div>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground tabular-nums">
				{items.map(({ meta, share }) => (
					<span key={meta.id} className="inline-flex items-center gap-1.5">
						<span
							aria-hidden
							className="size-2 rounded-[2px]"
							style={{ backgroundColor: meta.color }}
						/>
						{meta.short} {Math.round(share * 100)}%
					</span>
				))}
			</div>
		</div>
	);
}

function ClassBadge({
	text,
	tone,
}: {
	text: string;
	tone: "held" | "background" | "protected" | "normal" | "exclusive";
}): JSX.Element {
	return (
		<span
			className={cn(
				"inline-flex items-center rounded-full border px-2 py-0.5 font-medium text-[11px] whitespace-nowrap",
				tone === "held" &&
					"border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
				tone === "protected" &&
					"border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
				tone === "exclusive" &&
					"border-purple-500/30 bg-purple-500/10 text-purple-700 dark:text-purple-400",
				tone === "background" &&
					"border-border border-dashed bg-muted/60 text-muted-foreground",
				tone === "normal" && "border-border bg-muted/50 text-foreground",
			)}
		>
			{text}
		</span>
	);
}

function WaitingPill({ category }: { category: Attribution }): JSX.Element {
	const meta = CATEGORY_META[category];
	return (
		<span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
			<span
				aria-hidden
				className="size-2 rounded-[2px]"
				style={{ backgroundColor: meta.color }}
			/>
			{meta.short}
		</span>
	);
}

function WorkloadOverrideBar({
	id,
	label,
	override,
	isProtected,
	memoryCritical,
	saving,
	onProtect,
	onDrain,
	onClear,
	onStop,
}: {
	id: string;
	label: string;
	override: WorkloadOverride | null;
	isProtected: boolean;
	memoryCritical: boolean;
	saving: boolean;
	onProtect?: (id: string, label: string, minutes: number) => void;
	onDrain?: (id: string, label: string, minutes: number) => void;
	onClear?: (id: string) => void;
	onStop?: (id: string) => void;
}): JSX.Element | null {
	if (
		onProtect === undefined &&
		onDrain === undefined &&
		onClear === undefined &&
		onStop === undefined
	) {
		return null;
	}
	return (
		<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
			<span className="font-medium text-muted-foreground">
				{override !== null
					? `Manual override: ${override.kind === "protect" ? "Protected" : "Efficiency cores"} (${formatTimeLeft(override.until)})`
					: "Manual override"}
			</span>
			<div className="flex flex-wrap items-center gap-1.5">
				{override !== null && onClear !== undefined ? (
					<Button
						size="xs"
						variant="outline"
						disabled={saving}
						onClick={() => onClear(id)}
					>
						Clear override
					</Button>
				) : (
					<>
						{onProtect !== undefined && (
							<DropdownMenu>
								<DropdownMenuTrigger
									render={
										<Button
											size="xs"
											variant="outline"
											disabled={saving}
											aria-label={`Protect ${label}`}
										/>
									}
								>
									Protect 1h
									<ChevronDownIcon aria-hidden className="size-3" />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" className="w-40">
									{OVERRIDE_MINUTES.map((mins) => (
										<DropdownMenuItem
											key={mins}
											onClick={() => onProtect(id, label, mins)}
										>
											Protect for {formatOverrideDuration(mins)}
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
						)}
						{!isProtected && onDrain !== undefined && (
							<DropdownMenu>
								<DropdownMenuTrigger
									render={
										<Button
											size="xs"
											variant="outline"
											disabled={saving}
											aria-label={`Keep ${label} on efficiency cores`}
										/>
									}
								>
									Keep background
									<ChevronDownIcon aria-hidden className="size-3" />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" className="w-48">
									{OVERRIDE_MINUTES.map((mins) => (
										<DropdownMenuItem
											key={mins}
											onClick={() => onDrain(id, label, mins)}
										>
											Efficiency cores for {formatOverrideDuration(mins)}
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</>
				)}
				{memoryCritical && !isProtected && onStop !== undefined && (
					<Button
						size="xs"
						variant="destructive"
						disabled={saving}
						onClick={() => onStop(id)}
					>
						Stop workload
					</Button>
				)}
			</div>
		</div>
	);
}

function ProcessTreePanel({
	state,
}: {
	state: AttributedProcess[] | "loading" | "error" | undefined;
}): JSX.Element {
	if (state === undefined || state === "loading") {
		return (
			<div className="text-muted-foreground text-xs">Loading process tree…</div>
		);
	}
	if (state === "error") {
		return (
			<div className="text-destructive text-xs">
				Could not read processes for this workload.
			</div>
		);
	}
	if (state.length === 0) {
		return (
			<div className="text-muted-foreground text-xs">
				No individual processes reported in the latest sample.
			</div>
		);
	}

	const ordered = orderProcessTree(state);
	return (
		<div className="space-y-1">
			<div className="font-semibold text-[11px] text-muted-foreground uppercase tracking-wide">
				Process tree ({state.length}{" "}
				{state.length === 1 ? "process" : "processes"})
			</div>
			<Card className="gap-0 divide-y divide-border/50 rounded-lg py-0 text-xs shadow-none tabular-nums">
				{ordered.map(({ process, depth }) => (
					<div
						key={`${process.pid}-${process.start}`}
						className="flex items-center justify-between gap-3 px-3 py-1.5"
					>
						<div
							className="flex min-w-0 items-center gap-2 font-mono text-[11.5px]"
							style={{ paddingLeft: `${Math.min(depth, 5) * 14}px` }}
						>
							<span className="text-muted-foreground">
								{depth > 0 ? "└" : "•"}
							</span>
							<span className="text-foreground">PID {process.pid}</span>
							<span className="text-muted-foreground">ppid {process.ppid}</span>
						</div>
						<div className="flex shrink-0 items-center gap-4 text-[11.5px] text-muted-foreground">
							<span>{process.cpu.toFixed(1)}s CPU</span>
							<span className="w-16 text-right text-foreground">
								{formatBytes(process.memory)}
							</span>
						</div>
					</div>
				))}
			</Card>
		</div>
	);
}

function orderProcessTree(
	list: readonly AttributedProcess[],
): { process: AttributedProcess; depth: number }[] {
	const byPid = new Map(list.map((each) => [each.pid, each]));
	const children = new Map<number, AttributedProcess[]>();
	const roots: AttributedProcess[] = [];

	for (const proc of list) {
		if (proc.ppid !== proc.pid && byPid.has(proc.ppid)) {
			const kids = children.get(proc.ppid) ?? [];
			kids.push(proc);
			children.set(proc.ppid, kids);
		} else {
			roots.push(proc);
		}
	}

	const result: { process: AttributedProcess; depth: number }[] = [];
	const visited = new Set<number>();
	const walk = (proc: AttributedProcess, depth: number) => {
		if (visited.has(proc.pid)) {
			return;
		}
		visited.add(proc.pid);
		result.push({ process: proc, depth });
		const kids = children.get(proc.pid) ?? [];
		kids.sort((one, other) => other.memory - one.memory);
		for (const child of kids) {
			walk(child, depth + 1);
		}
	};

	roots.sort((one, other) => other.memory - one.memory);
	for (const root of roots) {
		walk(root, 0);
	}
	for (const proc of list) {
		if (!visited.has(proc.pid)) {
			walk(proc, 0);
		}
	}
	return result;
}

function aggregateShares(
	data: BottleneckWindows | null,
): Record<Attribution, number> {
	const sums = {} as Record<Attribution, number>;
	for (const id of BAR_ORDER) {
		sums[id] = 0;
	}
	if (data === null || data.windows.length === 0) {
		return sums;
	}
	let total = 0;
	for (const win of data.windows) {
		total += win.taskSeconds;
		for (const id of BAR_ORDER) {
			sums[id] += win.attributed[id] ?? 0;
		}
	}
	if (total <= 0) {
		return sums;
	}
	for (const id of BAR_ORDER) {
		sums[id] = sums[id] / total;
	}
	return sums;
}

function buildRows(
	state: GovernorEnvelope,
	workloads: GovernorWorkloads | null,
	now: BottlenecksNow | null,
): DisplayRow[] {
	if (workloads === null) {
		return [];
	}
	const taskCategory = new Map<string, Attribution>();
	for (const task of now?.tasks ?? []) {
		taskCategory.set(task.task, task.attribution);
	}
	const loweredIds = new Map(state.lowered.map((each) => [each.id, each]));
	const workloadOverrides = state.overrides?.workloads ?? {};
	const stretchSecs = state.settings.starvation?.lowerStretch ?? 600;
	const nowMs = Date.now();
	const rows: DisplayRow[] = [];

	for (const held of workloads.queued) {
		rows.push({
			key: `held:${held.id}`,
			id: null,
			heldId: held.id,
			kind: "held",
			label: held.label,
			subtitle: held.reason,
			badge: { text: "Held", tone: "held" },
			override: null,
			isProtected: false,
			isServer: false,
			waitingOn: held.reason.toLowerCase().includes("memory")
				? "memory"
				: "cpu",
			cpu: null,
			memory: null,
			forText: formatSeconds((nowMs - held.since) / 1000),
			expandable: false,
		});
	}

	const toRow = (
		view: WorkloadView,
		badge: DisplayRow["badge"],
		subtitle: string,
		isProtected: boolean,
	): DisplayRow => {
		const override = workloadOverrides[view.id] ?? null;
		const effectiveOverride =
			override !== null && override.until > nowMs ? override : null;
		const effectiveProtected =
			isProtected || effectiveOverride?.kind === "protect";
		const effectiveBadge =
			effectiveOverride?.kind === "protect"
				? { text: "Protected", tone: "protected" as const }
				: effectiveOverride?.kind === "drain"
					? { text: "Background", tone: "background" as const }
					: badge;
		return {
			key: `wl:${view.id}`,
			id: view.id,
			heldId: null,
			kind: view.kind,
			label: view.label,
			subtitle,
			badge: effectiveBadge,
			override: effectiveOverride,
			isProtected: effectiveProtected,
			isServer: view.kind === "server" || view.id === "server",
			waitingOn:
				view.task !== null ? (taskCategory.get(view.task) ?? null) : null,
			cpu: view.cpu,
			memory: view.memory,
			forText: `${view.processes} ${view.processes === 1 ? "proc" : "procs"}`,
			expandable: view.processes > 0 || view.kind !== "other",
		};
	};

	for (const view of [...workloads.exclusive].sort(
		(one, other) => other.cpu - one.cpu,
	)) {
		rows.push(
			toRow(
				view,
				{ text: "Exclusive", tone: "exclusive" },
				"Benchmark lease",
				true,
			),
		);
	}

	for (const view of [...workloads.active].sort(
		(one, other) => other.cpu - one.cpu,
	)) {
		const lowered = loweredIds.get(view.id);
		const override = workloadOverrides[view.id];
		const isBg = lowered !== undefined || view.class === "background";
		let sub: string;
		if (lowered !== undefined) {
			const elapsedSecs = Math.max(0, (nowMs - lowered.since) / 1000);
			const remainingSecs = Math.max(0, stretchSecs - elapsedSecs);
			const reasonShort = compactLowerReason(lowered.reason);
			const parts = [
				`On efficiency cores for ${formatSeconds(elapsedSecs)}`,
				reasonShort,
				override?.kind === "drain"
					? null
					: remainingSecs > 0
						? `back within ${formatSeconds(remainingSecs)}`
						: "rotating back soon",
			].filter((each): each is string => each !== null && each !== "");
			sub = parts.join(" · ");
		} else {
			sub = view.task !== null ? `Task ${view.task}` : view.kind;
		}
		rows.push(
			toRow(
				view,
				isBg
					? { text: "Background", tone: "background" }
					: { text: "Normal", tone: "normal" },
				sub,
				false,
			),
		);
	}

	for (const view of [...workloads.protected].sort(
		(one, other) => other.cpu - one.cpu,
	)) {
		rows.push(
			toRow(
				view,
				{ text: "Protected", tone: "protected" },
				view.kind === "server"
					? "Always protected"
					: view.task !== null
						? `Protected · ${view.task}`
						: "Protected",
				true,
			),
		);
	}

	for (const view of workloads.other) {
		rows.push(toRow(view, null, "Not governed", false));
	}

	return rows;
}

function compactLowerReason(reason: string | undefined): string {
	if (!reason) {
		return "";
	}
	return reason.replace(/^Lower:\s*/i, "").replace(/^Manual override:\s*/i, "");
}
