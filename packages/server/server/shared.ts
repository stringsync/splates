// What the other modules build on, apart from the server itself, so using it
// never loads the whole process.

export type { EventSink, StreamWatcher } from "./host-gate";
export {
	body,
	eventStream,
	fileResponse,
	fileStreamResponse,
	HostGate,
	hostname,
	isLocal,
	json,
	LOOPBACK,
	MEDIA_TYPES,
	refuse,
	revealCommand,
	uploads,
} from "./host-gate";
export { installedVersion } from "./installed-version";
export { DEFAULT_PORT } from "./ports";
export type { DevMachine, Handler, Project, Served } from "./project";
export type { ProjectWatch } from "./project-watch";
export type { Behind, Release, Stuck } from "./release";
export { RUNNING } from "./release";
export type { SplatesDeps } from "./runtime-deps";
export { projectSkills } from "./skills";
export type { Connection } from "./sockets";
export { CONNECTIONS } from "./sockets";
export { RESTART, SERVING } from "./supervise";
export type {
	LockHold,
	PlacedAcquireOptions,
	PlacedLock,
} from "./ticketed-lock";
export {
	BESIDE_GATE_NICE,
	CHECKED_COMMIT,
	GATE_DEADLINE,
	GATE_PHASES,
	PREMERGE_HELD,
	PREMERGE_HOLD_MS,
	premergeLockOfProject,
	RECENT_FAILED_FILES,
} from "./timed-lock";
