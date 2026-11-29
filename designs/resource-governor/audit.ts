// biome-ignore-all lint/style/useNamingConvention: FFI symbols and C struct fields keep their C names
// Empirical macOS audit for the resource governor design. Run with bun.
import { dlopen, FFIType, ptr } from "bun:ffi";
import { spawn, spawnSync } from "bun";

const libc = dlopen("/usr/lib/libSystem.B.dylib", {
	proc_pid_rusage: {
		args: [FFIType.i32, FFIType.i32, FFIType.ptr],
		returns: FFIType.i32,
	},
	proc_pidinfo: {
		args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32],
		returns: FFIType.i32,
	},
	mach_host_self: { args: [], returns: FFIType.u32 },
	host_statistics64: {
		args: [FFIType.u32, FFIType.i32, FFIType.ptr, FFIType.ptr],
		returns: FFIType.i32,
	},
	host_processor_info: {
		args: [FFIType.u32, FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.ptr],
		returns: FFIType.i32,
	},
});

const RUSAGE_INFO_V6 = 6;
function rusage(pid: number) {
	const buf = new BigUint64Array(64);
	const rc = libc.symbols.proc_pid_rusage(pid, RUSAGE_INFO_V6, ptr(buf));
	if (rc !== 0) {
		return { rc };
	}
	// uuid = 2 u64, then fields in order
	const field = (i: number) => buf[2 + i];
	// timebase on Apple Silicon: 125/3 ns per tick
	const ns = (v: bigint) => (Number(v) * 125) / 3;
	return {
		rc,
		userMs: ns(field(0)) / 1e6,
		sysMs: ns(field(1)) / 1e6,
		residentMB: Number(field(6)) / 2 ** 20,
		footprintMB: Number(field(7)) / 2 ** 20,
		qosBackgroundMs: ns(field(20)) / 1e6,
		qosDefaultMs: ns(field(18)) / 1e6,
		runnableMs: ns(field(34)) / 1e6,
		// v5: ri_flags at 36; v6: ri_user_ptime 37, ri_system_ptime 38, ri_pinstructions 39, ri_pcycles 40, ri_energy_nj 41, ri_penergy_nj 42
		userPMs: ns(field(36)) / 1e6,
		sysPMs: ns(field(37)) / 1e6,
	};
}

function bsdinfo(pid: number) {
	const buf = new Uint8Array(136);
	const n = libc.symbols.proc_pidinfo(pid, 3, 0n, ptr(buf), 136);
	if (n <= 0) {
		return null;
	}
	const dv = new DataView(buf.buffer);
	return {
		ppid: dv.getUint32(16, true),
		uid: dv.getUint32(20, true),
		comm: new TextDecoder().decode(buf.slice(48, 64)).replace(/\0.*$/, ""),
		nice: dv.getInt32(116, true),
		startSec: Number(dv.getBigUint64(120, true)),
		startUsec: Number(dv.getBigUint64(128, true)),
	};
}

function vmstats() {
	// HOST_VM_INFO64 = 4, count = sizeof(vm_statistics64)/sizeof(int) = 38
	const buf = new Uint32Array(64);
	const count = new Uint32Array([38]);
	const rc = libc.symbols.host_statistics64(
		libc.symbols.mach_host_self(),
		4,
		ptr(buf),
		ptr(count),
	);
	const dv = new DataView(buf.buffer);
	return {
		rc,
		free: dv.getUint32(0, true),
		active: dv.getUint32(4, true),
		inactive: dv.getUint32(8, true),
		wire: dv.getUint32(12, true),
		compressorPages: dv.getUint32(128, true),
	};
}

function cpuTicks() {
	// HOST_CPU_LOAD_INFO = 3, count 4
	const buf = new Uint32Array(4);
	const count = new Uint32Array([4]);
	const rc = libc.symbols.host_statistics64(
		libc.symbols.mach_host_self(),
		3,
		ptr(buf),
		ptr(count),
	);
	return { rc, user: buf[0], system: buf[1], idle: buf[2], nice: buf[3] };
}

async function burnerRate(label: string, apply?: (pid: number) => void) {
	const p = spawn(
		[
			"bun",
			"-e",
			"let n=0;const end=Date.now()+3000;while(Date.now()<end){for(let i=0;i<1e5;i++)n+=i%7;}console.log(n)",
		],
		{ stdout: "pipe" },
	);
	if (apply) {
		apply(p.pid);
	}
	const before = cpuTicks();
	await Bun.sleep(2900);
	const r = rusage(p.pid);
	const after = cpuTicks();
	await p.exited;
	const busy =
		after.user +
		after.system +
		after.nice -
		(before.user + before.system + before.nice);
	const total = busy + (after.idle - before.idle);
	console.log(
		label,
		JSON.stringify({ ...r, hostBusyPct: Math.round((100 * busy) / total) }),
	);
}

console.log("self bsdinfo", bsdinfo(process.pid));
console.log("launchd bsdinfo", bsdinfo(1));
console.log("rusage launchd (other user)", rusage(1));
console.log("vm", vmstats());
const ps = spawnSync(["ps", "-o", "lstart=", "-p", String(process.pid)])
	.stdout.toString()
	.trim();
console.log("ps lstart self", ps);

await burnerRate("normal");
await burnerRate("taskpolicy -b", (pid) => {
	const r = spawnSync(["taskpolicy", "-b", "-p", String(pid)]);
	console.log("taskpolicy -b exit", r.exitCode, r.stderr.toString());
});
await burnerRate("-b then -B after 1s", (pid) => {
	spawnSync(["taskpolicy", "-b", "-p", String(pid)]);
	setTimeout(() => {
		const r = spawnSync(["taskpolicy", "-B", "-p", String(pid)]);
		console.log("taskpolicy -B exit", r.exitCode, r.stderr.toString());
	}, 1000);
});
await burnerRate("renice 20", (pid) => {
	const r = spawnSync(["renice", "20", "-p", String(pid)]);
	console.log("renice exit", r.exitCode);
});
await burnerRate("-t 2 -l 2 (io/latency tiers only)", (pid) => {
	const r = spawnSync(["taskpolicy", "-t", "2", "-l", "2", "-p", String(pid)]);
	console.log("taskpolicy -t/-l exit", r.exitCode, r.stderr.toString());
});
const other = spawnSync(["taskpolicy", "-b", "-p", "1"]);
console.log(
	"taskpolicy -b on launchd exit",
	other.exitCode,
	other.stderr.toString().trim(),
);
// child inheritance: does a child spawned after -b inherit background?
{
	const parent = spawn(
		[
			"sh",
			"-c",
			"sleep 1; bun -e 'let n=0;const end=Date.now()+1500;while(Date.now()<end){n++}' & wait",
		],
		{},
	);
	spawnSync(["taskpolicy", "-b", "-p", String(parent.pid)]);
	await Bun.sleep(1500);
	const kids = spawnSync(["pgrep", "-P", String(parent.pid)])
		.stdout.toString()
		.trim()
		.split("\n")
		.filter(Boolean)
		.map(Number);
	for (const k of kids) {
		console.log("child of backgrounded parent", k, rusage(k));
	}
	await parent.exited;
}

// 1) P-core share normal vs background
await burnerRate("normal-v2");
await burnerRate("bg-v2", (pid) => {
	spawnSync(["taskpolicy", "-b", "-p", String(pid)]);
});
// 2) existing child not affected when parent is backgrounded later
{
	const parent = spawn(
		[
			"sh",
			"-c",
			"bun -e 'const end=Date.now()+2500;while(Date.now()<end){}' & sleep 1; bun -e 'const end=Date.now()+1500;while(Date.now()<end){}' & wait",
		],
		{},
	);
	await Bun.sleep(300);
	spawnSync(["taskpolicy", "-b", "-p", String(parent.pid)]);
	await Bun.sleep(1800);
	const kids = spawnSync(["pgrep", "-P", String(parent.pid)])
		.stdout.toString()
		.trim()
		.split("\n")
		.filter(Boolean)
		.map(Number);
	for (const k of kids) {
		const b = bsdinfo(k);
		const r = rusage(k);
		console.log(
			"child",
			k,
			b?.startSec,
			"bgMs",
			r.qosBackgroundMs?.toFixed(0),
			"userMs",
			r.userMs?.toFixed(0),
		);
	}
	await parent.exited;
}
// 3) sampling cost
{
	const pids = spawnSync(["pgrep", "-U", String(process.getuid())])
		.stdout.toString()
		.trim()
		.split("\n")
		.map(Number);
	let t = performance.now();
	let ok = 0;
	for (const p of pids) {
		if (rusage(p).rc === 0) {
			ok++;
		}
		bsdinfo(p);
	}
	console.log(
		"ffi sample",
		pids.length,
		"pids ok",
		ok,
		"ms",
		(performance.now() - t).toFixed(1),
	);
	t = performance.now();
	spawnSync(["ps", "-axo", "pid,ppid,lstart,pcpu,rss"]);
	console.log("ps -ax ms", (performance.now() - t).toFixed(1));
}
