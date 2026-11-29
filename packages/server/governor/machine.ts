import os from "node:os";
import type { MachineSensors, ProcessUse } from "../workers";
import type { HostTelemetry } from "./telemetry";

/**
 * The machine as the host telemetry last read it, for a `Machine`: the page,
 * the busy checks and the queue's hold all read the one sampler rather than
 * each sampling on its own. Memory is the share apps and the system hold,
 * as it always was, and splates's own use is every process the ledger puts
 * in a workload.
 */
export class TelemetrySensors implements MachineSensors {
	readonly platform = process.platform;

	constructor(
		private readonly telemetry: HostTelemetry,
		private readonly hot: () => Promise<number | null>,
	) {}

	cpu(): number | null {
		return this.telemetry.latest()?.smoothed ?? null;
	}

	cpus() {
		const times =
			this.telemetry.coreTimes() ?? os.cpus().map((each) => each.times);
		return times.map((each) => ({ times: each }));
	}

	loadavg(): number[] {
		return os.loadavg();
	}

	freemem(): number {
		const memory = this.telemetry.latest()?.memory;
		return memory === undefined
			? os.freemem()
			: Math.max(memory.total - memory.held, 0);
	}

	totalmem(): number {
		return this.telemetry.latest()?.memory.total ?? os.totalmem();
	}

	temperature(): Promise<number | null> {
		return this.hot();
	}

	async splates(): Promise<ProcessUse[] | null> {
		const processes = this.telemetry.processes();
		return (
			processes?.map(({ pid, cpu, memory }) => ({ pid, cpu, memory })) ?? null
		);
	}
}
