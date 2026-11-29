import type { Fs, Ps } from "core/system";
import { NoopActuator, type PriorityActuator } from "./actuator";
import { DarwinActuator } from "./darwin-actuator";
import { DarwinProcessProbe } from "./darwin-processes";
import { LinuxActuator } from "./linux-actuator";
import type { ProcessProbe } from "./probe";
import { PsProcessProbe } from "./ps-processes";

/**
 * The platform's process probe: libproc on macOS, `ps` (and `/proc` for
 * environments) elsewhere, and none on Windows.
 */
export function processProbeFor(ps: Ps, fs: Fs): ProcessProbe | null {
	switch (ps.platform) {
		case "darwin":
			return new DarwinProcessProbe();
		case "win32":
			return null;
		default:
			return new PsProcessProbe(ps, fs);
	}
}

/**
 * The platform's priority lever, reading through `probe`: `taskpolicy` on
 * macOS, `renice` on Linux, and one that changes nothing elsewhere.
 */
export function priorityActuatorFor(
	ps: Ps,
	fs: Fs,
	probe: ProcessProbe | null,
): PriorityActuator {
	if (ps.platform === "darwin" && probe !== null) {
		return new DarwinActuator(ps, probe);
	}
	if (ps.platform === "linux") {
		return new LinuxActuator(ps, fs);
	}
	return new NoopActuator(ps.platform);
}
