import { Duration, SystemTimer, SystemWallClock } from "core/time";
import { useEffect, useState } from "react";

const wallClock = new SystemWallClock();

/** The clock, as epoch ms, moving `every` second, or as given, while `ticking`. */
export function useNow(ticking = true, every = Duration.secs(1)): number {
	const [now, setNow] = useState(() => wallClock.now());
	useEffect(() => {
		if (!ticking) {
			return;
		}
		setNow(wallClock.now());
		const tick = new SystemTimer().setInterval(
			() => setNow(wallClock.now()),
			every,
		);
		return () => tick.dispose();
	}, [ticking, every.ms]);
	return now;
}
