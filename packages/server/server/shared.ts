// What the other modules build on, apart from the server itself, so using it
// never loads the whole process.

export { assets } from "./assets";
export type { EventSink, StreamWatcher } from "./http";
export {
	body,
	eventStream,
	fileResponse,
	HostGate,
	hostname,
	json,
	LOOPBACK,
	MEDIA_TYPES,
	refuse,
	uploads,
} from "./http";
export { DEFAULT_PORT } from "./ports";
export {
	BESIDE_GATE_NICE,
	CHECKED_COMMIT,
	GATE_DEADLINE,
	GATE_PHASES,
	leaseMarkerPath,
	PREMERGE_HELD,
	PREMERGE_HOLD_MS,
	PREMERGE_TIMEOUT_MS,
	premergeLockOfProject,
	projectRootOf,
	RECENT_FAILED_FILES,
} from "./premerge";
export type { DevMachine, Handler, Project, Served } from "./project";
export type { ProjectWatch } from "./project-watch";
export type { Behind, Release, Stuck } from "./release";
export { RUNNING } from "./release";
export type { SplatesDeps } from "./runtime-deps";
export { installedVersion, projectSkills } from "./skills";
export type { Connection } from "./sockets";
export { CONNECTIONS } from "./sockets";
export { RESTART, SERVING } from "./supervise";
export type { PlacedAcquireOptions, PlacedLock } from "./ticketed-lock";
