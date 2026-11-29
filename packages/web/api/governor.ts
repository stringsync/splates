import type {
	AttributedProcess,
	Attribution,
	BottleneckWindow,
	BreakerEvent,
	Decision,
	GovernorState,
	GovernorTag,
	GovernorWorkloads,
	HealthState,
	HostSample,
	LeaseView,
	ManualOverrideInput,
	Now,
	Scorecard,
	SettingsPatch,
	TriageLink,
	WatchdogVerdict,
} from "@splates/server/governor";
import { ApiError, answered, sendJson } from "./request";

/** Response from `GET /api/governor` and mutation endpoints. */
export interface GovernorEnvelope extends GovernorState {
	health?: HealthState | null;
	triage?: TriageLink[];
}

/** A telemetry sample as `/api/governor/telemetry` returns it, without per-workload detail. */
export type TelemetrySample = Omit<HostSample, "workloads">;

/** Response from `GET /api/governor/bottlenecks`. */
export interface BottleneckWindows {
	categories: { id: Attribution; label: string }[];
	windows: BottleneckWindow[];
}

/** Response from `GET /api/governor/bottlenecks/now`. */
export interface BottlenecksNow extends Now {
	window: BottleneckWindow | null;
}

/** Response from `GET /api/governor/scorecard`. */
export interface GovernorScorecard extends Scorecard {
	tag: GovernorTag;
	watchdogs: WatchdogVerdict[];
}

/** The host governor's state, mode, flags, bands, holds, health watch, and triage links. */
export function governorState(): Promise<GovernorEnvelope> {
	return readJson<GovernorEnvelope>("/api/governor");
}

/** Updates the governor's mode, flags, target, memory guardrails, or lockouts. */
export function updateGovernor(
	patch: SettingsPatch,
): Promise<GovernorEnvelope> {
	return sendJson("/api/governor", "PUT", patch) as Promise<GovernorEnvelope>;
}

/** Pauses or resumes the alternating trial windows. */
export function updateGovernorHealth(paused: boolean): Promise<HealthState> {
	return sendJson("/api/governor/health", "PUT", {
		paused,
	}) as Promise<HealthState>;
}

/** Sets a temporary manual override (pause governance, protect, or drain a workload). */
export function setGovernorOverride(
	override: ManualOverrideInput,
): Promise<GovernorEnvelope> {
	return sendJson(
		"/api/governor/overrides",
		"POST",
		override,
	) as Promise<GovernorEnvelope>;
}

/** Clears a pause override, one workload override, or all active overrides. */
export async function clearGovernorOverride(
	target: { kind: "pause" } | { workloadId: string } | { all: true },
): Promise<GovernorEnvelope> {
	const query =
		"all" in target
			? ""
			: "kind" in target
				? "?kind=pause"
				: `?workload=${encodeURIComponent(target.workloadId)}`;
	const response = await answered(`/api/governor/overrides${query}`, {
		method: "DELETE",
	});
	if (!response.ok) {
		const body = (await response.json().catch(() => ({}))) as {
			reason?: string;
			message?: string;
		};
		throw new ApiError(
			body.reason ?? "error",
			body.message ?? `/api/governor/overrides: ${response.status}`,
		);
	}
	return (await response.json()) as GovernorEnvelope;
}

/** Admits a held workload start immediately as a manual override. */
export function admitGovernorWorkload(
	id: string,
): Promise<{ admitted: boolean; state: GovernorEnvelope }> {
	return sendJson("/api/governor/admit", "POST", { id }) as Promise<{
		admitted: boolean;
		state: GovernorEnvelope;
	}>;
}

/** Stops a non-protected workload under Critical memory pressure. */
export function stopGovernorWorkload(
	id: string,
): Promise<{ stopped: boolean; state: GovernorEnvelope }> {
	return sendJson("/api/governor/stop", "POST", { id }) as Promise<{
		stopped: boolean;
		state: GovernorEnvelope;
	}>;
}

/** Active and recent exclusive benchmark leases on the host. */
export async function governorLeases(): Promise<LeaseView[]> {
	const data = await readJson<{ leases?: LeaseView[] }>("/api/governor/leases");
	return data.leases ?? [];
}

/** Recent host telemetry samples for the last `seconds` (up to 900). */
export function governorTelemetry(seconds = 300): Promise<TelemetrySample[]> {
	return readJson<TelemetrySample[]>(
		`/api/governor/telemetry?seconds=${seconds}`,
	);
}

/** Active, queued, protected, exclusive, and other workloads on the host. */
export function governorWorkloads(): Promise<GovernorWorkloads> {
	return readJson<GovernorWorkloads>("/api/governor/workloads");
}

/** Processes currently attributed to `workloadId` (or all when omitted). */
export function governorProcesses(
	workloadId?: string,
): Promise<AttributedProcess[]> {
	const query =
		workloadId === undefined
			? ""
			: `?workload=${encodeURIComponent(workloadId)}`;
	return readJson<AttributedProcess[]>(`/api/governor/processes${query}`);
}

/** Recent governor scheduling decisions, oldest first. */
export function governorDecisions(limit = 50): Promise<Decision[]> {
	return readJson<Decision[]>(`/api/governor/decisions?limit=${limit}`);
}

/** Recorded circuit-breaker trip events, oldest first. */
export function governorEvents(): Promise<BreakerEvent[]> {
	return readJson<BreakerEvent[]>("/api/governor/events");
}

/** Bottleneck attribution windows over the last `days` days. */
export function governorBottlenecks(days = 7): Promise<BottleneckWindows> {
	const since = new Date(Date.now() - days * 86_400_000).toISOString();
	return readJson<BottleneckWindows>(
		`/api/governor/bottlenecks?since=${encodeURIComponent(since)}`,
	);
}

/** Each live task's current bottleneck category and the open window. */
export function governorBottlenecksNow(): Promise<BottlenecksNow> {
	return readJson<BottlenecksNow>("/api/governor/bottlenecks/now");
}

/** Legacy-versus-governor scorecard and live watchdog verdicts. */
export function governorScorecard(days = 14): Promise<GovernorScorecard> {
	const since = new Date(Date.now() - days * 86_400_000).toISOString();
	return readJson<GovernorScorecard>(
		`/api/governor/scorecard?since=${encodeURIComponent(since)}`,
	);
}

async function readJson<T>(path: string): Promise<T> {
	const response = await answered(path);
	if (!response.ok) {
		const body = (await response.json().catch(() => ({}))) as {
			reason?: string;
			message?: string;
		};
		throw new ApiError(
			body.reason ?? "error",
			body.message ?? `${path}: ${response.status}`,
		);
	}
	return (await response.json()) as T;
}
