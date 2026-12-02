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

/** What `splates machine --json` prints. */
export interface MachineOutput extends MachineReading {
	status: "busy" | "not busy";
	busy: boolean;
}

/**
 * `splates machine`: asks the running splates server for its telemetry when
 * reachable, falling back to local OS sensors otherwise. Reports `busy` or
 * `not busy`.
 */
export async function printMachine(
	ctx: SplatesDeps,
	opts: MachineOptions,
): Promise<void> {
	const fromServer = await readServer(ctx, opts.dev ?? "");
	const reading = fromServer ?? (await readLocal(ctx));
	const busy = strained(reading);
	if (opts.json) {
		const out: MachineOutput = {
			status: busy ? "busy" : "not busy",
			busy,
			...reading,
		};
		ctx.log.info(JSON.stringify(out));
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
): Promise<MachineReading | null> {
	const url =
		dev || ctx.ps.env("SPLATES_DEV") || `http://localhost:${DEFAULT_PORT}`;
	const send = ctx.fetch ?? fetch;
	return asMachineReading(
		await fetchJson(send, new URL("/api/machine", url).toString()),
	);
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
