import { messageOf } from "core/error";
import type { Logger } from "core/log";
import { Duration } from "core/time";

/**
 * Posts `{ name, dir }` to a caller-supplied HTTP endpoint once a clip finishes
 * processing. Failures are logged and swallowed so a broken listener never fails
 * or blocks a saved recording.
 */
export class ProcessedCallback {
	private readonly token: string | undefined;
	private readonly timeout: Duration;

	constructor(
		private readonly url: string,
		private readonly log: Logger,
		opts: ProcessedCallbackOptions = {},
	) {
		this.token = opts.token;
		this.timeout = opts.timeout ?? DEFAULT_TIMEOUT;
	}

	/** Notifies the configured URL that the session at `dir` finished processing. */
	async notify(name: string, dir: string): Promise<void> {
		const headers: Record<string, string> = {
			"content-type": "application/json",
		};
		if (this.token !== undefined && this.token !== "") {
			headers.authorization = `Bearer ${this.token}`;
		}
		try {
			const response = await fetch(this.url, {
				method: "POST",
				headers,
				body: JSON.stringify({ name, dir }),
				signal: AbortSignal.timeout(this.timeout.ms),
			});
			if (!response.ok) {
				const body = (await response.text().catch(() => "")).trim();
				this.log.error(
					`post-processing callback for ${name} returned HTTP ${response.status}${body ? `: ${body}` : ""}`,
				);
			}
		} catch (error) {
			this.log.error(
				`post-processing callback for ${name} failed: ${messageOf(error)}`,
			);
		}
	}
}

export interface ProcessedCallbackOptions {
	/** Optional bearer token sent in the `Authorization` header. */
	token?: string;
	/** Request timeout; defaults to 10 seconds. */
	timeout?: Duration;
}

/** How long a post-processing callback POST may wait for a reply before timing out. */
const DEFAULT_TIMEOUT = Duration.secs(10);
