import { WindowBackgroundObserver } from "core/browser";
import { Duration, SystemTimer, SystemWallClock } from "core/time";
import { useEffect, useState } from "react";
import { type BuddyPose, MOMENTS } from "./buddy-pose";
import { useNow } from "./hooks/use-now";

const wallClock = new SystemWallClock();

/** How long `passed` or `stuck` shows before Buddy settles back to work. */
export const MOMENT = Duration.ms(1600);

/** How long Buddy stays idle before it naps. */
export const NAP = Duration.mins(20);

/** What plays once as Buddy arrives at a pose. */
export type Moment = "hop" | "wake" | "passed" | "stuck";

/** The moment arriving at `next` from `previous` plays, if any. */
export function momentOf(
	previous: BuddyPose | undefined,
	next: BuddyPose,
): Moment | null {
	if (previous === undefined || previous === next) {
		return null;
	}
	if (next === "merged") {
		return "hop";
	}
	if (next === "idle" && previous === "napping") {
		return "wake";
	}
	return next === "passed" || next === "stuck" ? next : null;
}

/**
 * The pose Buddy shows for `state` and the moment it plays: a moment only on
 * a real change of pose, never on mount alone, and `passed` or `stuck`
 * settling to `working` once their moment is over.
 */
export function useMoment(
	state: BuddyPose,
	track: string | undefined,
): { pose: BuddyPose; moment: Moment | null } {
	const [seen, setSeen] = useState(() => ({
		state,
		moment: momentOf(
			track === undefined ? undefined : remembered.get(track),
			state,
		),
	}));
	let current = seen;
	if (seen.state !== state) {
		current = { state, moment: momentOf(seen.state, state) };
		setSeen(current);
	}
	useEffect(() => {
		if (track !== undefined) {
			remember(track, state);
		}
	}, [track, state]);
	const settling = current.moment !== null && MOMENTS.has(state);
	useEffect(() => {
		if (!settling) {
			return;
		}
		const timer = new SystemTimer().setTimeout(
			() =>
				setSeen((last) =>
					last.state === state ? { state, moment: null } : last,
				),
			MOMENT,
		);
		return () => timer.dispose();
	}, [settling, state]);
	return {
		pose: MOMENTS.has(state) && current.moment === null ? "working" : state,
		moment: current.moment,
	};
}

/**
 * Whether an idle Buddy, idle since `since` (epoch ms), has dozed off: after
 * `NAP` with nothing happening, until the user comes back to the page.
 */
export function useNapping(idle: boolean, since: number | null): boolean {
	const now = useNow(idle && since !== null, Duration.mins(1));
	const [woke, setWoke] = useState<number | null>(null);
	const napping =
		idle && since !== null && now - Math.max(since, woke ?? since) >= NAP.ms;
	useEffect(() => {
		if (!napping) {
			return;
		}
		const observer = new WindowBackgroundObserver();
		observer.events.on("change", () => {
			if (!observer.isBackgrounded()) {
				setWoke(wallClock.now());
			}
		});
		return () => observer.dispose();
	}, [napping]);
	return napping;
}

// The live Buddy's last pose per track. Rows come and go as a turn moves on
// (its work row, then the footer under the reply), so the pose it left lives
// here rather than in any one row; only the latest turn's track is read.
const remembered = new Map<string, BuddyPose>();
const REMEMBERED = 64;

function remember(track: string, pose: BuddyPose): void {
	remembered.delete(track);
	remembered.set(track, pose);
	if (remembered.size > REMEMBERED) {
		const oldest = remembered.keys().next().value;
		if (oldest !== undefined) {
			remembered.delete(oldest);
		}
	}
}
