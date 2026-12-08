import {
	IDLE_MS,
	type ProbeState,
	type SignalOverview,
	type SignalProbe,
} from "./types";

const ON: readonly ProbeState[] = ["idle", "running"];

/** Whether `probe` still idles or runs. */
export function isOn(probe: SignalProbe): boolean {
	return ON.includes(probe.state);
}

/**
 * Whether something still listens to `signal` or can fire it: a live
 * subscriber, a user-paused automation (pausing without a server notice is the
 * person's choice), a running probe, or a removal deadline someone set.
 */
export function listening(signal: SignalOverview): boolean {
	return (
		(signal.probe !== null && isOn(signal.probe)) ||
		signal.expiresAt !== undefined ||
		signal.subscribers.some(
			(each) =>
				each.live || (each.state === "paused" && each.reason === undefined),
		)
	);
}

/**
 * Whether cleanup should hide `signal`: nothing listens to it or can fire it,
 * and nothing has happened on it for `IDLE_MS`.
 */
export function idle(signal: SignalOverview, now: number): boolean {
	if (listening(signal)) {
		return false;
	}
	const last = [
		signal.raises[0]?.at ?? "",
		signal.probe?.endedAt ?? signal.probe?.startedAt ?? "",
		...signal.subscribers.map((each) => each.endedAt ?? ""),
	].reduce((most, each) => (most > each ? most : each), "");
	return last < new Date(now - IDLE_MS).toISOString();
}
