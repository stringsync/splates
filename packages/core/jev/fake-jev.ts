import type { Jev, JevAskOptions, JevReply, JevRequest } from "./jev";

/** How `FakeJev` answers each request: a fixed reply, an error to throw, or a callback. */
export type FakeJevResponder =
	| JevReply
	| Error
	| ((
			request: JevRequest,
			opts: JevAskOptions,
	  ) => JevReply | Promise<JevReply>);

/**
 * In-memory `Jev` test double. Records every request it receives in `requests`
 * and answers from a fixed reply, an error, or a callback.
 */
export class FakeJev implements Jev {
	readonly requests: JevRequest[] = [];

	constructor(private readonly responder: FakeJevResponder) {}

	async ask(request: JevRequest, opts: JevAskOptions = {}): Promise<JevReply> {
		if (opts.signal?.aborted) {
			throw opts.signal.reason;
		}
		this.requests.push(request);
		if (this.responder instanceof Error) {
			throw this.responder;
		}
		if (typeof this.responder === "function") {
			return this.responder(request, opts);
		}
		return {
			...this.responder,
			answers: { ...this.responder.answers },
		};
	}
}
