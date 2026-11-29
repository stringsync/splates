import type { Logger } from "core/log";
import type { Fs, Ps } from "core/system";
import type { Timer } from "core/time";
import type { Storage } from "../storage";
import { DarwinHostProbe } from "./darwin-host";
import { ProcessLedger } from "./ledger";
import { OsHostProbe } from "./os-host";
import { processProbeFor } from "./platform";
import type { HostProbe } from "./probe";
import { HostTelemetry } from "./telemetry";
import type { Root, Workload } from "./workload";

/** How often processes are read through `ps`, which costs a child process each time. */
const PS_EVERY = 5;

/** The splates server itself, with the supervisor it may run under. */
export const SERVER: Workload = {
	id: "server",
	kind: "server",
	class: "protected",
	label: "splates server",
	task: null,
};

export interface HostTelemetryOptions {
	ps: Ps;
	fs: Fs;
	timer: Timer;
	log: Logger;
	/** Machine storage, for the minute rollups; null keeps none. */
	storage: Storage | null;
	/** Whether `splates server` supervises this one, so its supervisor's tree is the server's. */
	supervised: boolean;
	/** The roots of every workload but the server's, as their spawners declare them. */
	roots: () => Promise<Root[]>;
}

/**
 * The server's one host telemetry, reading natively on macOS and through
 * `os` and `ps` elsewhere.
 */
export function hostTelemetry(opts: HostTelemetryOptions): HostTelemetry {
	const { ps, fs } = opts;
	const darwin = ps.platform === "darwin";
	const host: HostProbe = darwin ? new DarwinHostProbe() : new OsHostProbe();
	const processes = processProbeFor(ps, fs);
	const every = darwin ? 1 : PS_EVERY;
	const server = opts.supervised ? process.ppid : ps.pid;
	return new HostTelemetry({
		host,
		processes,
		ledger: new ProcessLedger({ probe: processes }),
		roots: async () => [
			{ pid: server, workload: SERVER },
			...(await opts.roots().catch(() => [])),
		],
		timer: opts.timer,
		now: () => Date.now(),
		storage: opts.storage,
		log: opts.log,
		every,
	});
}

/** What a conversation's workload root reads of it. */
export interface ConversationLike {
	readonly id: string;
	readonly pid: number | null;
	readonly state: {
		task: string | null;
		title: string | null;
		name: string | null;
	};
}

/** Each running agent's root: Normal, as the Scheduler starts them. */
export function conversationRoots(conversations: ConversationLike[]): Root[] {
	return conversations.flatMap((each) =>
		each.pid === null
			? []
			: [
					{
						pid: each.pid,
						workload: {
							id: `conversation:${each.id}`,
							kind: "conversation" as const,
							class: "normal" as const,
							label:
								each.state.title ??
								each.state.name ??
								each.state.task ??
								`Conversation ${each.id.slice(0, 8)}`,
							task: each.state.task,
						},
					},
				],
	);
}

/** Each running rig's root: Background, as the rig runner starts them. */
export function rigRoots(
	runs: { id: string; task: string; pid: number }[],
): Root[] {
	return runs.map((run) => ({
		pid: run.pid,
		workload: {
			id: `rig:${run.id}`,
			kind: "rig",
			class: "background",
			label: `Rig ${run.id}`,
			task: run.task,
		},
	}));
}
