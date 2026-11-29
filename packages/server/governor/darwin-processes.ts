import { dlopen, FFIType, ptr } from "bun:ffi";
import type { Resource } from "core/disposable";
import type { ProcessProbe, ProcessRow, ProcessUsage } from "./probe";

/**
 * The server's user's processes, read through libproc with no root and no
 * child process: their tree in well under a millisecond, and the usage of
 * the few a workload holds. Buffers are made once and reused, since it runs
 * every second, and `ptr` is taken on each call, as the garbage collector
 * may move a small typed array's bytes.
 */
export class DarwinProcessProbe implements ProcessProbe, Resource {
	readonly #library = open();
	readonly #lib = this.#library.symbols;
	readonly #uid = process.getuid?.() ?? 0;
	readonly #timebase = timebaseOf(this.#lib);
	readonly #pids = new Int32Array(MOST_PIDS);
	readonly #info = new Uint32Array(BSDINFO_BYTES / 4);
	readonly #usage = new Uint32Array(RUSAGE_WORDS * 2);
	#args: Uint8Array | null = null;

	async list(): Promise<ProcessRow[] | null> {
		const lib = this.#lib;
		const bytes = lib.proc_listpids(
			PROC_UID_ONLY,
			this.#uid,
			ptr(this.#pids),
			this.#pids.byteLength,
		);
		if (bytes <= 0) {
			return null;
		}
		const rows: ProcessRow[] = [];
		for (const pid of this.#pids.subarray(0, bytes / 4)) {
			// One that ends between the listing and the read is left out.
			if (
				pid <= 0 ||
				lib.proc_pidinfo(
					pid,
					PROC_PIDTBSDINFO,
					0,
					ptr(this.#info),
					BSDINFO_BYTES,
				) !== BSDINFO_BYTES
			) {
				continue;
			}
			const info = bsdInfo(this.#info);
			if (info.uid === this.#uid) {
				rows.push({ pid, ppid: info.ppid, pgid: info.pgid, start: info.start });
			}
		}
		return rows;
	}

	async row(pid: number): Promise<ProcessRow | null> {
		if (
			pid <= 0 ||
			this.#lib.proc_pidinfo(
				pid,
				PROC_PIDTBSDINFO,
				0,
				ptr(this.#info),
				BSDINFO_BYTES,
			) !== BSDINFO_BYTES
		) {
			return null;
		}
		const info = bsdInfo(this.#info);
		return info.uid === this.#uid
			? { pid, ppid: info.ppid, pgid: info.pgid, start: info.start }
			: null;
	}

	usage(row: ProcessRow): ProcessUsage | null {
		// Read again, so a pid that ended and was taken since is not its usage.
		const lib = this.#lib;
		if (
			lib.proc_pidinfo(
				row.pid,
				PROC_PIDTBSDINFO,
				0,
				ptr(this.#info),
				BSDINFO_BYTES,
			) !== BSDINFO_BYTES ||
			bsdInfo(this.#info).start !== row.start ||
			lib.proc_pid_rusage(row.pid, RUSAGE_INFO_V6, ptr(this.#usage)) !== 0
		) {
			return null;
		}
		return rusageOf(this.#usage, this.#timebase);
	}

	async env(pid: number, name: string): Promise<string | null> {
		const lib = this.#lib;
		this.#args ??= new Uint8Array(argmax(lib));
		const mib = new Int32Array([CTL_KERN, KERN_PROCARGS2, pid]);
		const size = new BigUint64Array([BigInt(this.#args.byteLength)]);
		if (lib.sysctl(ptr(mib), 3, ptr(this.#args), ptr(size), null, 0) !== 0) {
			return null;
		}
		return envOf(this.#args.subarray(0, Number(size[0])), name);
	}

	dispose(): void {
		this.#library.close();
	}
}

/**
 * The fields of a `proc_bsdinfo` the ledger reads, from its 32-bit words:
 * parent, group, owner and start time. Words, not BigInts, as it is read
 * for every process every second.
 */
export function bsdInfo(info: Uint32Array) {
	const word = (at: number) => info[at] ?? 0;
	const long = (at: number) => word(at) + word(at + 1) * 2 ** 32;
	return {
		ppid: word(4),
		uid: word(5),
		pgid: word(25),
		start: long(30) * 1_000_000 + long(32),
	};
}

/**
 * The fields of a `rusage_info_v6` the ledger reads, from its 32-bit
 * words, its times turned from mach ticks into ns by `timebase`.
 */
export function rusageOf(
	usage: Uint32Array,
	timebase: { numer: number; denom: number },
): ProcessUsage {
	const field = (at: number) =>
		(usage[at * 2] ?? 0) + (usage[at * 2 + 1] ?? 0) * 2 ** 32;
	const ns = (ticks: number) => (ticks * timebase.numer) / timebase.denom;
	return {
		cpu: ns(field(USER) + field(SYSTEM)),
		memory: field(FOOTPRINT),
		background: ns(field(QOS_BACKGROUND)),
		runnable: ns(field(RUNNABLE)),
		performance: ns(field(USER_PERFORMANCE) + field(SYSTEM_PERFORMANCE)),
	};
}

/**
 * The value of `name` in a `KERN_PROCARGS2` buffer: argc, the executable's
 * path, padding, argc arguments and then the environment, each
 * NUL-terminated. Null when it is not there.
 */
export function envOf(args: Uint8Array, name: string): string | null {
	const view = new DataView(args.buffer, args.byteOffset, args.byteLength);
	if (args.byteLength < 4) {
		return null;
	}
	let argc = view.getInt32(0, true);
	let at = 4;
	const next = () => {
		const end = args.indexOf(0, at);
		const text = new TextDecoder().decode(
			args.subarray(at, end === -1 ? args.byteLength : end),
		);
		at = end === -1 ? args.byteLength : end + 1;
		return text;
	};
	next(); // The executable's path.
	while (at < args.byteLength && args[at] === 0) {
		at++;
	}
	while (argc-- > 0 && at < args.byteLength) {
		next();
	}
	const prefix = `${name}=`;
	while (at < args.byteLength) {
		const each = next();
		if (each === "") {
			return null;
		}
		if (each.startsWith(prefix)) {
			return each.slice(prefix.length);
		}
	}
	return null;
}

/** `proc_listpids`'s filter for one user's processes. */
const PROC_UID_ONLY = 4;
/** `proc_pidinfo`'s flavor for a `proc_bsdinfo`, and that struct's size. */
const PROC_PIDTBSDINFO = 3;
const BSDINFO_BYTES = 136;
/** `proc_pid_rusage`'s flavor for a `rusage_info_v6`, in 64-bit words with room. */
const RUSAGE_INFO_V6 = 6;
const RUSAGE_WORDS = 64;
/** `sysctl`'s path to a process's arguments and environment. */
const CTL_KERN = 1;
const KERN_PROCARGS2 = 49;
/** The most pids read at once, well past any one user's. */
const MOST_PIDS = 16_384;

/** Where each field sits in a `rusage_info_v6`, in 64-bit words, past its uuid. */
const USER = 2;
const SYSTEM = 3;
const FOOTPRINT = 9;
const QOS_BACKGROUND = 22;
const RUNNABLE = 36;
const USER_PERFORMANCE = 38;
const SYSTEM_PERFORMANCE = 39;

/** Mach ticks to ns: 125/3 on Apple Silicon, 1/1 on Intel. */
function timebaseOf(lib: Symbols) {
	const info = new Uint32Array(2);
	lib.mach_timebase_info(ptr(info));
	const [numer = 1, denom = 1] = info;
	return { numer, denom: denom === 0 ? 1 : denom };
}

/** `kern.argmax`: the most an argument and environment buffer holds. */
function argmax(lib: Symbols): number {
	const value = new Int32Array(1);
	const size = new BigUint64Array([4n]);
	const failed =
		lib.sysctlbyname(
			ptr(Buffer.from("kern.argmax\0")),
			ptr(value),
			ptr(size),
			null,
			0,
		) !== 0;
	return failed || (value[0] ?? 0) <= 0 ? 1 << 20 : (value[0] ?? 0);
}

/** Opened when a probe is made, never on import, so Linux never tries. */
function open() {
	return dlopen("/usr/lib/libSystem.B.dylib", {
		proc_listpids: {
			args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.i32],
			returns: FFIType.i32,
		},
		proc_pidinfo: {
			args: [
				FFIType.i32,
				FFIType.i32,
				FFIType.u64_fast,
				FFIType.ptr,
				FFIType.i32,
			],
			returns: FFIType.i32,
		},
		proc_pid_rusage: {
			args: [FFIType.i32, FFIType.i32, FFIType.ptr],
			returns: FFIType.i32,
		},
		mach_timebase_info: { args: [FFIType.ptr], returns: FFIType.i32 },
		sysctl: {
			args: [
				FFIType.ptr,
				FFIType.u32,
				FFIType.ptr,
				FFIType.ptr,
				FFIType.ptr,
				FFIType.u64_fast,
			],
			returns: FFIType.i32,
		},
		sysctlbyname: {
			args: [
				FFIType.ptr,
				FFIType.ptr,
				FFIType.ptr,
				FFIType.ptr,
				FFIType.u64_fast,
			],
			returns: FFIType.i32,
		},
	});
}

type Symbols = ReturnType<typeof open>["symbols"];
