import { aborts } from "core/abort";
import { Duration, SystemTimer } from "core/time";
import { SIGN_IN } from "../sign-in";
import { BUILD_GUARD } from "./build-guard";

const systemTimer = new SystemTimer();

export class ApiError extends Error {
	constructor(
		readonly reason: string,
		message: string,
	) {
		super(message);
	}
}

/**
 * `path` for the project this page shows: the one `?project=` names, or none
 * for the one `splates server` started in, unless `path` names one itself.
 * Given `project`, a slug, for that one instead, as for something of
 * another project's on this page. Every request the page makes goes
 * through here.
 */
export function scoped(path: string, project: string | null = null): string {
	const named = project ?? new URLSearchParams(location.search).get("project");
	if (named === null || named === "" || path.includes("project=")) {
		return path;
	}
	const query = new URLSearchParams({ project: named });
	return `${path}${path.includes("?") ? "&" : "?"}${query}`;
}

/**
 * How long the page waits on the server's answer to one request before it
 * gives up on it, so no read or action waits for good. A test shortens them.
 */
export const WAITS = {
	/** For any request the server answers at once, or nearly. */
	answer: Duration.secs(30),
	/** For one that sends files, which a slow connection takes a while to carry. */
	upload: Duration.mins(5),
	/** For one 16 MB chunk of a staged upload. */
	chunk: Duration.mins(2),
	/**
	 * For a page's code loaded when first opened. Apart from `answer`, so a test
	 * that gives reads a moment still gives the page's own code time to load.
	 */
	load: Duration.secs(30),
};

/** What `answered` takes beyond `fetch`'s own: how long to wait. */
export interface Answering extends RequestInit {
	/** How long the server has to answer; `WAITS.answer` unless given. */
	within?: Duration;
}

/**
 * `fetch`, given up on once the server takes longer than `within` to answer,
 * as an `ApiError` with reason `timeout`, so a caller says so beside the
 * control rather than spinning on. Every request the page awaits comes
 * through here.
 */
export async function answered(
	input: string,
	{ within = WAITS.answer, signal, ...init }: Answering = {},
): Promise<Response> {
	if (globalThis.navigator?.onLine === false) {
		throw new Error("No internet connection");
	}
	const timeout = expiring(within);
	let response: Response;
	try {
		response = await fetch(input, {
			...init,
			signal: signal
				? AbortSignal.any([signal, timeout.signal])
				: timeout.signal,
		});
	} catch (error) {
		if (!timeout.signal.aborted && !signal?.aborted) {
			void SIGN_IN.check({ force: true });
		}
		throw timedOut(error, timeout.signal, within);
	} finally {
		timeout.dispose();
	}
	SIGN_IN.observe(response);
	return BUILD_GUARD.check(response);
}

/**
 * Gives a request `within` to answer. Pass its signal to the request and call
 * `dispose` when finished to cancel the timeout.
 */
export function expiring(within: Duration): {
	readonly signal: AbortSignal;
	dispose(): void;
} {
	// Not a `using`: a phone's browser may lack `Symbol.dispose`, and `using`
	// then throws "Object not disposable" on every request.
	// `AbortSignal.timeout`'s own timer runs on after the answer, holding its
	// signal, the request and whatever awaited it until it fires: in a worker
	// of the page's tests, which make thousands of requests a minute, that
	// kept 30 s of tests' pages alive.
	const controller = new AbortController();
	const timer = systemTimer.setTimeout(
		() =>
			controller.abort(new DOMException("signal timed out", "TimeoutError")),
		within,
	);
	return {
		signal: controller.signal,
		dispose: () => timer.dispose(),
	};
}

/**
 * `waiting`, as `answered` gives up on a request, for one the page did not
 * start itself and so cannot abort, such as a read index.html began.
 */
export async function answeredFrom(
	waiting: Promise<Response>,
	within: Duration = WAITS.answer,
): Promise<Response> {
	const timeout = expiring(within);
	let response: Response;
	try {
		response = await aborts.race(timeout.signal, waiting);
	} catch (error) {
		if (!timeout.signal.aborted && globalThis.navigator?.onLine !== false) {
			void SIGN_IN.check({ force: true });
		}
		throw timedOut(error, timeout.signal, within);
	} finally {
		timeout.dispose();
	}
	SIGN_IN.observe(response);
	return BUILD_GUARD.check(response);
}

/** `error`, or the timeout's own `ApiError` when `timeout` caused it. */
function timedOut(error: unknown, timeout: AbortSignal, within: Duration) {
	return timeout.aborted
		? new ApiError("timeout", `no answer in ${seconds(within)}`)
		: error;
}

/** `within` as the page says it: "30s", or "5m" from a minute on. */
function seconds(within: Duration): string {
	if (within.ms < 1000) {
		return `${within.ms}ms`;
	}
	const secs = Math.round(within.ms / 1000);
	return secs >= 60 && secs % 60 === 0 ? `${secs / 60}m` : `${secs}s`;
}

/**
 * POSTs to `path` for this project, or as `init` says, answering with the
 * body, or throwing the refusal as an `ApiError`.
 */
export async function send(path: string, init: Answering): Promise<unknown> {
	const response = await answered(scoped(path), {
		method: "POST",
		within: init.body instanceof FormData ? WAITS.upload : WAITS.answer,
		...init,
	});
	const body = (await response.json().catch(() => ({}))) as {
		reason?: string;
		message?: string;
	};
	if (!response.ok) {
		throw new ApiError(
			body.reason ?? "error",
			body.message ??
				(response.status === 413
					? "too big to send"
					: `${path}: ${response.status}`),
		);
	}
	return body;
}

/** `send` with `body` as JSON, by `method`. */
export function sendJson(
	path: string,
	method: string,
	body: unknown,
	/** How long the server has to answer, for an action that takes it a while. */
	within?: Duration,
) {
	return send(path, {
		method,
		...(within === undefined ? {} : { within }),
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}
