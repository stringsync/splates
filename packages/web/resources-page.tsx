import type {
	BreakerEvent,
	Decision,
	Flag,
	GovernorWorkloads,
	LeaseView,
	MemoryGuardrails,
	Mode,
	TriageLink,
} from "@splates/server/governor";
import { WindowBackgroundObserver } from "core/browser";
import { Duration, SystemTimer } from "core/time";
import { type JSX, useCallback, useContext, useEffect, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card, CardContent } from "#web/components/ui/card.tsx";
import { Skeleton } from "#web/components/ui/skeleton.tsx";
import {
	ApiError,
	admitGovernorWorkload,
	type BottlenecksNow,
	type BottleneckWindows,
	clearGovernorOverride,
	type GovernorEnvelope,
	type GovernorScorecard,
	governorBottlenecks,
	governorBottlenecksNow,
	governorDecisions,
	governorEvents,
	governorLeases,
	governorScorecard,
	governorState,
	governorTelemetry,
	governorWorkloads,
	setGovernorOverride,
	stopGovernorWorkload,
	type TelemetrySample,
	updateGovernor,
	updateGovernorHealth,
} from "./api";
import { askMachineNow, holdGovernorPoll, publishGovernor } from "./machine";
import { NavigationContext } from "./navigation";
import { ControlsSection, type DetailSheet } from "./resources-controls";
import { ThisMacNowSection } from "./resources-now";
import { ResourcesSheet } from "./resources-sheet";
import { WorkloadsSection } from "./resources-workloads";
import { TopBar } from "./top-bar";

const LIVE_EVERY = Duration.secs(3);
const SLOW_EVERY = Duration.secs(15);

/**
 * The Resources page: interactive governor controls, target & guardrail
 * tuning, temporary overrides, alternating trial windows, active benchmark
 * telemetry, live core map and utilization history, 8-category bottleneck
 * attribution, expandable workloads, and capability/breaker detail sheets.
 */
export function ResourcesPage(): JSX.Element {
	const navigation = useContext(NavigationContext);
	const [state, setState] = useState<GovernorEnvelope | null>(null);
	const [samples, setSamples] = useState<TelemetrySample[]>([]);
	const [workloads, setWorkloads] = useState<GovernorWorkloads | null>(null);
	const [leases, setLeases] = useState<LeaseView[]>([]);
	const [bottlenecks, setBottlenecks] = useState<BottleneckWindows | null>(
		null,
	);
	const [now, setNow] = useState<BottlenecksNow | null>(null);
	const [scorecard, setScorecard] = useState<GovernorScorecard | null>(null);
	const [decisions, setDecisions] = useState<Decision[]>([]);
	const [events, setEvents] = useState<BreakerEvent[]>([]);
	const [status, setStatus] = useState<
		"loading" | "ready" | "unavailable" | "error"
	>("loading");
	const [loadError, setLoadError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [sheet, setSheet] = useState<DetailSheet | null>(null);

	const loadLive = useCallback(async () => {
		try {
			const [nextState, nextSamples, nextWorkloads, nextNow, nextLeases] =
				await Promise.all([
					governorState(),
					governorTelemetry(300),
					governorWorkloads(),
					governorBottlenecksNow().catch(() => null),
					governorLeases().catch(() => null),
				]);
			setState(nextState);
			publishGovernor(nextState);
			setSamples(nextSamples);
			setWorkloads(nextWorkloads);
			if (nextNow !== null) {
				setNow(nextNow);
			}
			if (nextLeases !== null) {
				setLeases(nextLeases);
			}
			setStatus("ready");
			setLoadError(null);
		} catch (error) {
			if (error instanceof ApiError && error.reason === "no-governor") {
				setStatus("unavailable");
				return;
			}
			setStatus((was) => (was === "ready" ? "ready" : "error"));
			setLoadError(error instanceof Error ? error.message : String(error));
		}
	}, []);

	const loadSlow = useCallback(async () => {
		const [nextBottlenecks, nextScorecard, nextDecisions, nextEvents] =
			await Promise.all([
				governorBottlenecks(7).catch(() => null),
				governorScorecard(14).catch(() => null),
				governorDecisions(50).catch(() => null),
				governorEvents().catch(() => null),
			]);
		if (nextBottlenecks !== null) {
			setBottlenecks(nextBottlenecks);
		}
		if (nextScorecard !== null) {
			setScorecard(nextScorecard);
		}
		if (nextDecisions !== null) {
			setDecisions(nextDecisions);
		}
		if (nextEvents !== null) {
			setEvents(nextEvents);
		}
	}, []);

	useEffect(() => {
		const releaseGovernorPoll = holdGovernorPoll();
		const observer = new WindowBackgroundObserver();
		const pollLive = () => {
			if (!observer.isBackgrounded()) {
				void loadLive();
			}
		};
		const pollSlow = () => {
			if (!observer.isBackgrounded()) {
				void loadSlow();
			}
		};
		void loadLive();
		void loadSlow();
		observer.events.on("change", pollLive);
		const liveTimer = new SystemTimer().setInterval(pollLive, LIVE_EVERY);
		const slowTimer = new SystemTimer().setInterval(pollSlow, SLOW_EVERY);
		return () => {
			releaseGovernorPoll();
			liveTimer.dispose();
			slowTimer.dispose();
			observer.dispose();
		};
	}, [loadLive, loadSlow]);

	const runMutation = async (
		mutate: () => Promise<GovernorEnvelope | null>,
	) => {
		setSaving(true);
		setSaveError(null);
		try {
			const next = await mutate();
			if (next !== null) {
				setState(next);
				publishGovernor(next);
			}
			askMachineNow();
			void loadLive();
			void loadSlow();
		} catch (error) {
			setSaveError(error instanceof Error ? error.message : String(error));
		} finally {
			setSaving(false);
		}
	};

	const handleMode = (mode: Mode) =>
		void runMutation(() => updateGovernor({ mode }));

	const handleFlag = (flag: Flag, enabled: boolean) =>
		void runMutation(() => updateGovernor({ flags: { [flag]: enabled } }));

	const handleTarget = (target: number) =>
		void runMutation(() => updateGovernor({ target }));

	const handleResetDefaults = () =>
		void runMutation(() => updateGovernor({ resetDefaults: true }));

	const handleMemoryGuardrails = (memory: Partial<MemoryGuardrails>) =>
		void runMutation(() => updateGovernor({ memory }));

	const handlePauseOverride = (minutes: number) =>
		void runMutation(() => setGovernorOverride({ kind: "pause", minutes }));

	const handleClearPause = () =>
		void runMutation(() => clearGovernorOverride({ kind: "pause" }));

	const handleProtectWorkload = (id: string, label: string, minutes: number) =>
		void runMutation(() =>
			setGovernorOverride({ kind: "protect", workloadId: id, label, minutes }),
		);

	const handleDrainWorkload = (id: string, label: string, minutes: number) =>
		void runMutation(() =>
			setGovernorOverride({ kind: "drain", workloadId: id, label, minutes }),
		);

	const handleClearWorkloadOverride = (id: string) =>
		void runMutation(() => clearGovernorOverride({ workloadId: id }));

	const handleAdmitNow = (id: string) =>
		void runMutation(async () => (await admitGovernorWorkload(id)).state);

	const handleStopWorkload = (id: string) =>
		void runMutation(async () => (await stopGovernorWorkload(id)).state);

	const handleToggleTrials = (paused: boolean) =>
		void runMutation(async () => {
			const nextHealth = await updateGovernorHealth(paused);
			setState((prev) =>
				prev === null ? null : { ...prev, health: nextHealth },
			);
			return null;
		});

	const handleUnlock = (flag: Flag) =>
		void runMutation(() => updateGovernor({ unlock: [flag] }));

	const handleRunTrialsAgain = (flag: Flag) =>
		void runMutation(() =>
			updateGovernor({
				unlock: [flag],
				flags: { [flag]: true },
				mode: "active",
			}),
		);

	const handleOpenTriage = (link: TriageLink) => {
		setSheet(null);
		const url = new URL(location.href);
		if (link.project !== "") {
			url.searchParams.set("project", link.project);
		}
		url.hash = `#conversations/${link.id}`;
		navigation.show(url.toString());
	};

	const latest = samples.at(-1) ?? null;
	const activeLeaseCount = leases.filter(
		(each) =>
			each.state === "running" ||
			each.state === "draining" ||
			each.state === "queued",
	).length;

	return (
		<div className="flex min-w-0 flex-col gap-6">
			<TopBar title="Resources" />

			{status === "loading" && (
				<div
					role="status"
					className="flex flex-col gap-4"
					aria-label="Loading resources"
				>
					<Skeleton className="h-44 w-full rounded-xl" />
					<Skeleton className="h-56 w-full rounded-xl" />
					<Skeleton className="h-64 w-full rounded-xl" />
				</div>
			)}

			{status === "unavailable" && (
				<Card>
					<CardContent className="py-8 text-center text-muted-foreground text-sm">
						Resource governance is not active on this server.
					</CardContent>
				</Card>
			)}

			{status === "error" && (
				<Card>
					<CardContent className="flex flex-col items-center gap-3 py-8 text-center">
						<p className="text-muted-foreground text-sm">
							Could not load resource telemetry: {loadError}
						</p>
						<Button
							variant="outline"
							size="sm"
							onClick={() => {
								setStatus("loading");
								void loadLive();
								void loadSlow();
							}}
						>
							Try again
						</Button>
					</CardContent>
				</Card>
			)}

			{status === "ready" && state !== null && (
				<>
					<ControlsSection
						state={state}
						activeLeaseCount={activeLeaseCount}
						saving={saving}
						error={saveError}
						onMode={handleMode}
						onFlag={handleFlag}
						onTarget={handleTarget}
						onResetDefaults={handleResetDefaults}
						onPauseOverride={handlePauseOverride}
						onClearPause={handleClearPause}
						onToggleTrials={handleToggleTrials}
						onOpenSheet={setSheet}
						onOpenTriage={handleOpenTriage}
					/>
					<ThisMacNowSection
						state={state}
						samples={samples}
						workloads={workloads}
						leases={leases}
						saving={saving}
						onAdmitNow={handleAdmitNow}
						onStopWorkload={handleStopWorkload}
						onOpenSheet={setSheet}
					/>
					<WorkloadsSection
						state={state}
						workloads={workloads}
						bottlenecks={bottlenecks}
						now={now}
						totalCores={latest?.cores.length ?? 0}
						totalMemory={latest?.memory.held ?? 0}
						saving={saving}
						onAdmitNow={handleAdmitNow}
						onProtectWorkload={handleProtectWorkload}
						onDrainWorkload={handleDrainWorkload}
						onClearOverride={handleClearWorkloadOverride}
						onStopWorkload={handleStopWorkload}
					/>
				</>
			)}

			<ResourcesSheet
				sheet={sheet}
				state={state}
				scorecard={scorecard}
				decisions={decisions}
				events={events}
				leases={leases}
				saving={saving}
				onClose={() => setSheet(null)}
				onMemoryGuardrails={handleMemoryGuardrails}
				onResetDefaults={handleResetDefaults}
				onUnlock={handleUnlock}
				onRunTrialsAgain={handleRunTrialsAgain}
				onToggleTrials={handleToggleTrials}
				onOpenTriage={handleOpenTriage}
			/>
		</div>
	);
}
