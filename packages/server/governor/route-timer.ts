/**
 * Keeps page API times between samples. `HostGate` tells it of each read
 * it answers; the sampler drains it once a second.
 */
export class RouteTimer {
	#times: number[] = [];

	timed(ms: number): void {
		// A page polling hard cannot grow it without bound between ticks.
		if (this.#times.length < 10_000) {
			this.#times.push(ms);
		}
	}

	drain(): number[] {
		const drained = this.#times;
		this.#times = [];
		return drained;
	}
}
