import { useSyncExternalStore } from "react";
import { RecRunning } from "./rec-running";

const SHARED = new RecRunning();

/** Whether rec has a session open; false until the server says. */
export function useRecRunning(): boolean {
	return useSyncExternalStore(SHARED.subscribe, SHARED.isRunning, () => false);
}
