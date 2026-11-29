/**
 * The CPU this thread has used, in ms: user plus system time from
 * `process.threadCpuUsage()`. Unlike wall time it does not grow while the
 * thread awaits a subprocess or waits for a core on a busy host, and
 * unlike `process.cpuUsage()` it leaves out the runtime's other threads.
 */
export function threadCpu(): number {
	const { user, system } = process.threadCpuUsage();
	return (user + system) / 1000;
}
