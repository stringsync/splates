import os from "node:os";
import type { HostProbe, MemoryReading } from "./probe";

/**
 * The host through `os` alone, where nothing native reads it: no pressure,
 * swap or compressor, and free memory as `os.freemem()` counts it.
 */
export class OsHostProbe implements HostProbe {
	cpus() {
		return os.cpus().map(({ times }) => times);
	}

	memory(): MemoryReading {
		const total = os.totalmem();
		const free = os.freemem();
		return {
			total,
			available: free,
			held: Math.max(total - free, 0),
			compressed: null,
			purgeable: null,
			swap: null,
			counters: null,
			pressure: null,
		};
	}
}
