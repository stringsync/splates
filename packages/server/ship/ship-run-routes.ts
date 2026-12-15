import { z } from "zod";
import { type EventSink, eventStream } from "../server/host-gate";
import { ComposeError } from "./compose-error";
import { RunError } from "./run-error";
import { type RunEvent, SUPERVISE } from "./run-events";
import type { ShipChecks } from "./ship-checks";
import type { ShipComposer } from "./ship-composer";
import type { ShipEngine } from "./ship-engine";
import type { ShipFixes } from "./ship-fixes";
import { ShipStart } from "./ship-start";
import { waitingIn } from "./waiting";
import { PICK } from "./wire";

const PICKS = z.object({
	picks: z.array(PICK).min(1),
	supervise: SUPERVISE.optional(),
	autoApprove: z.boolean().optional(),
});
/** How many fixes to add to the supervisor's budget, or, negative, take back. */
const SUPERVISE_MORE = z.object({
	fixes: z
		.number()
		.int()
		.min(-20)
		.max(20)
		.refine((fixes) => fixes !== 0),
});
const AUTO_APPROVE = z.object({ on: z.boolean() });
const STEP = z.object({ target: z.string(), step: z.string() });
const SEND_TARGET = z.object({
	target: z.string(),
	/** The usual time in milliseconds of each slow step, by step id. */
	slow: z.record(z.string(), z.number().positive()).default({}),
});
const FIX_RETRY = STEP.extend({ task: z.string().min(1) });
const NOTE = z.object({
	task: z.string().min(1),
	text: z.string().trim().min(1),
	target: z.string().optional(),
	step: z.string().optional(),
	link: z.string().optional(),
});
const CHECKS = z.object({
	target: z.string().min(1),
	run: z.string().min(1).optional(),
});
const CHECKS_STATUS = z.object({
	tasks: z.array(z.number().int().positive()),
	since: z.number(),
});
const ANSWER = STEP.extend({ prompt: z.string(), value: z.unknown() });

const encoder = new TextEncoder();

/**
 * What the Ships page calls to start, watch and steer a ship:
 *
 * - `POST /api/ship/runs` with `{ picks, supervise? }` composes and starts a
 *   ship, supervised with `supervise.budget` fixes when given. Send
 *   it from the page: only the user starts a ship, so a request a browser
 *   did not send from the page is refused.
 * - `GET /api/ship/runs` every run, newest first, or with `?status=running`
 *   only the one under way, `?limit=n` the newest n; `GET /api/ship/runs/:id`
 *   one.
 * - `GET /api/ship/runs/:id/events` the run as it goes: a `state` event
 *   first, then a `run` event for each event of its file, which
 *   `applyRunEvent` folds into the state.
 * - `POST /api/ship/runs/:id/answer` with `{ target, step, prompt, value }`
 *   answers a waiting prompt; `POST /api/ship/runs/:id/retry` with
 *   `{ target, step }` sends a failed step round again.
 * - `POST /api/ship/runs/:id/supervise` with `{ fixes }` gives the run's
 *   supervisor that many more fixes, switching it on when it was off; from the
 *   page only, as the fixes spend the user's agents.
 * - `POST /api/ship/runs/:id/stop` ends the run's steps and records it as
 *   stopped; from the page only, as only the user stops a ship.
 * - `POST /api/ship/runs/:id/targets/:target/stop` stops that target alone,
 *   the rest of the run carrying on; from the page only.
 * - `POST /api/ship/runs/:id/auto-approve` with `{ on }` switches the run's
 *   auto-approving of confirm prompts on or off; from the page only.
 * - `POST /api/ship/runs/:id/recap-seen` records that the user saw or dismissed
 *   a finished run's recap; from the page only.
 * - `GET /api/ship/waiting` every prompt open in any run, for the nav to
 *   count, asked now and then.
 */
export class ShipRunRoutes {
	private readonly starting: ShipStart;

	constructor(
		private readonly engine: ShipEngine,
		composer: ShipComposer,
		private readonly fixes: ShipFixes | null = null,
		private readonly checks: ShipChecks | null = null,
	) {
		this.starting = new ShipStart(engine, composer);
	}

	readonly shipRuns = async (request: Request): Promise<Response> => {
		if (request.method !== "POST") {
			const query = new URL(request.url).searchParams;
			const status = query.get("status");
			const limit = Number(query.get("limit"));
			const runs = await this.engine.list(status ?? undefined);
			return Response.json({
				runs:
					Number.isInteger(limit) && limit > 0 ? runs.slice(0, limit) : runs,
			});
		}
		if (request.headers.get("sec-fetch-site") !== "same-origin") {
			return Response.json(
				{
					error:
						"Only the user starts a ship, from the Ships page: an agent ends its reply with a card naming the targets and bumps",
				},
				{ status: 403 },
			);
		}
		const body = PICKS.safeParse(await request.json().catch(() => null));
		if (!body.success) {
			return Response.json(
				{
					error:
						"send { picks: [{ name, bump? }], supervise?: { budget }, autoApprove? }",
				},
				{ status: 400 },
			);
		}
		return answered(async () => {
			const state = await this.starting.picks(
				body.data.picks,
				body.data.supervise,
				body.data.autoApprove,
			);
			return Response.json(state, { status: 201 });
		});
	};

	readonly shipRun = (request: Request): Promise<Response> =>
		answered(async () => {
			const state = await this.engine.get(idOf(request));
			if (state === null) {
				throw new RunError(`No ship run is "${idOf(request)}"`, 404);
			}
			return Response.json(state);
		});

	readonly shipRunEvents = (request: Request): Promise<Response> =>
		answered(async () => {
			const listeners = new Set<EventSink>();
			const send = (name: string, data: unknown) => {
				const chunk = encoder.encode(
					`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`,
				);
				for (const each of listeners) {
					try {
						each.enqueue(chunk);
					} catch {
						// closed on the way: its cancel unsubscribes
					}
				}
			};
			const watch = await this.engine.subscribe(
				idOf(request),
				(event: RunEvent) => send("run", event),
			);
			return eventStream(listeners, {
				opened: () => send("state", watch.state),
				closed: () => watch.dispose(),
			});
		});

	readonly shipWaiting = async (): Promise<Response> =>
		Response.json((await this.engine.list()).flatMap(waitingIn));

	readonly shipRunAnswer = (request: Request): Promise<Response> =>
		answered(async () => {
			const body = ANSWER.safeParse(await request.json().catch(() => null));
			if (!body.success) {
				throw new RunError("send { target, step, prompt, value }", 400);
			}
			const { target, step, prompt, value } = body.data;
			return Response.json(
				await this.engine.answer(idOf(request), target, step, prompt, value),
			);
		});

	readonly shipRunRetry = (request: Request): Promise<Response> =>
		answered(async () => {
			const body = STEP.safeParse(await request.json().catch(() => null));
			if (!body.success) {
				throw new RunError("send { target, step }", 400);
			}
			const { target, step } = body.data;
			return Response.json(
				await this.engine.retry(idOf(request), target, step),
			);
		});

	readonly shipRunStop = (request: Request): Promise<Response> =>
		answered(async () => {
			if (request.headers.get("sec-fetch-site") !== "same-origin") {
				throw new RunError(
					"Only the user stops a ship, from the Ships page",
					403,
				);
			}
			return Response.json(await this.engine.stop(idOf(request)));
		});

	readonly shipRunTargetStop = (request: Request): Promise<Response> =>
		answered(async () => {
			if (request.headers.get("sec-fetch-site") !== "same-origin") {
				throw new RunError(
					"Only the user stops a ship's target, from the Ships page",
					403,
				);
			}
			const target = decodeURIComponent(
				new URL(request.url).pathname.split("/")[6] ?? "",
			);
			return Response.json(await this.engine.stopTarget(idOf(request), target));
		});

	readonly shipRunSend = (request: Request): Promise<Response> =>
		answered(async () => {
			if (request.headers.get("sec-fetch-site") !== "same-origin") {
				throw new RunError(
					"Only the user sends a ship's step to an agent, from the Ships page",
					403,
				);
			}
			const fixes = this.fixes;
			if (fixes === null) {
				throw new RunError("Agents are off on this server", 404);
			}
			const body = STEP.safeParse(await request.json().catch(() => null));
			if (!body.success) {
				throw new RunError("send { target, step }", 400);
			}
			const { target, step } = body.data;
			return Response.json(await fixes.send(idOf(request), target, step));
		});

	readonly shipRunSendTarget = (request: Request): Promise<Response> =>
		answered(async () => {
			if (request.headers.get("sec-fetch-site") !== "same-origin") {
				throw new RunError(
					"Only the user sends a ship's recap to an agent, from the Ships page",
					403,
				);
			}
			const fixes = this.fixes;
			if (fixes === null) {
				throw new RunError("Agents are off on this server", 404);
			}
			const body = SEND_TARGET.safeParse(
				await request.json().catch(() => null),
			);
			if (!body.success) {
				throw new RunError("send { target, slow? }", 400);
			}
			return Response.json(
				await fixes.sendTarget(idOf(request), body.data.target, body.data.slow),
			);
		});

	readonly shipRunSupervise = (request: Request): Promise<Response> =>
		answered(async () => {
			if (request.headers.get("sec-fetch-site") !== "same-origin") {
				throw new RunError(
					"Only the user supervises a ship, from the Ships page",
					403,
				);
			}
			const body = SUPERVISE_MORE.safeParse(
				await request.json().catch(() => null),
			);
			if (!body.success) {
				throw new RunError("send { fixes }, from -20 to 20 and not 0", 400);
			}
			const state = await this.engine.supervise(idOf(request), body.data.fixes);
			// A failed step waiting on a fix goes to an agent now.
			void this.fixes?.settle();
			return Response.json(state);
		});

	readonly shipRunAutoApprove = (request: Request): Promise<Response> =>
		answered(async () => {
			if (request.headers.get("sec-fetch-site") !== "same-origin") {
				throw new RunError(
					"Only the user switches auto-approving, from the Ships page",
					403,
				);
			}
			const body = AUTO_APPROVE.safeParse(
				await request.json().catch(() => null),
			);
			if (!body.success) {
				throw new RunError("send { on }", 400);
			}
			return Response.json(
				await this.engine.autoApprove(idOf(request), body.data.on),
			);
		});

	readonly shipRunRecapSeen = (request: Request): Promise<Response> =>
		answered(async () => {
			if (request.headers.get("sec-fetch-site") !== "same-origin") {
				throw new RunError(
					"Only the user acknowledges a ship's recap, from the Ships page",
					403,
				);
			}
			return Response.json(await this.engine.ackRecap(idOf(request)));
		});

	readonly shipRunNote = (request: Request): Promise<Response> =>
		answered(async () => {
			const body = NOTE.safeParse(await request.json().catch(() => null));
			if (!body.success) {
				throw new RunError("send { task, text, target?, step?, link? }", 400);
			}
			return Response.json(await this.engine.note(idOf(request), body.data));
		});

	/** Starts the staging checks a ship step asks for: `splates ships checks`. */
	readonly shipChecks = (request: Request): Promise<Response> =>
		answered(async () => {
			const checks = this.checks;
			if (checks === null) {
				throw new RunError("Agents are off on this server", 404);
			}
			const body = CHECKS.safeParse(await request.json().catch(() => null));
			if (!body.success) {
				throw new RunError("send { target, run? }", 400);
			}
			return Response.json(await checks.start(body.data.target, body.data.run));
		});

	/** Where the staging checks `shipChecks` answered stand. */
	readonly shipChecksStatus = (request: Request): Promise<Response> =>
		answered(async () => {
			const checks = this.checks;
			if (checks === null) {
				throw new RunError("Agents are off on this server", 404);
			}
			const body = CHECKS_STATUS.safeParse(
				await request.json().catch(() => null),
			);
			if (!body.success) {
				throw new RunError("send { tasks, since }", 400);
			}
			return Response.json({
				checks: await checks.status(body.data.tasks, body.data.since),
			});
		});

	readonly shipRunFixRetry = (request: Request): Promise<Response> =>
		answered(async () => {
			const fixes = this.fixes;
			if (fixes === null) {
				throw new RunError("Agents are off on this server", 404);
			}
			const body = FIX_RETRY.safeParse(await request.json().catch(() => null));
			if (!body.success) {
				throw new RunError("send { target, step, task }", 400);
			}
			const { target, step, task } = body.data;
			return Response.json(
				await fixes.retry(idOf(request), target, step, task),
			);
		});
}

/** `respond`'s answer, or the refusal a run or compose error is. */
async function answered(respond: () => Promise<Response>): Promise<Response> {
	try {
		return await respond();
	} catch (error) {
		if (error instanceof RunError) {
			return Response.json({ error: error.message }, { status: error.status });
		}
		if (error instanceof ComposeError) {
			return Response.json({ error: error.message }, { status: 400 });
		}
		throw error;
	}
}

/** The run id `/api/ship/runs/<id>/...` names. */
function idOf(request: Request): string {
	return decodeURIComponent(new URL(request.url).pathname.split("/")[4] ?? "");
}
