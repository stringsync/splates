/** Values kept by the minute they came in, for the last few minutes only. */
export class MinuteSeries {
	readonly #minutes = new Map<number, number[]>();
	#first: number | null = null;

	constructor(private readonly keep: number) {}

	add(at: number, value: number): void {
		const minute = Math.floor(at / 60_000);
		this.#first ??= minute;
		const values = this.#minutes.get(minute);
		if (values === undefined) {
			this.#minutes.set(minute, [value]);
		} else {
			values.push(value);
		}
		for (const kept of this.#minutes.keys()) {
			if (kept <= minute - this.keep - 1) {
				this.#minutes.delete(kept);
			}
		}
	}

	/** Whether the series has run through the `count` whole minutes before `now`'s. */
	covers(now: number, count: number): boolean {
		return (
			this.#first !== null && this.#first <= Math.floor(now / 60_000) - count
		);
	}

	/** The `count` whole minutes before `now`'s, oldest first: an empty one where nothing came in. */
	last(now: number, count: number): number[][] {
		if (!this.covers(now, count)) {
			return Array.from({ length: count }, () => []);
		}
		const current = Math.floor(now / 60_000);
		return Array.from(
			{ length: count },
			(_, at) => this.#minutes.get(current - count + at) ?? [],
		);
	}

	clear(): void {
		this.#minutes.clear();
		this.#first = null;
	}
}
