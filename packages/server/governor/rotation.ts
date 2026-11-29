import type { Starvation } from "./settings";
import type { Workload } from "./workload";

/** A tree the governor has lowered, or would have. */
export interface Lowered {
	workload: Workload;
	since: number;
	reason: string;
}

/**
 * Which trees are lowered, and for how long each has been within the
 * budget window, so none stays lowered past its stretch or its share of
 * the window, and one rotated out waits before it can be lowered again.
 */
export class Rotation {
	readonly #lowered = new Map<string, Lowered>();
	/** Each tree's past lowered stretches, `[from, to]`. */
	readonly #history = new Map<string, [number, number][]>();
	/** Trees rotated out, by when. */
	readonly #rotated = new Map<string, number>();

	/** What is lowered now, oldest first. */
	list(): Lowered[] {
		return [...this.#lowered.values()].sort(
			(first, second) => first.since - second.since,
		);
	}

	lower(workload: Workload, at: number, reason = ""): void {
		this.#lowered.set(workload.id, { workload, since: at, reason });
	}

	/** Puts `id` back, keeping its stretch in its history. */
	restore(id: string, at: number): void {
		const lowered = this.#lowered.get(id);
		if (lowered === undefined) {
			return;
		}
		this.#lowered.delete(id);
		const history = this.#history.get(id) ?? [];
		history.push([lowered.since, at]);
		this.#history.set(id, history);
	}

	/** Puts `id` back and keeps it from being lowered again for a while. */
	rotateOut(id: string, at: number): void {
		this.restore(id, at);
		this.#rotated.set(id, at);
	}

	/**
	 * The lowered trees whose stretch or budget is up at `at`, with which;
	 * forgets rotated trees whose wait is over.
	 */
	due(
		at: number,
		limits: Starvation,
	): { lowered: Lowered; stretch: number; overStretch: boolean }[] {
		for (const [id, when] of this.#rotated) {
			if (at - when >= (limits.lowerWindow - limits.lowerBudget) * 1000) {
				this.#rotated.delete(id);
			}
		}
		return this.list().flatMap((lowered) => {
			const stretch = at - lowered.since;
			const overStretch = stretch >= limits.lowerStretch * 1000;
			return overStretch ||
				this.#used(lowered.workload.id, at, limits) >= limits.lowerBudget * 1000
				? [{ lowered, stretch, overStretch }]
				: [];
		});
	}

	/** Whether `id` may be lowered at `at`. */
	eligible(id: string, at: number, limits: Starvation): boolean {
		return (
			!this.#lowered.has(id) &&
			!this.#rotated.has(id) &&
			this.#used(id, at, limits) < limits.lowerBudget * 1000
		);
	}

	clear(): void {
		this.#lowered.clear();
		this.#history.clear();
		this.#rotated.clear();
	}

	/** The ms `id` spent lowered within the budget window ending `at`. */
	#used(id: string, at: number, limits: Starvation): number {
		const from = at - limits.lowerWindow * 1000;
		const stretches = (this.#history.get(id) ?? []).filter(
			([, to]) => to > from,
		);
		this.#history.set(id, stretches);
		const lowered = this.#lowered.get(id);
		const open: [number, number][] =
			lowered === undefined ? [] : [[lowered.since, at]];
		return [...stretches, ...open].reduce(
			(sum, [start, end]) => sum + end - Math.max(start, from),
			0,
		);
	}
}
