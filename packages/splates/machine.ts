import {
	flagActive,
	type GovernorState,
	type Mode,
} from "@splates/server/governor";
import { DEFAULT_PORT, type SplatesDeps } from "@splates/server/server";
import {
	Machine,
	type MachineReading,
	OsSensors,
	strained,
} from "@splates/server/workers";
import { Duration, SystemTimer } from "core/time";

/** How long CPU is measured over when sampling locally with no server. */
const SAMPLE = Duration.secs(1);

/** How long `splates machine` waits on a local server before falling back. */
const SERVER_TIMEOUT = Duration.secs(2);

/** What `printMachine` is asked for. */
export interface MachineOptions {
	/** Prints the reading as JSON rather than a line. */
	json: boolean;
	/** The `splates server` to ask; defaults to SPLATES_DEV or localhost. */
	dev?: string;
}

/** Governor summary included in `splates machine --json` when a server answers. */
export interface MachineGovernorSummary {
	mode: Mode;
	skipBusyApprovals: boolean;
	band: string;
	memoryState: string;
	held: number;
	lowered: number;
	tripped: boolean;
	/** Whether the governor is actively throttling or holding work right now. */
	throttling: boolean;
}

/** What `splates machine --json` prints. */
export interface MachineOutput extends MachineReading {
	status: "governed" | "busy" | "not busy";
	governed: boolean;
	busy: boolean;
	governor: MachineGovernorSummary | null;
}

/**
 * `splates machine`: asks the running splates server for its telemetry and
 * governor state when reachable, falling back to local OS sensors otherwise.
 * Reports `governed` when active governance has `skipBusyApprovals` enabled,
 * and `busy` / `not busy` otherwise.
 */
export async function printMachine(
	ctx: SplatesDeps,
	opts: MachineOptions,
): Promise<void> {
	const fromServer = await readServer(ctx, opts.dev ?? "");
	const reading = fromServer.reading ?? (await readLocal(ctx));
	const governor = fromServer.governor;
	const busy = strained(reading);
	const governed =
		governor !== null && flagActive(governor, "skipBusyApprovals");
	const status: MachineOutput["status"] = governed
		? "governed"
		: busy
			? "busy"
			: "not busy";
	const summary = governor === null ? null : summarizeGovernor(governor);
	if (opts.json) {
		const out: MachineOutput = {
			status,
			governed,
			busy,
			governor: summary,
			...reading,
		};
		ctx.log.info(JSON.stringify(out));
		return;
	}
	if (governed && summary !== null) {
		const delay = delayNote(summary);
		ctx.log.info(
			delay === null
				? `governed: ${readingLine(reading)}`
				: `governed: ${readingLine(reading)} (${delay})`,
		);
		return;
	}
	ctx.log.info(`${busy ? "busy" : "not busy"}: ${readingLine(reading)}`);
}

async function readLocal(ctx: SplatesDeps): Promise<MachineReading> {
	const machine = new Machine(new OsSensors(ctx.fs));
	const timer = ctx.machineTimer ?? new SystemTimer();
	await new Promise<void>((resolve) => timer.setTimeout(resolve, SAMPLE));
	return machine.read();
}

async function readServer(
	ctx: SplatesDeps,
	dev: string,
): Promise<{
	reading: MachineReading | null;
	governor: GovernorState | null;
}> {
	const url =
		dev || ctx.ps.env("SPLATES_DEV") || `http://localhost:${DEFAULT_PORT}`;
	const send = ctx.fetch ?? fetch;
	const [machineData, governorData] = await Promise.all([
		fetchJson(send, new URL("/api/machine", url).toString()),
		fetchJson(send, new URL("/api/governor", url).toString()),
	]);
	return {
		reading: asMachineReading(machineData),
		governor: asGovernorState(governorData),
	};
}

async function fetchJson(
	send: typeof fetch,
	url: string,
): Promise<unknown | null> {
	try {
		const response = await send(url, {
			signal: AbortSignal.timeout(SERVER_TIMEOUT.ms),
		});
		if (!response.ok) {
			return null;
		}
		return await response.json();
	} catch {
		return null;
	}
}

function asMachineReading(raw: unknown): MachineReading | null {
	if (typeof raw !== "object" || raw === null) {
		return null;
	}
	const value = raw as Record<string, unknown>;
	if (
		(value.kind !== "Mac" && value.kind !== "machine") ||
		typeof value.cpu !== "number" ||
		typeof value.memory !== "number" ||
		typeof value.load !== "number" ||
		typeof value.cores !== "number" ||
		(value.temperature !== null && typeof value.temperature !== "number")
	) {
		return null;
	}
	const splates =
		typeof value.splates === "object" &&
		value.splates !== null &&
		typeof (value.splates as Record<string, unknown>).cpu === "number" &&
		typeof (value.splates as Record<string, unknown>).memory === "number" &&
		typeof (value.splates as Record<string, unknown>).bytes === "number"
			? {
					cpu: (value.splates as { cpu: number }).cpu,
					memory: (value.splates as { memory: number }).memory,
					bytes: (value.splates as { bytes: number }).bytes,
				}
			: null;
	return {
		kind: value.kind,
		cpu: value.cpu,
		memory: value.memory,
		load: value.load,
		cores: value.cores,
		temperature: value.temperature,
		splates,
	};
}

function asGovernorState(raw: unknown): GovernorState | null {
	if (typeof raw !== "object" || raw === null) {
		return null;
	}
	const value = raw as Record<string, unknown>;
	if (
		typeof value.mode !== "string" ||
		typeof value.settings !== "object" ||
		value.settings === null
	) {
		return null;
	}
	const settings = value.settings as Record<string, unknown>;
	if (
		typeof settings.flags !== "object" ||
		settings.flags === null ||
		typeof settings.lockouts !== "object" ||
		settings.lockouts === null
	) {
		return null;
	}
	return raw as GovernorState;
}

function summarizeGovernor(state: GovernorState): MachineGovernorSummary {
	const band = state.cpu?.band ?? "green";
	const memoryState = state.memory?.state ?? "normal";
	const held = Array.isArray(state.held) ? state.held.length : 0;
	const lowered = Array.isArray(state.lowered) ? state.lowered.length : 0;
	const tripped = state.breaker?.tripped === true;
	const skipBusyApprovals = flagActive(state, "skipBusyApprovals");
	const throttling =
		state.mode === "active" &&
		(lowered > 0 ||
			held > 0 ||
			memoryState === "constrained" ||
			memoryState === "critical" ||
			band === "over" ||
			band === "hot");
	return {
		mode: state.mode,
		skipBusyApprovals,
		band,
		memoryState,
		held,
		lowered,
		tripped,
		throttling,
	};
}

function delayNote(summary: MachineGovernorSummary): string | null {
	if (!summary.throttling) {
		return null;
	}
	const parts: string[] = [];
	if (summary.lowered > 0) {
		parts.push(`${summary.lowered} on efficiency cores`);
	}
	if (summary.held > 0) {
		parts.push(
			`${summary.held} ${summary.held === 1 ? "start" : "starts"} held`,
		);
	}
	if (
		summary.memoryState === "constrained" ||
		summary.memoryState === "critical"
	) {
		parts.push(`memory ${summary.memoryState}`);
	}
	if (
		parts.length === 0 &&
		(summary.band === "over" || summary.band === "hot")
	) {
		parts.push(`CPU ${summary.band} target`);
	}
	return `${parts.join(", ")}; commands may run slower while throttled`;
}

function readingLine(reading: MachineReading): string {
	const temperature =
		reading.temperature === null
			? ""
			: `, ${Math.round(reading.temperature)}°C`;
	return `CPU ${percent(reading.cpu)}, memory ${percent(reading.memory)}, load ${reading.load.toFixed(1)} on ${reading.cores} cores${temperature}`;
}

function percent(share: number): string {
	return `${Math.round(share * 100)}%`;
}
