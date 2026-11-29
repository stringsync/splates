import type { Utilization } from "./windows";

/** Samples of one share, kept as a peak, a mean and one-minute means for the sustained figure. */
export class ShareSeries {
	#peak = 0;
	#sum = 0;
	#count = 0;
	#minute = -1;
	#minuteSum = 0;
	#minuteCount = 0;
	#sustained = 0;
	/** Whether a minute with enough samples has ended. */
	#settled = false;

	add(at: number, share: number): void {
		this.#peak = Math.max(this.#peak, share);
		this.#sum += share;
		this.#count += 1;
		const minute = Math.floor(at / 60_000);
		if (minute !== this.#minute) {
			this.#settleMinute();
			this.#minute = minute;
		}
		this.#minuteSum += share;
		this.#minuteCount += 1;
	}

	summary(): Utilization {
		const mean = this.#count === 0 ? 0 : this.#sum / this.#count;
		// A minute under way counts once it holds half a minute's samples; a
		// window too short for any counts its mean.
		const partial =
			this.#minuteCount >= 30 ? this.#minuteSum / this.#minuteCount : null;
		const minutes = [
			...(this.#settled ? [this.#sustained] : []),
			...(partial === null ? [] : [partial]),
		];
		return {
			peak: round3(this.#peak),
			sustained: round3(minutes.length === 0 ? mean : Math.max(...minutes)),
			mean: round3(mean),
		};
	}

	#settleMinute(): void {
		if (this.#minuteCount >= 30) {
			this.#settled = true;
			this.#sustained = Math.max(
				this.#sustained,
				this.#minuteSum / this.#minuteCount,
			);
		}
		this.#minuteSum = 0;
		this.#minuteCount = 0;
	}
}

function round3(value: number): number {
	return Math.round(value * 1000) / 1000;
}
