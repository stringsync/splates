import { useSyncExternalStore } from "react";
import { RigsRunning } from "./rigs-running";

const SHARED = new RigsRunning();

/** Whether any rig run has not exited; false until the server says. */
export function useRigsRunning(): boolean {
	return useSyncExternalStore(SHARED.subscribe, SHARED.isRunning, () => false);
}
