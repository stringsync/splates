import {
	Duration,
	SystemTimer,
	SystemWallClock,
	type Timer,
	type WallClock,
} from "core/time";

/** Settings for retrying transient HTTP responses. */
export interface RetryBackoffOptions {
	/** Total attempts including the first request; 4 by default. */
	tries?: number;
	/** Wait before the first retry, doubled on each retry after; 1s by default. */
	backoff?: Duration;
	/** Longest wait allowed before giving up and returning the refusal; 30s by default. */
	maxWait?: Duration;
	/** Schedules waits between tries; real time when not given. */
	timer?: Timer;
	/** Reads the current time for HTTP-date `Retry-After` headers; real clock when not given. */
	wallClock?: WallClock;
	/** Produces jitter in `[0, 1)`; `Math.random` when not given. */
	random?: () => number;
}

/** Controls for one retried run. */
export interface RetryRunOptions {
	/** Cancels pending waits when signalled. */
	signal?: AbortSignal;
}

const DEFAULT_TRIES = 4;
const DEFAULT_BACKOFF = Duration.secs(1);
const DEFAULT_MAX_WAIT = Duration.secs(30);

/**
 * Retries 429 and 5xx HTTP responses, honoring `Retry-After` (seconds or HTTP-date)
 * or falling back to exponential backoff with 50% jitter, bounded by `maxWait`.
 */
export class RetryBackoff {
	private readonly tries: number;
	private readonly backoff: Duration;
	private readonly maxWait: Duration;
	private readonly timer: Timer;
	private readonly wallClock: WallClock;
	private readonly random: () => number;

	constructor(opts: RetryBackoffOptions = {}) {
		this.tries = Math.max(1, opts.tries ?? DEFAULT_TRIES);
		this.backoff = opts.backoff ?? DEFAULT_BACKOFF;
		this.maxWait = opts.maxWait ?? DEFAULT_MAX_WAIT;
		this.timer = opts.timer ?? new SystemTimer();
		this.wallClock = opts.wallClock ?? new SystemWallClock();
		this.random = opts.random ?? Math.random;
	}

	/**
	 * Calls `send` up to `tries` times while responses are retryable and within
	 * `maxWait`, cancelling unread bodies before waiting and aborting cleanly on `signal`.
	 */
	async run(
		send: () => Promise<Response>,
		opts: RetryRunOptions = {},
	): Promise<Response> {
		if (opts.signal?.aborted) {
			throw opts.signal.reason;
		}
		let response = await send();
		for (let retry = 0; retry < this.tries - 1; retry++) {
			const delay = this.delayFor(response, retry);
			if (delay === undefined) {
				break;
			}
			// Unread, the body would hold the connection open through the wait.
			await response.body?.cancel();
			await this.wait(delay, opts.signal);
			response = await send();
		}
		return response;
	}

	/**
	 * How long to wait before trying again (counting retries from 0), or
	 * `undefined` when the status is not retryable or the delay exceeds `maxWait`.
	 */
	delayFor(response: Response, retry: number): Duration | undefined {
		if (response.status !== 429 && response.status < 500) {
			return undefined;
		}
		const base = this.backoff.multiply(2 ** retry);
		const delay =
			this.retryAfter(response) ??
			base.multiply(0.5).add(base.multiply(0.5 * this.random()));
		return delay.isGreaterThan(this.maxWait) ? undefined : delay;
	}

	private retryAfter(response: Response): Duration | undefined {
		const raw = response.headers.get("retry-after")?.trim();
		if (raw === undefined || raw === "") {
			return undefined;
		}
		const seconds = Number(raw);
		if (Number.isFinite(seconds)) {
			return Duration.secs(Math.max(0, seconds));
		}
		const timestamp = Date.parse(raw);
		if (Number.isFinite(timestamp)) {
			return Duration.ms(Math.max(0, timestamp - this.wallClock.now()));
		}
		return undefined;
	}

	private wait(
		delay: Duration,
		signal: AbortSignal | undefined,
	): Promise<void> {
		return new Promise((resolve, reject) => {
			if (signal?.aborted) {
				reject(signal.reason);
				return;
			}
			const abort = () => {
				timeout.dispose();
				reject(signal?.reason);
			};
			const timeout = this.timer.setTimeout(() => {
				signal?.removeEventListener("abort", abort);
				resolve();
			}, delay);
			signal?.addEventListener("abort", abort, { once: true });
		});
	}
}
