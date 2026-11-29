import type { Ps } from "core/system";
import { type Environment, UNKNOWN_ENVIRONMENT } from "./contamination";

/** Reads the machine's thermal state and power source, which exclusive runs are judged by. */
export interface EnvironmentProbe {
	read(): Promise<Environment>;
}

/**
 * The thermal state and power source as `pmset` reports them on macOS, with
 * no root: a recorded thermal or performance warning, and whether power is
 * drawn from the battery. Elsewhere, and where `pmset` fails, both unknown.
 */
export class PmsetEnvironment implements EnvironmentProbe {
	constructor(private readonly ps: Ps) {}

	async read(): Promise<Environment> {
		if (this.ps.platform !== "darwin") {
			return UNKNOWN_ENVIRONMENT;
		}
		const [therm, batt] = await Promise.all([
			this.ps.spawnCapture(["pmset", "-g", "therm"]).catch(() => null),
			this.ps.spawnCapture(["pmset", "-g", "batt"]).catch(() => null),
		]);
		return {
			thermal:
				therm === null || therm.exitCode !== 0
					? null
					: thermalWarning(therm.stdout),
			battery:
				batt === null || batt.exitCode !== 0 ? null : onBattery(batt.stdout),
		};
	}
}

/** Whether `pmset -g therm` output records a thermal or performance warning. */
export function thermalWarning(output: string): boolean {
	// Quiet, each line says "No ... has been recorded"; a warning prints its level.
	if (/warning level\s*=\s*[1-9]/i.test(output)) {
		return true;
	}
	const limit = /CPU_Speed_Limit\s*=\s*(\d+)/i.exec(output)?.[1];
	return limit !== undefined && Number(limit) < 100;
}

/** Whether `pmset -g batt` output draws from the battery, or null when it says neither. */
export function onBattery(output: string): boolean | null {
	if (/drawing from 'Battery Power'/i.test(output)) {
		return true;
	}
	if (/drawing from 'AC Power'/i.test(output)) {
		return false;
	}
	return null;
}
