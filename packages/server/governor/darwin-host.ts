import { dlopen, FFIType, ptr } from "bun:ffi";
import os from "node:os";
import { darwinMemory } from "../workers";
import { OsHostProbe } from "./os-host";
import type { HostProbe, MemoryReading } from "./probe";

/**
 * The host as macOS counts it: CPU per core through `os`, performance cores
 * from `sysctl`, and memory with pressure, swap and the compressor natively,
 * falling back to `os` when the kernel will not say.
 */
export class DarwinHostProbe implements HostProbe {
	readonly #fallback = new OsHostProbe();
	#performanceCores: number | null | undefined = undefined;

	cpus() {
		return this.#fallback.cpus();
	}

	memory(): MemoryReading {
		return darwinMemory(os.totalmem()) ?? this.#fallback.memory();
	}

	/** Logical performance cores (`hw.perflevel0.logicalcpu`), cached once; null where unreadable. */
	performanceCores(): number | null {
		if (this.#performanceCores === undefined) {
			this.#performanceCores = readPerformanceCores();
		}
		return this.#performanceCores;
	}
}

let opened: ReturnType<typeof open> | null = null;

function readPerformanceCores(): number | null {
	try {
		opened ??= open();
		const value = new Int32Array(1);
		const size = new BigUint64Array([BigInt(value.byteLength)]);
		const ok =
			opened.sysctlbyname(
				ptr(Buffer.from("hw.perflevel0.logicalcpu\0")),
				ptr(value),
				ptr(size),
				null,
				0n,
			) === 0;
		const count = value[0] ?? 0;
		return ok && count > 0 ? count : null;
	} catch {
		return null;
	}
}

/** Opened on the first reading, never on import, so Linux never tries. */
function open() {
	return dlopen("/usr/lib/libSystem.B.dylib", {
		sysctlbyname: {
			args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
			returns: FFIType.i32,
		},
	}).symbols;
}
