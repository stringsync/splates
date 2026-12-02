import type { Duration, Timer, WallClock } from "core/time";
import type {
	Jev,
	JevAnswer,
	JevAskOptions,
	JevReply,
	JevRequest,
} from "./jev";
import { RetryBackoff } from "./retry-backoff";

/** Configuration for `JevClient`. */
export interface JevClientOptions {
	/** As TypeSafe names it: `jev-latest`, `jev-preview`, or a version like `jev-1.13.0`. Defaults to `jev-latest`. */
	model?: string;
	/** Base URL serving `/v1/systemone`; `https://api.typesafe.ai` by default. */
	origin?: string;
	/** Label used in error messages instead of the URL; defaults to `model`. */
	name?: string;
	/** HTTP transport; `globalThis.fetch` when not given. */
	fetch?: typeof globalThis.fetch;
	/** Schedules waits between retries; real time when not given. */
	timer?: Timer;
	/** Reads the current time for HTTP-date `Retry-After` headers; real clock when not given. */
	wallClock?: WallClock;
	/** Total attempts including the first request; 4 by default. */
	tries?: number;
	/** Wait before the first retry, doubled on each retry after; 1s by default. */
	backoff?: Duration;
	/** Longest retry wait allowed before failing; 30s by default. */
	maxWait?: Duration;
}

const DEFAULT_MODEL = "jev-latest";
const DEFAULT_ORIGIN = "https://api.typesafe.ai";

/**
 * TypeSafe's Jev (System One) HTTP client. Retries 429 and 5xx responses with
 * `Retry-After` support, jittered exponential backoff, a maximum wait cap, and
 * `AbortSignal` cancellation.
 */
export class JevClient implements Jev {
	readonly model: string;
	private readonly url: string;
	private readonly name: string;
	private readonly fetcher: typeof globalThis.fetch;
	private readonly retry: RetryBackoff;

	constructor(
		/** A TypeSafe API key, sent as a bearer token. */
		private readonly token: string,
		opts: JevClientOptions = {},
	) {
		this.model = opts.model ?? DEFAULT_MODEL;
		this.url = `${(opts.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, "")}/v1/systemone`;
		this.name = opts.name ?? this.model;
		this.fetcher = opts.fetch ?? globalThis.fetch;
		this.retry = new RetryBackoff({
			tries: opts.tries,
			backoff: opts.backoff,
			maxWait: opts.maxWait,
			timer: opts.timer,
			wallClock: opts.wallClock,
		});
	}

	/** Sends `request` to `/v1/systemone` and parses the returned answers and usage. */
	async ask(request: JevRequest, opts: JevAskOptions = {}): Promise<JevReply> {
		const payload = JSON.stringify({
			model: this.model,
			state: request.state,
			questions: request.questions,
		});
		const response = await this.retry.run(
			() => this.send(payload, opts.signal),
			{ signal: opts.signal },
		);
		const text = await response.text();
		const body = parseJson(text);
		if (!response.ok) {
			throw new Error(
				`${this.name} answered ${response.status}: ${complaint(body) ?? (text.trim().slice(0, 200) || response.statusText)}`,
			);
		}
		return parseReply(body, this.name);
	}

	private send(
		payload: string,
		signal: AbortSignal | undefined,
	): Promise<Response> {
		return this.fetcher(this.url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${this.token}`,
				"content-type": "application/json",
			},
			body: payload,
			...(signal === undefined ? {} : { signal }),
		});
	}
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function parseReply(body: unknown, name: string): JevReply {
	if (!isRecord(body) || !isRecord(body.answers)) {
		throw new Error(`${name} answered with no answers in it`);
	}
	const answers: Record<string, JevAnswer> = {};
	for (const [id, raw] of Object.entries(body.answers)) {
		const answer = parseAnswer(raw);
		if (answer === undefined) {
			throw new Error(`${name} answered with an unreadable answer for "${id}"`);
		}
		answers[id] = answer;
	}
	const model = typeof body.model === "string" ? body.model : undefined;
	const inputTokens = readInputTokens(body);
	return {
		answers,
		...(inputTokens === undefined ? {} : { inputTokens }),
		...(model === undefined ? {} : { model }),
	};
}

function parseAnswer(raw: unknown): JevAnswer | undefined {
	if (typeof raw === "number" && Number.isFinite(raw)) {
		return { type: "noul", noul: raw };
	}
	if (!isRecord(raw)) {
		return undefined;
	}
	if (
		(raw.type === undefined || raw.type === "noul") &&
		typeof raw.noul === "number" &&
		Number.isFinite(raw.noul)
	) {
		return { type: "noul", noul: raw.noul };
	}
	if (
		raw.type === "choice" &&
		typeof raw.choice === "string" &&
		typeof raw.confidence === "number" &&
		Number.isFinite(raw.confidence)
	) {
		const probabilities = readProbabilities(raw.probabilities);
		if (probabilities !== undefined) {
			return {
				type: "choice",
				choice: raw.choice,
				confidence: raw.confidence,
				probabilities,
			};
		}
	}
	if (
		raw.type === "score" &&
		typeof raw.score === "number" &&
		Number.isFinite(raw.score) &&
		typeof raw.confidence === "number" &&
		Number.isFinite(raw.confidence)
	) {
		const probabilities = readProbabilities(raw.probabilities);
		if (probabilities !== undefined) {
			return {
				type: "score",
				score: raw.score,
				confidence: raw.confidence,
				probabilities,
			};
		}
	}
	return undefined;
}

function readProbabilities(value: unknown): Record<string, number> | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const out: Record<string, number> = {};
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry !== "number" || !Number.isFinite(entry)) {
			return undefined;
		}
		out[key] = entry;
	}
	return out;
}

function readInputTokens(body: Record<string, unknown>): number | undefined {
	if (!isRecord(body.usage)) {
		return undefined;
	}
	if (
		typeof body.usage.input_tokens === "number" &&
		Number.isFinite(body.usage.input_tokens)
	) {
		return body.usage.input_tokens;
	}
	if (
		typeof body.usage.prompt_tokens === "number" &&
		Number.isFinite(body.usage.prompt_tokens)
	) {
		return body.usage.prompt_tokens;
	}
	return undefined;
}

/** What an error reply says went wrong, in the places providers put it. */
function complaint(body: unknown): string | undefined {
	if (!isRecord(body)) {
		return undefined;
	}
	const first = Array.isArray(body.errors) ? body.errors[0] : undefined;
	for (const said of [
		isRecord(first) ? first.message : undefined,
		isRecord(body.error) ? body.error.message : body.error,
		body.message,
		body.detail,
	]) {
		if (typeof said === "string" && said !== "") {
			return said;
		}
	}
	return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
