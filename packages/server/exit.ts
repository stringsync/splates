import type { Deps, Middleware } from "core/cmd";

/** Exit codes are the API: an agent branches on these, not on prose. */
export const EXIT = {
	// Stable by contract: keep them as they are.
	usage: 1,
	conflict: 2,
	tests_failed: 3,
	lease_lost: 4,
	budget_exhausted: 5,
	lease_held: 6,
	dirty: 7,
	not_found: 8,
	hook_failed: 9,
	exists: 10,
	orphaned: 11,
	merge_failed: 12,
	already_removed: 13,
	timeout: 14,
	// 15 was `unread`, gone with the replies that waited to be read: never reuse it.
	blocked: 16,
	// 17 was `not_escalated`, gone with answering from the page: never reuse it.
	cycle: 18,
	outdated: 19,
	uninitialized: 20,
	too_large: 21,
	dismissed: 22,
	no_secret_store: 23,
	cloudflare: 24,
	requested: 25,
	slots_full: 26,
	slot_running: 27,
	not_granted: 28,
	// 29 was `agents_full`, gone with the cap on agents one agent started: never reuse it.
	migration_failed: 30,
	no_runner: 31,
	checks_failed: 32,
	// 33 was `locked`, gone with the conversation lock: never reuse it.
	// 34 was `unapproved`, gone with trust: never reuse it.
	review: 35,
} as const;

export type Reason = keyof typeof EXIT;

/**
 * A refusal, carrying the reason to branch on, a message to show, and any
 * data worth reporting with it. `exits` turns one into output and a status
 * code.
 */
export class Exit extends Error {
	constructor(
		readonly reason: Reason,
		message: string,
		readonly data: Record<string, unknown> = {},
	) {
		super(message);
	}
}

/**
 * How a command refuses. Every call site means "and go no further", which is
 * what the `never` return buys: the code below a `fail` is unreachable, and
 * TypeScript narrows accordingly.
 */
export function fail(
	reason: Reason,
	message: string,
	data: Record<string, unknown> = {},
): never {
	throw new Exit(reason, message, data);
}

/**
 * Decides what a refusal looks like (a machine-readable reason on stdout, a
 * human explanation on stderr) and is the only place that ends the process.
 * An agent branches on the first and reads the second.
 */
export function exits<C extends Deps>(
	codeOf: (reason: Reason, ctx: C) => number = (reason) => EXIT[reason],
): Middleware<C> {
	return async (ctx, next) => {
		try {
			await next(ctx);
		} catch (e) {
			if (!(e instanceof Exit)) {
				throw e;
			}
			ctx.log.info(JSON.stringify({ reason: e.reason, ...e.data }));
			ctx.log.error(e.message);
			ctx.ps.exit(codeOf(e.reason, ctx));
		}
	};
}
