import type { Resource } from "core/disposable";
import { Duration } from "core/time";
import type { AgentConnection } from "../agents";
import { agentTurn, requestError, tally } from "../agents";
import { fail } from "../exit";
import { CHECKPOINT } from "../plans";
import {
	type CardCandidate,
	cardCandidateOf,
	checkCardCandidate,
	shapeBounceOf,
} from "./card-check";
import type { ConversationFiles } from "./conversation-files";
import { lifted } from "./heard";
import type { ConversationDeps, ConversationHost } from "./host";
import { delivered, said, shown, takeBack, textOf } from "./messages";
import {
	type Attached,
	type Checkpoint,
	type Device,
	type Message,
	SERVER_TOLD,
	type Sent,
	type Status,
	type Taking,
	type Upload,
} from "./state";

/** How long an agent has to answer a checkpoint before it is unanswered. */
const CHECKPOINT_WAIT = Duration.mins(2);

/** What else a prompt says about who said it. */
/** What a checkpoint is asked for, past a restart's. */
interface CheckpointCause {
	/** The person's pause, which nothing resumes. */
	pause?: boolean;
	/** Why a worker budget hard stop asks it, for the budget to resume. */
	budget?: string | null;
}

export interface PromptOptions {
	/**
	 * Whether the person sent this message themselves (typed or from the page),
	 * rather than the server, an automation, or another agent. Only a person's
	 * own message can approve a plan.
	 */
	person?: boolean;
	/** The conversation that said it with `splates tell`, when the person did not. */
	told?: string;
	/** Whether the person said it into the mic rather than typed it. */
	dictated?: boolean;
	/** The id the page gave it, so the page knows its own copy when it comes back. */
	id?: string;
	/**
	 * Whether it stops the running turn and follows it, rather than joining
	 * it, for a change of plans.
	 */
	stop?: boolean;
	/**
	 * Whether approving this plan also arms archiving the conversation once the
	 * task lands cleanly without mid-build interruptions.
	 */
	archiveAfterMerge?: boolean;
}

/** What a message's options mark it with, in the log and the thread alike. */
type Marks = Pick<Message, "told" | "dictated" | "id">;

/**
 * The turns of a conversation: what the person says goes to the agent as a
 * prompt, steered into the turn it is running or queued for when that ends,
 * and a checkpoint asks it to stop where it is.
 */
export class ConversationTurns {
	/** Whether the person cancelled the last turn, which holds the queue. */
	private held = false;
	/** Gives up on an asked checkpoint once `CHECKPOINT_WAIT` is out. */
	private waiting: Resource | null = null;
	/** Whether a checkpoint is cancelling the turn, whose end is not its own. */
	private interrupting = false;
	/** Aborts an in-flight outgoing card quality check if the user intervenes. */
	private checking: AbortController | null = null;

	constructor(
		private readonly host: ConversationHost,
		private readonly deps: ConversationDeps,
		private readonly connection: AgentConnection,
		private readonly files: ConversationFiles,
	) {}

	/**
	 * Says `text` to the agent, with `files`, once it has started, resuming
	 * the session first when it stopped and unarchiving it when archived.
	 * While the agent works, it joins the
	 * running turn when the agent can take it there, and otherwise waits for
	 * the turn to end.
	 */
	async prompt(
		text: string,
		files: Upload[] = [],
		from?: Device,
		{ told, dictated = false, stop = false, id }: PromptOptions = {},
	): Promise<void> {
		const { host, connection } = this;
		const { state } = host;
		const words = text.trim();
		if (words === "" && files.length === 0) {
			fail("usage", "say something to the agent", { conversation: state.id });
		}
		const marks: Marks = {
			...(told === undefined ? {} : { told }),
			...(dictated ? { dictated: true } : {}),
			...(id === undefined ? {} : { id }),
		};
		// Save before waiting for startup or a resume: the session may never
		// open before the server restarts. The durable queue then offers Send
		// now / Edit.
		if (state.status === "starting" && host.opening !== null) {
			await this.queueUntilOpen(words, files, from, marks, host.opening);
			return;
		}
		// Said to an archived one, it goes back on the list to carry on.
		await host.unarchive();
		if (state.status === "stopped" || state.status === "failed") {
			await this.queueUntilOpen(words, files, from, marks, () => host.resume());
			return;
		}
		// Held while the agent starts, it finds a turn running only because a
		// message said before it started one, which has yet to reach the agent:
		// steered in, it would join that message rather than follow it.
		const waited = host.opening !== null;
		await host.opening;
		if (
			(state.status !== "idle" && state.status !== "running") ||
			!connection.connected
		) {
			fail(
				"usage",
				`conversation ${state.id} is ${state.status}: wait for the agent, or cancel its turn`,
				{ conversation: state.id },
			);
		}
		// Said after a checkpoint ended, the work goes on past it; one that
		// failed to come back keeps it, for the next resume to try again.
		if (
			words !== CHECKPOINT &&
			state.checkpoint !== null &&
			state.checkpoint !== "asked"
		) {
			this.mark(null);
		}
		const kept = await this.files.keep(files, connection.sees);
		if (state.status === "running") {
			if (stop) {
				this.queue(words, kept, from, marks);
				await this.halt();
				// After `halt`, which holds the queue for a stop.
				this.held = false;
				return;
			}
			// Something said to the person's cancelled turn holds the queue until
			// they say something: this is it, so the turn's end sends what waited.
			this.held = false;
			// Behind what already waits, so it is not heard ahead of it.
			if (
				!connection.canSteer ||
				waited ||
				this.checking !== null ||
				state.messages.some((each) => each.queued)
			) {
				this.queue(words, kept, from, marks);
				this.checking?.abort();
				return;
			}
			// Said into the turn first, so only what it took shows as steered.
			// One it failed to take waits for the turn's end, as for an agent
			// that cannot steer, rather than being refused: that end's prompt
			// says what is wrong with it, if anything is.
			const outcome = await connection
				.steer(await this.content([{ ...said(words, null, kept), ...marks }]))
				.catch(() => undefined);
			if (outcome === "injected" || outcome === "startedNewTurn") {
				const at = host.now();
				// A new turn it started is a turn like any other.
				const steered =
					outcome === "injected" ? { steered: true as const } : {};
				host.log.write({
					kind: "prompt",
					text: words,
					at,
					...steered,
					...(from === undefined ? {} : { from }),
					...marks,
					...shown(kept),
				});
				state.messages.push({
					...said(words, at, kept),
					...steered,
					...marks,
				});
				host.changed();
				return;
			}
			// Not taken, or the turn ended on the way: a turn of its own, then,
			// or after the next one if that has started.
			// Read again: the turn may have ended while the agent answered.
			if ((state.status as Status) !== "idle") {
				this.queue(words, kept, from, marks);
				return;
			}
		}
		this.held = false;
		const at = host.now();
		const message = { ...said(words, at, kept), ...marks };
		host.log.write({
			kind: "prompt",
			text: words,
			at,
			...(from === undefined ? {} : { from }),
			...marks,
			...shown(kept),
		});
		state.messages.push(message);
		this.send([message]);
	}

	/**
	 * Records the message as queued and flushes it, then waits for the session
	 * to open (`opening`, or what starts it) and sends it first once the agent
	 * is idle. A start that fails takes the message back out, so the refusal
	 * the person sees is the whole story.
	 */
	private async queueUntilOpen(
		words: string,
		files: Upload[],
		from: Device | undefined,
		marks: Marks,
		opening: Promise<void> | (() => Promise<void>),
	): Promise<void> {
		const { host } = this;
		const { state } = host;
		// Capabilities are not known yet; keep uploads as files and choose
		// their wire representation once the agent has initialized.
		const kept = await this.files.keep(files, false);
		this.queue(words, kept, from, marks);
		await host.log.flush();
		const resuming = typeof opening === "function";
		const retract = () => {
			const index = state.messages.filter((each) => each.queued).length - 1;
			if (takeBack(state.messages, index) !== null) {
				host.log.write({ kind: "unqueue", index });
				host.changed();
			}
		};
		try {
			await (resuming ? opening() : opening);
		} catch (error) {
			retract();
			throw error;
		}
		// A resume that ended without an agent to hear it is refused, as a
		// start that is still settling is not: that one keeps the queue.
		if (
			resuming &&
			((state.status as Status) !== "idle" || !this.connection.connected)
		) {
			retract();
			fail(
				"usage",
				`conversation ${state.id} is ${state.status}: wait for the agent, or cancel its turn`,
				{ conversation: state.id },
			);
		}
		// Said after a checkpoint ended, the work goes on past it; one that
		// failed to come back keeps it, for the next resume to try again.
		if (
			words !== CHECKPOINT &&
			state.checkpoint !== null &&
			state.checkpoint !== "asked"
		) {
			this.mark(null);
		}
		if (
			(state.status as Status) === "idle" &&
			state.messages.some((each) => each.queued)
		) {
			this.held = false;
			this.send([], { first: true });
		}
	}

	/**
	 * What `prompt` would do with a message said now, which the page shows it
	 * as: it follows the same rules as `prompt` does.
	 */
	taking(): Taking {
		const { host, connection } = this;
		switch (host.state.status) {
			case "starting":
				return "queue";
			case "running":
				return connection.canSteer && host.opening === null ? "steer" : "queue";
			default:
				return "start";
		}
	}

	/**
	 * Back to idle once a turn ends, then on to what was queued meanwhile,
	 * unless the person cancelled the turn: that holds the queue until they
	 * say something. For an eligible outgoing Plan or Question card, runs a
	 * bounded one-shot quality check before transitioning to idle so the
	 * conversation never flashes as needing the user when it bounces back.
	 */
	ended(error: string | null): void {
		const { host } = this;
		const { state } = host;
		if (state.status !== "running" || !this.connection.connected) {
			return;
		}
		if (this.checking !== null) {
			return;
		}
		const judge = this.deps.judge;
		const settled =
			error === null &&
			!this.held &&
			state.checkpoint !== "asked" &&
			!this.interrupting &&
			state.ask === null &&
			!state.messages.some((each) => each.queued);
		const shape = settled ? shapeBounceOf(state) : null;
		if (shape !== null) {
			this.bounce(shape);
			return;
		}
		if (settled && judge != null) {
			const candidate = cardCandidateOf(state);
			if (candidate !== null) {
				const controller = new AbortController();
				this.checking = controller;
				void this.checkAndEnd(candidate, judge, controller);
				return;
			}
		}
		this.finishEnded(error);
	}

	/** Runs the bounded card check, bouncing once on a clear defect or finishing the turn. */
	private async checkAndEnd(
		candidate: CardCandidate,
		judge: NonNullable<ConversationDeps["judge"]>,
		controller: AbortController,
	): Promise<void> {
		const { host } = this;
		const { state } = host;
		let bounce: string | null = null;
		try {
			bounce = await checkCardCandidate(candidate, state, judge, {
				timer: this.deps.timer,
				signal: controller.signal,
			});
		} finally {
			if (this.checking === controller) {
				this.checking = null;
			}
		}
		if (state.status !== "running" || !this.connection.connected) {
			return;
		}
		if (
			bounce !== null &&
			!controller.signal.aborted &&
			!this.held &&
			state.checkpoint !== "asked" &&
			!this.interrupting &&
			state.ask === null &&
			!state.messages.some((each) => each.queued)
		) {
			this.bounce(bounce);
			return;
		}
		this.finishEnded(null);
	}

	/** Sends a `[SPLATES CARD CHECK]` back to the agent as the server, keeping the turn running. */
	private bounce(text: string): void {
		const { host } = this;
		const at = host.now();
		const message: Message = { ...said(text, at), told: SERVER_TOLD };
		host.log.write({ kind: "prompt", text, at, told: SERVER_TOLD });
		host.state.messages.push(message);
		this.send([message]);
	}

	/** Transitions the finished turn to idle and dispatches any queued messages or checkpoint. */
	private finishEnded(error: string | null): void {
		const { host } = this;
		const { state } = host;
		if (state.status !== "running" || !this.connection.connected) {
			return;
		}
		host.personChose = false;
		if (error !== null) {
			this.interrupt();
		}
		const leaving = host.leavingWorktree;
		host.set({ status: "idle", ...(error === null ? {} : { error }) });
		host.flag(true);
		if (!leaving && !this.held && state.messages.some((each) => each.queued)) {
			this.send([]);
		}
		// Still idle: the checkpoint was in the turn that ended, not queued.
		if (
			state.checkpoint === "asked" &&
			!this.interrupting &&
			(state.status as Status) === "idle"
		) {
			this.mark(error === null ? "done" : "failed");
		}
	}

	/**
	 * Marks a running turn as cut short, as when the connection is lost or the
	 * process exits, unless the person stopped it, which says so already.
	 * Answers whether it did.
	 */
	interrupt(): boolean {
		const { host } = this;
		if (host.state.status !== "running") {
			return false;
		}
		const at = host.now();
		const turn = agentTurn(host.state, at);
		if (turn.stopped !== undefined) {
			return false;
		}
		host.log.write({ kind: "interrupted", at });
		turn.interrupted = at;
		return true;
	}

	/** Whether the person cancelled the last turn, holding queued messages. */
	get isHeld(): boolean {
		return this.held;
	}

	/** Whether a checkpoint has ended and nothing has been said since. */
	get stoppedByCheckpoint(): boolean {
		const { checkpoint } = this.host.state;
		return checkpoint !== null && checkpoint !== "asked";
	}

	/**
	 * Asks the agent to bring its `SPLATES.md` up to date and stop, as before
	 * a restart. Pass `merging` when its turn is landing a task, and say why
	 * it stops: a `budget` stop resumes once the worker budget allows again,
	 * a `pause` never does. What the person queued stays queued.
	 */
	async checkpoint(
		merging: boolean,
		{ pause = false, budget = null }: CheckpointCause = {},
	): Promise<void> {
		// The turn it is on is cancelled first, unless it is merging, which
		// it says the checkpoint into, or queues it after; an idle agent is
		// not asked, having ended its turn already. A pause is forgotten once
		// it ends; a budget stop is kept with its reason, for the worker
		// budget to resume it.
		const { host } = this;
		const { state } = host;
		await host.opening;
		if (state.checkpoint === "asked" || state.status !== "running") {
			return;
		}
		host.set({ pausing: pause, budgetStop: budget });
		// Asked from the start, so an agent slow to stop shows as on its way,
		// and one that never stops runs out the same wait.
		this.mark("asked");
		this.waiting?.dispose();
		this.waiting = this.deps.timer.setTimeout(() => {
			if (state.checkpoint === "asked") {
				this.mark("unanswered");
			}
		}, CHECKPOINT_WAIT);
		if (state.status === "running" && !merging) {
			this.interrupting = true;
			try {
				await this.halt();
				await this.idle();
			} finally {
				this.interrupting = false;
			}
			if (
				(state.checkpoint as Checkpoint | null) !== "asked" ||
				(state.status as Status) !== "idle"
			) {
				return;
			}
		}
		if (state.status === "running") {
			await this.prompt(CHECKPOINT);
			return;
		}
		// Held, so nothing queued follows the checkpoint on its own.
		this.held = true;
		const at = host.now();
		host.log.write({ kind: "prompt", text: CHECKPOINT, at });
		const message = said(CHECKPOINT, at);
		state.messages.push(message);
		this.send([message], { alone: true });
	}

	/**
	 * Forgets the checkpoint, done or not, so the next starts afresh; an agent
	 * still on it carries on with its turn.
	 */
	dismissCheckpoint(): void {
		if (this.host.state.checkpoint !== null) {
			this.mark(null);
		}
	}

	/**
	 * Keeps where the checkpoint stands, giving up the wait once it is past
	 * asked; a pause past asked is forgotten.
	 */
	mark(checkpoint: Checkpoint | null): void {
		const ended = checkpoint !== "asked";
		if (ended) {
			this.waiting?.dispose();
			this.waiting = null;
		}
		const { pausing, budgetStop } = this.host.state;
		const kept = ended && pausing ? null : checkpoint;
		const budget = kept === null ? null : budgetStop;
		this.host.log.write({
			kind: "checkpoint",
			checkpoint: kept,
			...(budget === null ? {} : { budget }),
		});
		this.host.set(
			ended
				? { checkpoint: kept, pausing: false, budgetStop: budget }
				: { checkpoint, budgetStop: budget },
		);
	}

	/** Settles once the checkpoint asked is no longer under way. */
	answered(): Promise<void> {
		return new Promise((resolve) => {
			const check = () => {
				if (this.host.state.checkpoint !== "asked") {
					off();
					resolve();
				}
			};
			const off = this.host.events.on("changed", check);
			check();
		});
	}

	/**
	 * Takes back the `index`th queued message before the agent hears it,
	 * answering with its words and files, for the person to edit and send
	 * again.
	 */
	unqueue(index: number): { text: string; files: Attached[] } {
		const { host } = this;
		const message = takeBack(host.state.messages, index);
		if (message === null) {
			fail(
				"not_found",
				`conversation ${host.state.id} has no queued message ${index}`,
				{
					conversation: host.state.id,
				},
			);
		}
		host.log.write({ kind: "unqueue", index });
		host.changed();
		return {
			text: textOf(message),
			files: message.parts.flatMap((part) =>
				part.type === "image" || part.type === "file"
					? [
							{
								name: part.name,
								title: part.type === "file" ? part.title : part.name,
								mimeType: part.mimeType,
							},
						]
					: [],
			),
		};
	}

	/**
	 * Sends what is queued now: stops the running turn, whose end sends it,
	 * or, with no turn running, sends it as one.
	 */
	async sendNow(): Promise<void> {
		const { host } = this;
		const { state } = host;
		if (!state.messages.some((each) => each.queued)) {
			return;
		}
		if (state.status === "running") {
			await this.halt();
			// After `halt`, which holds the queue for a stop.
			this.held = false;
			return;
		}
		if (state.status === "stopped" || state.status === "failed") {
			await host.resume();
		}
		await host.opening;
		if (state.status === "idle") {
			this.held = false;
			this.send([]);
		}
	}

	/**
	 * Starts the agent again for what was said while a start the server cut
	 * short was under way, saying the first of it once the session opens, as
	 * that start would have, and the rest once its turn ends.
	 */
	async sayUnsaid(): Promise<void> {
		const { host } = this;
		await host.resume();
		if (
			host.state.status === "idle" &&
			host.state.messages.some((each) => each.queued)
		) {
			this.held = false;
			this.send([], { first: true });
		}
	}

	/**
	 * Stops the agent's turn for the person, marking the turn as one they
	 * stopped, and leaves the conversation open for the next.
	 */
	async cancel(): Promise<void> {
		const { host } = this;
		if (host.state.status === "running") {
			const at = host.now();
			host.log.write({ kind: "stopped", at });
			agentTurn(host.state, at).stopped = at;
			host.changed();
		}
		await this.halt();
	}

	/** Holds `words` and `sent` for when the turn ends, shown as said. */
	private queue(
		words: string,
		sent: Sent[],
		from?: Device,
		marks: Marks = {},
	): void {
		const { host } = this;
		const at = host.now();
		host.log.write({
			kind: "prompt",
			text: words,
			at,
			queued: true,
			...(from === undefined ? {} : { from }),
			...marks,
			...shown(sent),
		});
		host.state.messages.push({
			...said(words, at, sent),
			queued: true,
			...marks,
		});
		host.changed();
	}

	/**
	 * Starts a turn on `fresh`, with every message still queued ahead of it,
	 * as one prompt, or on `fresh` alone, leaving the queue as it is.
	 */
	private send(fresh: Message[], { alone = false, first = false } = {}): void {
		const { host } = this;
		const waiting = alone
			? []
			: host.state.messages
					.filter((each) => each.queued)
					.slice(0, first ? 1 : Infinity);
		if (waiting.length > 0) {
			const at = host.now();
			delivered(host.state.messages, waiting.length, at);
			host.log.write({ kind: "sent", at, ...(first ? { count: 1 } : {}) });
		}
		// A new turn puts the last one's failure behind it.
		host.set({ status: "running", error: null });
		const messages = [...waiting, ...fresh];
		void host.log
			.flush()
			.then(() => lifted(this.deps.lift, host, messages))
			.then(() => this.content(messages))
			.then((prompt) => this.connection.prompt(prompt))
			.then(
				async (response) => {
					await host.captureMedia();
					if (response?.usage != null) {
						host.log.write({ kind: "usage", usage: response.usage });
						tally(host.state, response.usage);
					}
					// The agent ran on into a turn of its own for a steer:
					// that turn's end is the one to wait for.
					if (!this.connection.detached) {
						this.ended(null);
					}
				},
				(error: unknown) => this.ended(requestError(error, host.state.agent)),
			);
	}

	/** What `messages` say, as one prompt, for the tree the agent runs in. */
	private async content(messages: Message[]) {
		const hint = this.host.takeOpeningHint();
		return this.files.content(messages, this.connection.sees, hint);
	}

	/** Settles once no turn is running, or the checkpoint has given up. */
	private idle(): Promise<void> {
		return new Promise((resolve) => {
			const check = () => {
				if (
					this.host.state.status !== "running" ||
					this.host.state.checkpoint !== "asked"
				) {
					off();
					resolve();
				}
			};
			const off = this.host.events.on("changed", check);
			check();
		});
	}

	/** Stops the agent's turn, holding what is queued for the next prompt. */
	private async halt(): Promise<void> {
		this.held = true;
		this.checking?.abort();
		if (this.connection.asking) {
			this.connection.answer(this.host.state.ask?.id ?? "", {
				type: "dismiss",
			});
		}
		await this.connection.cancel();
	}
}
