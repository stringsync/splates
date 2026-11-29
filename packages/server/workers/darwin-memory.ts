import { dlopen, FFIType, ptr } from "bun:ffi";

/**
 * The machine's memory as macOS counts it, or null when the kernel will not
 * say: what is held and available, the compressor, swap and the pressure
 * level, none of it needing root.
 */
export function darwinMemory(total: number) {
	opened ??= open();
	const stats = new Uint32Array(WORDS);
	const count = new Uint32Array([WORDS]);
	const failed = opened.host_statistics64(
		opened.mach_host_self(),
		HOST_VM_INFO64,
		ptr(stats),
		ptr(count),
	);
	if (failed !== 0) {
		return null;
	}
	const page = opened.getpagesize();
	const pages = vmPages(stats);
	const level = new Int32Array(1);
	const swap = new BigUint64Array(4);
	return {
		total,
		held: Math.min(pages.held * page, total),
		available: Math.min(pages.available * page, total),
		compressed: pages.compressor * page,
		purgeable: pages.purgeable * page,
		swap: sysctl("vm.swapusage", swap) ? swapOf(swap) : null,
		counters: {
			swapins: pages.swapins,
			swapouts: pages.swapouts,
			compressions: pages.compressions,
			decompressions: pages.decompressions,
			pageouts: pages.pageouts,
		},
		pressure: sysctl("kern.memorystatus_vm_pressure_level", level)
			? pressureOf(level[0] ?? 0)
			: null,
	};
}

/** `HOST_VM_INFO64`, and the size of `vm_statistics64` in 32-bit words. */
const HOST_VM_INFO64 = 4;
const WORDS = 40;

/** Where each count sits in `vm_statistics64`, in 32-bit words. */
const FREE = 0;
const INACTIVE = 2;
const WIRED = 3;
const PAGEOUTS = 10;
const PURGEABLE = 22;
const DECOMPRESSIONS = 24;
const COMPRESSIONS = 26;
const SWAPINS = 28;
const SWAPOUTS = 30;
const COMPRESSOR = 32;
const ANONYMOUS = 35;

/** `kern.memorystatus_vm_pressure_level`'s values. */
const PRESSURE: Record<number, "normal" | "warn" | "critical"> = {
	1: "normal",
	2: "warn",
	4: "critical",
};

/**
 * The pages apps and the system hold, from a `vm_statistics64`: the sum
 * Activity Monitor calls Memory Used.
 */
export function heldPages(stats: Uint32Array): number {
	// App memory, then wired and compressed. File cache stays out: macOS
	// reclaims it on demand and fills free memory with it, which leaves
	// `os.freemem()` near nothing on a machine with plenty to spare.
	const anonymous = (stats[ANONYMOUS] ?? 0) - (stats[PURGEABLE] ?? 0);
	return (
		Math.max(anonymous, 0) + (stats[WIRED] ?? 0) + (stats[COMPRESSOR] ?? 0)
	);
}

/**
 * The bytes of the machine's `total` not held by apps and the system, or null
 * when the kernel will not say.
 */
export function darwinAvailable(total: number): number | null {
	opened ??= open();
	const stats = new Uint32Array(WORDS);
	const count = new Uint32Array([WORDS]);
	const failed = opened.host_statistics64(
		opened.mach_host_self(),
		HOST_VM_INFO64,
		ptr(stats),
		ptr(count),
	);
	if (failed !== 0) {
		return null;
	}
	return Math.max(total - heldPages(stats) * opened.getpagesize(), 0);
}

/** The counts of a `vm_statistics64` the host telemetry reads, in pages. */
export function vmPages(stats: Uint32Array) {
	const word = (at: number) => stats[at] ?? 0;
	// A 64-bit counter, little-endian, as two words.
	const long = (at: number) => word(at) + word(at + 1) * 2 ** 32;
	return {
		held: heldPages(stats),
		// What macOS gives back without paging anything out. The kernel's free
		// count already holds the speculative pages, which `vm_stat` takes out.
		available: word(FREE) + word(INACTIVE) + word(PURGEABLE),
		purgeable: word(PURGEABLE),
		compressor: word(COMPRESSOR),
		pageouts: long(PAGEOUTS),
		decompressions: long(DECOMPRESSIONS),
		compressions: long(COMPRESSIONS),
		swapins: long(SWAPINS),
		swapouts: long(SWAPOUTS),
	};
}

/** `kern.memorystatus_vm_pressure_level` as a name, or null for one unknown. */
export function pressureOf(
	level: number,
): "normal" | "warn" | "critical" | null {
	return PRESSURE[level] ?? null;
}

/** An `xsw_usage` from `vm.swapusage`: total, then free, then used, in bytes. */
export function swapOf(usage: BigUint64Array): { used: number; total: number } {
	return { total: Number(usage[0] ?? 0n), used: Number(usage[2] ?? 0n) };
}

/** Reads sysctl `name` into `into`; whether it could. */
function sysctl(name: string, into: Int32Array | BigUint64Array): boolean {
	opened ??= open();
	const size = new BigUint64Array([BigInt(into.byteLength)]);
	return (
		opened.sysctlbyname(
			ptr(Buffer.from(`${name}\0`)),
			ptr(into),
			ptr(size),
			null,
			0n,
		) === 0
	);
}

let opened: ReturnType<typeof open> | null = null;

/** Opened on the first reading, never on import, so Linux never tries. */
function open() {
	return dlopen("/usr/lib/libSystem.B.dylib", {
		mach_host_self: { args: [], returns: FFIType.u32 },
		getpagesize: { args: [], returns: FFIType.i32 },
		host_statistics64: {
			args: [FFIType.u32, FFIType.i32, FFIType.ptr, FFIType.ptr],
			returns: FFIType.i32,
		},
		sysctlbyname: {
			args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
			returns: FFIType.i32,
		},
	}).symbols;
}
