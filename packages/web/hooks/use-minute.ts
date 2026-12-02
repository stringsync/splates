import { Duration, SystemTimer, SystemWallClock } from "core/time";
import { useEffect, useState } from "react";

const wallClock = new SystemWallClock();

/** The clock, as epoch ms, moving each minute. */
export function useMinute(): number {
	const [now, setNow] = useState(() => wallClock.now());
	useEffect(() => {
		const tick = new SystemTimer().setInterval(
			() => setNow(wallClock.now()),
			Duration.mins(1),
		);
		return () => tick.dispose();
	}, []);
	return now;
}
