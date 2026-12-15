import { homedir } from "node:os";
import * as acp from "@agentclientprotocol/sdk";
import { Disposer } from "core/disposable";
import { messageOf } from "core/error";
import { UuidProvider } from "core/id";
import { Duration } from "core/time";
import type {
	Answer,
	Asked,
	ConversationDeps,
	ConversationHost,
	Decision,
	Setting,
} from "../conversations";
import {
	EVALS_LIVE_DIR,
	evalsDir,
	type Live,
	LOG_FORMAT,
	said,
} from "../conversations";
import { fail } from "../exit";
import {
	kimiTurnUsage,
	kimiUsage,
	kimiUsageIn,
	modelOption,
	renamedModelOption,
} from "../models";
import {
	ASYNC_TASK_STOP,
	ASYNC_TASK_UPDATE,
	type AsyncTaskUpdate,
	asyncTasks,
	finalAnswer,
	foldBackground,
	listedTurn,
	listsSessions,
	SESSION_LIST_CHANGES,
	SESSION_LIST_SUBSCRIBE,
	SESSION_META,
	STEER,
	steers,
} from "./acp-extensions";
import { AgentStream } from "./agent-stream";
import { AntigravityBackground } from "./antigravity-background";
import { agentError, requestError } from "./errors";
import {
	configValue,
	fieldsIn,
	fold,
	result,
	settingsIn,
	starts,
} from "./fold";
import type { Agent, AgentProcess, Launch, ProcessHandle } from "./process";
import { SCRATCH } from "./scratch";
import { parentOf, toolIn } from "./tool-calls";
import type { Watched } from "./watched";

/** How long an agent starting holds up the next before it may start too. */
const START_WAIT = Duration.secs(30);

/** How long an agent has to answer `initialize` or open a session before it is given up on. */
const ANSWER_WAIT = Duration.secs(60);

/** How long a failed start waits for its process to exit, to say why it died. */
const DEATH_WAIT = Duration.secs(1);

/** The options of a permission the agent asks, as the state keeps them. */
type Offered = Extract<Asked, { type: "permission" }>["options"];

/** What `attach` is asked for. */
interface AttachOptions {
	/** The last log id the worker holds, when this takes a conversation back. */
	base?: number;
}

/**
 * A conversation's side of ACP: the agent's process and the connection to
 * it, what the agent asks of this side, routed to the person, and the calls
 * the conversation makes on it.
 */
export class AgentConnection {
	// Opened anew each time the agent starts or comes back, with the same
	// session, or reattached to a process a worker kept running while the
	// server restarted.
	private connection: acp.ClientSideConnection | null = null;
	private process: AgentProcess | null = null;
	private stream: AgentStream | null = null;
	/** What listens on the stream and the log while they are up. */
	private listening: Disposer | null = null;
	/** Antigravity's backgrounded commands, while an Antigravity process is attached. */
	private antigravity: AntigravityBackground | null = null;
	/** How many times `open` has run, so a start that fails late knows it is still the latest. */
	private opens = 0;
	/** The agent's session, once it has opened one. */
	private session: string | null;
	/** Settles the agent's pending ask with the person's answer. */
	private settle: ((answer: Answer) => void) | null = null;
	/** Whether the agent takes a prompt into its running turn. */
	private steering = false;
	/**
	 * Whether the running turn is on its final answer: a prompt steered in
	 * now may find it ended, and the agent start a turn of its own for it.
	 */
	private finishing = false;
	/** Whether the agent takes images in a prompt. */
	private seeing = false;
	/** Whether the turn running is one the agent started, with no prompt to end it. */
	private unprompted = false;
	/** Whether the agent has said a turn ended, as Claude does, so one it starts can end. */
	private tells = false;
	/** Whether the agent says on its session list when a turn ends, as Codex does. */
	private follows = false;
	/**
	 * The turn the agent started for a steer, as Codex does when its turn
	 * ended on the way: when splates heard of it, in ms, and whether the
	 * session list has said since that it runs.
	 */
	private following: { since: number; ran: boolean } | null = null;
	/** Settles once the agent has answered the last steer, which may have started a turn of its own. */
	private steered: Promise<unknown> = Promise.resolve();
	/** The commands running, by tool call, each watched since it started. */
	private readonly watching = new Map<
		string,
		{ watched: Watched; failed: boolean }
	>();
	/** Whether the next open loads the session, replaying it, rather than resuming it. */
	private loading: boolean;
	/** The person's words the replay has said so far, not yet logged as a prompt. */
	private heard: string | null = null;
	/** Recovery loads replay history already in the log. */
	private suppressReplay = false;
	/** Settings picked before the session opened, set once it has. */
	private picks: Record<string, string>;
	/** The model asked for before the session opened, picked once it has. */
	private model: string | null;
	private sessionCwd: string | null;
	/** Whether the next prompt is the session's first, whose missing log starts at zero. */
	private kimiNewSession = false;

	constructor(
		private readonly host: ConversationHost,
		private readonly deps: ConversationDeps,
		{
			session = null,
			loading = false,
			picks = {},
			model = null,
			sessionCwd = null,
		}: {
			session?: string | null;
			/** Whether the first open loads `session`, replaying it, rather than resuming it. */
			loading?: boolean;
			picks?: Record<string, string>;
			model?: string | null;
			sessionCwd?: string | null;
		} = {},
	) {
		this.session = session;
		this.loading = loading;
		this.picks = picks;
		this.model = model;
		this.sessionCwd = sessionCwd;
	}

	/**
	 * Asks for `model` and `picks` once the session opens, in place of what
	 * it was started with.
	 */
	openOn(model: string | null, picks: Record<string, string>): void {
		this.model = model;
		this.picks = picks;
	}

	/** The agent's pid while it runs, for the commands it left running. */
	get pid(): number | null {
		return this.process?.pid ?? null;
	}

	/** What takes the agent's process back after a restart; null while none could. */
	get handle(): ProcessHandle | null {
		return this.connection === null ? null : (this.process?.handle ?? null);
	}

	get sessionId(): string | null {
		return this.session;
	}

	/** The directory where the current ACP session was created, or null before one opens. */
	get sessionDirectory(): string | null {
		return this.sessionCwd;
	}

	/** Whether the agent's process is up and speaking ACP. */
	get connected(): boolean {
		return this.connection !== null && !this.connection.signal.aborted;
	}

	/** Whether the agent takes a prompt into its running turn, as it stands. */
	get canSteer(): boolean {
		return this.steering && !this.finishing;
	}

	/** Whether the agent takes images in a prompt. */
	get sees(): boolean {
		return this.seeing;
	}

	/** Whether the agent is waiting on the person for an answer. */
	get asking(): boolean {
		return this.settle !== null;
	}

	/**
	 * Runs the agent and opens a session with it: the one this conversation
	 * had, when there was one, else a new one. `launch` starts it on the
	 * worker it was placed on; the launcher's own by default.
	 */
	async open(agent: Agent, cwd: string, launch?: Launch): Promise<void> {
		const { host } = this;
		this.kimiNewSession = this.session === null;
		host.set({ status: "starting", error: null, stoppedIdle: null });
		const _attempt = ++this.opens;
		const previous = host.state.settings;
		const started = await this.startAlone();
		let process: AgentProcess | null = null;
		try {
			// The agent's `splates` finds its conversation, and the server, in its
			// env, to move the conversation as it takes or lands a task. One
			// started by a lane's orchestrator finds it as the one that started
			// it, so its `splates add --agent` refuses: agents start agents one
			// level deep.
			const { id, startedBy } = host.state;
			// And its project by name, which a worker with no records of its
			// own names to the server for them.
			const { root, projects } = this.deps;
			const slug =
				root === null || projects === null
					? undefined
					: (await projects.list().catch(() => [])).find(
							(each) => each.root === root,
						)?.slug;
			// Reset the log cursor so a replacement process can acknowledge its own frames.
			host.log.relaunched();
			const extra = (await this.deps.env?.(agent)) ?? {};
			process = (launch ?? this.deps.launcher.launch)(agent.argv, cwd, {
				...extra,
				SPLATES_CONVERSATION: id,
				// Where `bin/evals run` writes each eval's progress, for its card.
				[EVALS_LIVE_DIR]: evalsDir(this.deps.dir, id),
				...(startedBy === null ? {} : { SPLATES_STARTED_BY: startedBy }),
				...(this.deps.url === null ? {} : { SPLATES_DEV: this.deps.url }),
				...(slug === undefined ? {} : { SPLATES_PROJECT: slug }),
				...(host.state.scratch === true ? { [SCRATCH]: agent.id } : {}),
			});
			const launched = process;
			void launched.exited.then(started, started);
			const connection = this.attach(agent, launched, {});
			const initialized = await this.answered(
				"initialize",
				connection.initialize({
					protocolVersion: acp.PROTOCOL_VERSION,
					// A form is how an agent asks the person something, as an MCP
					// server or a refusal's fallback does, though never a question
					// (see `SESSION_META`).
					clientCapabilities: {
						elicitation: { form: {} },
						session: { configOptions: { boolean: {} }, compaction: {} },
						// Claude says when a command it left in the background
						// starts and ends only to a client that asks, and stops one
						// on `ASYNC_TASK_STOP`; Codex lists its sessions' turns only
						// to one that declares `sessionIndex`.
						_meta: {
							// AIR clients must explicitly request command output chunks.
							terminal_output_delta: true,
							jetbrains: {
								air: {
									version: 1,
									capabilities: ["asyncTasks", "sessionIndex"],
								},
							},
						},
					},
				}),
			);
			if (initialized.protocolVersion !== acp.PROTOCOL_VERSION) {
				throw new Error(
					`Unsupported ACP protocol version ${initialized.protocolVersion}; expected ${acp.PROTOCOL_VERSION}.`,
				);
			}
			this.steering = steers(initialized);
			this.finishing = false;
			this.follows = false;
			this.following = null;
			this.seeing =
				initialized.agentCapabilities?.promptCapabilities?.image === true;
			if (this.session === null) {
				const session = await this.answered(
					"session/new",
					connection.newSession({
						cwd,
						mcpServers: [],
						_meta: SESSION_META,
					}),
				);
				this.session = session.sessionId;
				this.sessionCwd = cwd;
				host.log.write({ kind: "session", session: session.sessionId, cwd });
				host.state.settings = settingsIn(session.configOptions);
			} else if (
				this.loading ||
				initialized.agentCapabilities?.sessionCapabilities?.resume == null
			) {
				if (initialized.agentCapabilities?.loadSession !== true) {
					throw new Error(
						`${agent.name} cannot recover this session: it advertises neither resume nor load. Start a new conversation explicitly.`,
					);
				}
				this.suppressReplay = !this.loading;
				const session = await connection.loadSession({
					sessionId: this.session,
					cwd,
					mcpServers: [],
					_meta: SESSION_META,
				});
				this.loading = false;
				this.suppressReplay = false;
				this.logHeard();
				await host.captureMedia();
				host.state.settings = settingsIn(session.configOptions);
			} else {
				const session = await this.answered(
					"session/resume",
					connection.resumeSession({
						sessionId: this.session,
						cwd,
						mcpServers: [],
						_meta: SESSION_META,
					}),
				);
				host.state.settings = settingsIn(session.configOptions);
			}
			// Held until the session opens, not just the process: opening one
			// runs the agent's own binary, which a `bunx` install starting
			// beside it relinks, and the agent then fails with "Internal error".
			started();
			// Subscribed from the start, since a subscription says only what
			// changes once it is ready: one made as a turn starts could miss
			// its end.
			if (listsSessions(initialized)) {
				this.follows = await connection
					.extMethod(SESSION_LIST_SUBSCRIBE, { cwd })
					.then(
						() => true,
						() => false,
					);
			}
			const asked =
				this.model === null
					? null
					: (modelOption(host.state.settings, this.model) ??
						renamedModelOption(previous, host.state.settings, this.model));
			if (this.model !== null && asked === null) {
				throw new Error(
					`Requested model '${this.model}' is not offered by ${agent.name}; no prompt was sent.`,
				);
			}
			const picks = {
				...Object.fromEntries(
					previous
						.filter((each) => each.category === "model" || each.id === "model")
						.map((each) => [each.id, each.current]),
				),
				...this.picks,
				...(asked === null ? {} : { [asked.setting]: asked.value }),
			};
			this.picks = picks;
			for (const [id, value] of Object.entries(picks)) {
				const setting = host.state.settings.find((each) => each.id === id);
				const isModel =
					id === "model" ||
					setting?.category === "model" ||
					previous.some((each) => each.id === id && each.category === "model");
				if (isModel) {
					this.model = value;
					host.log.write({ kind: "model-request", model: value });
				}
				if (
					isModel &&
					!setting?.options.some((option) => option.value === value)
				) {
					throw new Error(
						`Requested model '${value}' is no longer offered; no prompt was sent.`,
					);
				}
				if (
					setting !== undefined &&
					setting.current !== value &&
					setting.options.some((option) => option.value === value)
				) {
					const response = await connection.setSessionConfigOption({
						sessionId: this.session,
						configId: id,
						...configValue(setting, value),
					});
					host.state.settings = settingsIn(response.configOptions);
				}
				if (
					isModel &&
					host.state.settings.find((each) => each.id === id)?.current !== value
				) {
					throw new Error(
						`Agent did not confirm requested model '${value}'; no prompt was sent.`,
					);
				}
			}
			this.picks = {};
			host.log.write({ kind: "settings", settings: host.state.settings });
			// On a worker, the process outlives a restart from here on: the
			// log says what to take back and what the agent can do.
			if (launched.handle !== null) {
				host.log.write({
					kind: "launched",
					handle: launched.handle,
					steers: this.steering,
					sees: this.seeing,
					follows: this.follows,
					format: LOG_FORMAT,
				});
			}
			host.set({ status: "idle" });
		} catch (error) {
			started();
			this.suppressReplay = false;
			// Left to the exit that already said why.
			if (host.state.status === "failed") {
				return;
			}
			// The connection closes as the process dies, ahead of its exit, so
			// its stderr, which says why, is waited for.
			await host.close(
				(process === null ? null : await this.diedSaying(process)) ??
					requestError(error, agent.id),
			);
		}
	}

	/**
	 * Speaks ACP again to `process`, which a worker kept running while the
	 * server restarted, where the log left off: `live` says what was in
	 * flight. A late answer to the prompt it was on ends the turn, and the
	 * question it was asking is answered on the request it came in.
	 */
	reattach(agent: Agent, process: AgentProcess, live: Live): void {
		const { host } = this;
		this.attach(agent, process, { base: live.lastId + 1 });
		this.steering = live.steers;
		this.seeing = live.sees;
		this.tells = live.tells;
		this.follows = live.follows;
		this.unprompted = host.state.status === "running" && live.prompt === null;
		// When the turn started is lost with the coordinator: the first row
		// saying it no longer runs ends it.
		this.following =
			this.unprompted && this.follows ? { since: 0, ran: true } : null;
		const stream = this.stream;
		if (stream !== null) {
			this.listening?.defer(
				stream.events.on("stale", (response) => {
					if (response.id !== live.prompt) {
						return;
					}
					if ("error" in response) {
						this.settled({ type: "dismiss" });
						host.ended(requestError(response.error, agent.id));
						return;
					}
					const { usage } = response.result as acp.PromptResponse;
					if (usage != null) {
						host.log.write({ kind: "usage", usage });
					}
					this.settled({ type: "dismiss" });
					host.ended(null);
				}),
			);
		}
		if (live.ask !== null && live.ask.rpc !== null && stream !== null) {
			const { rpc, ask } = live.ask;
			this.settle = (answer) => {
				if (ask.type === "permission") {
					this.decided(ask.id, answer, ask.at, ask.options);
				}
				void stream.respond(rpc, { result: answered(ask, answer) });
			};
		} else if (host.state.ask !== null) {
			host.log.write({ kind: "ask", ask: null });
			host.state.ask = null;
		}
		host.changed();
	}

	/**
	 * Lets go of the running agent for the next server to take back:
	 * await it, then flush the conversation log, before shutting down.
	 */
	async detach(): Promise<void> {
		this.watching.clear();
		await this.stream?.detach();
		this.listening?.dispose();
		this.listening = null;
		this.stream = null;
		this.process = null;
		this.connection = null;
	}

	/**
	 * Opens ACP over `process`, which from here is the one this conversation
	 * runs: its frames stamp the log, its exit closes the conversation, and
	 * the worker is acked for each frame once the log holds it.
	 */
	private attach(
		agent: Agent,
		process: AgentProcess,
		opts: AttachOptions,
	): acp.ClientSideConnection {
		const { host } = this;
		this.listening?.dispose();
		this.process = process;
		void process.exited.then((code) => {
			if (this.process !== process) {
				return;
			}
			// One taken back that the worker turns out not to hold any more
			// stops as an idle agent does, when no turn was on it.
			const lost = opts.base !== undefined && host.state.status !== "running";
			void host.close(
				lost
					? null
					: agentError(process.stderr()).trim() ||
							`${agent.name} exited with code ${code}`,
			);
		});
		const stream = new AgentStream(process, opts);
		this.stream = stream;
		const listening = new Disposer();
		this.listening = listening;
		if (agent.id === "antigravity") {
			const antigravity = new AntigravityBackground(
				host,
				{
					fs: this.deps.fs,
					timer: this.deps.timer,
					home:
						this.deps.antigravityHome ?? `${homedir()}/.gemini/antigravity-cli`,
				},
				this,
			);
			this.antigravity = antigravity;
			listening.defer(() => {
				antigravity.dispose();
				if (this.antigravity === antigravity) {
					this.antigravity = null;
				}
			});
		}
		// Only a process a worker can hand back after a restart has its
		// frames and requests written down: one that ends with this process
		// leaves nothing to take back.
		if (process.handle !== null) {
			listening.defer(
				stream.events.on("handling", (seq) => host.log.heard(seq)),
			);
			listening.defer(
				stream.events.on("request", ({ id, method }) =>
					host.log.write({ kind: "request", id, method }),
				),
			);
			// Acked only for what the file holds of every frame up to it, so a
			// restart replays from where the log leaves off.
			let acked = 0;
			const ack = () => {
				const through = Math.min(host.log.savedThrough, stream.dispatched);
				if (through > acked) {
					acked = through;
					process.ack(through);
				}
			};
			listening.defer(stream.events.on("dispatched", ack));
			listening.defer(host.log.events.on("saved", ack));
		}
		const connection = new acp.ClientSideConnection(() => this.client(), {
			writable: stream.writable,
			readable: asyncTasks(stream.readable),
		});
		this.connection = connection;
		void connection.closed.then(() => {
			if (this.connection === connection && host.state.status !== "starting") {
				void host.close(
					`${agent.name} ACP connection closed; retry explicitly to recover the session.`,
				);
			}
		});
		return connection;
	}

	/**
	 * What `request` answers, or a failure once the agent has had `ANSWER_WAIT`
	 * and not: the start then closes the conversation with it, and the process
	 * with it, so the person sees an error to retry, not a message queued for
	 * an agent that never answers. A session loaded is left unbounded, since
	 * it answers only once the agent has replayed it.
	 */
	private async answered<T>(method: string, request: Promise<T>): Promise<T> {
		let giveUp: { dispose(): void } | undefined;
		try {
			return await Promise.race([
				request,
				new Promise<never>((_, reject) => {
					giveUp = this.deps.timer.setTimeout(
						() =>
							reject(
								new Error(
									`The agent did not answer ${method} within ${ANSWER_WAIT.secs} seconds.`,
								),
							),
						ANSWER_WAIT,
					);
				}),
			]);
		} finally {
			giveUp?.dispose();
		}
	}

	/** What `process` said on stderr if it exits within `DEATH_WAIT`, else null. */
	private async diedSaying(process: AgentProcess): Promise<string | null> {
		const { timer } = this.deps;
		let giveUp: { dispose(): void } | undefined;
		const gone = await Promise.race([
			process.exited.then(
				() => true,
				() => true,
			),
			new Promise<false>((resolve) => {
				giveUp = timer.setTimeout(() => resolve(false), DEATH_WAIT);
			}),
		]);
		giveUp?.dispose();
		return gone ? agentError(process.stderr()).trim() || null : null;
	}

	/**
	 * Waits for no other agent to be starting, answering with what lets the
	 * next one start: once this one's session is open, it has died, or it has had
	 * `START_WAIT` to answer, so one that hangs holds up no other for long.
	 */
	private async startAlone(): Promise<() => void> {
		const { starting, timer } = this.deps;
		await starting.acquire();
		let held = true;
		const done = () => {
			if (held) {
				held = false;
				giveUp.dispose();
				void starting.release();
			}
		};
		const giveUp = timer.setTimeout(done, START_WAIT);
		return done;
	}

	/** Says `prompt` to the agent as a turn, settling with what it answered once the turn ends. */
	async prompt(
		prompt: acp.ContentBlock[],
	): Promise<acp.PromptResponse | undefined> {
		this.validateModel();
		this.finishing = false;
		const fresh = this.kimiNewSession;
		this.kimiNewSession = false;
		const before = await this.kimiTotal();
		const response = await this.connection?.prompt({
			sessionId: this.session ?? "",
			prompt,
		});
		// Clear any unanswered ask if the agent moved on and finished the turn without it.
		if (response !== undefined && this.connected) {
			this.settled({ type: "dismiss" });
		}
		// A steer sent as the turn ended says whether the agent ran on into a
		// turn of its own, which this answer does not end (see `detached`).
		await this.steered;
		if (response !== undefined && response.usage == null) {
			const usage = kimiTurnUsage(
				before ?? (fresh ? kimiUsageIn("") : null),
				await this.kimiTotal(),
			);
			if (usage !== null) {
				return { ...response, usage };
			}
		}
		return response;
	}

	/** Kimi's cumulative model-call tokens, which its ACP response leaves out. */
	private async kimiTotal(): Promise<acp.Usage | null> {
		if (
			this.host.state.agent !== "kimi" ||
			this.session === null ||
			this.sessionCwd === null
		) {
			return null;
		}
		return kimiUsage({
			fs: this.deps.fs,
			home: this.deps.kimiHome ?? `${homedir()}/.kimi-code`,
			cwd: this.sessionCwd,
			session: this.session,
		});
	}

	/** Whether the agent runs a turn it started for a steer, which no prompt's answer ends. */
	get detached(): boolean {
		return this.following !== null;
	}

	/** A stale or substituted choice must never reach a prompt or steering call. */
	private validateModel(): void {
		if (this.model !== null) {
			const selected = modelOption(this.host.state.settings, this.model, true);
			if (
				selected === null ||
				this.host.state.settings.find((each) => each.id === selected.setting)
					?.current !== this.model
			) {
				throw new Error(
					`Requested model '${this.model}' is not confirmed; no prompt was sent.`,
				);
			}
		}
	}

	/**
	 * Says `prompt` into the turn the agent is running, answering with what
	 * came of it: `injected`, `startedNewTurn`, or `promptRequired` when the
	 * turn ended on the way.
	 */
	steer(prompt: acp.ContentBlock[]): Promise<string | undefined> {
		const steering = this.steerInto(prompt);
		this.steered = steering.catch(() => {});
		return steering;
	}

	private async steerInto(
		prompt: acp.ContentBlock[],
	): Promise<string | undefined> {
		this.validateModel();
		if (this.connection === null) {
			return undefined;
		}
		const { outcome } = await this.connection.request<{ outcome?: string }>(
			STEER,
			{
				sessionId: this.session ?? "",
				prompt,
				_meta: { steering: { idleBehavior: "promptRequired" } },
			},
		);
		// An agent that starts a turn of its own rather than answer
		// `promptRequired`, as Codex does, is followed until its session list
		// says the turn ended; one that says that neither there nor as Claude
		// does is steered no more: splates would show it idle while it works,
		// and put the next prompt on top of that turn.
		if (outcome === "startedNewTurn") {
			if (this.follows) {
				this.follow();
			} else if (!this.tells) {
				this.steering = false;
			}
		}
		return outcome;
	}

	/** Shows the turn the agent started for a steer as running, until it ends. */
	private follow(): void {
		const { host } = this;
		this.unprompted = true;
		this.finishing = false;
		this.following = { since: Date.parse(host.now()), ran: false };
		if (host.state.status === "idle") {
			host.set({ status: "running", error: null });
		}
	}

	/**
	 * Ends the turn being followed once the session list says it no longer
	 * runs. A row read before it started can come after `startedNewTurn`,
	 * saying the turn before it ended: it counts only once a row has said the
	 * turn runs, or when it ended past the second splates heard it start in,
	 * since the agent says when in whole seconds.
	 */
	private listed(params: Record<string, unknown>): void {
		const { following } = this;
		const turn =
			this.session === null ? null : listedTurn(params, this.session);
		if (following === null || turn === null) {
			return;
		}
		if (turn.running) {
			following.ran = true;
			return;
		}
		const second = Math.floor(following.since / 1000) * 1000;
		if (
			following.ran ||
			(turn.endedAt !== null && turn.endedAt >= second + 1000)
		) {
			this.following = null;
			this.unprompted = false;
			this.settled({ type: "dismiss" });
			this.host.ended(null);
		}
	}

	/** Stops the agent's turn, if it is connected. */
	async cancel(): Promise<void> {
		this.settled({ type: "dismiss" });
		if (this.connection !== null && this.session !== null) {
			await this.connection.cancel({ sessionId: this.session });
		}
	}

	/** Stops background command `id`; the agent says it ended as it does. */
	async stopTask(id: string): Promise<void> {
		if (this.connection === null || this.session === null) {
			return;
		}
		await this.connection.extMethod(ASYNC_TASK_STOP, {
			sessionId: this.session,
			asyncTaskId: id,
		});
	}

	/**
	 * Sets `setting` to `value`, answering with the session's settings as the
	 * agent then offers them: at once while it is connected, or, while it is
	 * not, as picked for when it next opens.
	 */
	async choose(setting: Setting, value: string): Promise<Setting[]> {
		if (setting.category === "model" || setting.id === "model") {
			this.model = value;
			this.host.log.write({ kind: "model-request", model: value });
		}
		if (this.connection === null || this.session === null) {
			this.picks = { ...this.picks, [setting.id]: value };
			return this.host.state.settings.map((each) =>
				each.id === setting.id ? { ...each, current: value } : each,
			);
		}
		const response = await this.connection.setSessionConfigOption({
			sessionId: this.session,
			configId: setting.id,
			...configValue(setting, value),
		});
		const settings = settingsIn(response.configOptions);
		if (
			(setting.category === "model" || setting.id === "model") &&
			settings.find((each) => each.id === setting.id)?.current !== value
		) {
			await this.host.close(
				`Agent did not confirm requested model '${value}'; no prompt was sent.`,
			);
			throw new Error(`Agent did not confirm requested model '${value}'`);
		}
		return settings;
	}

	/** Settles the agent's pending ask, if `id` is still the one it is on. */
	answer(id: string, answer: Answer): void {
		const { host } = this;
		if (host.state.ask?.id !== id) {
			fail("not_found", `conversation ${host.state.id} is not asking ${id}`, {
				conversation: host.state.id,
			});
		}
		this.settled(answer);
	}

	/**
	 * Lets go of the session, kept on a worker that is gone, so the next
	 * open starts a new one wherever it is placed.
	 */
	forgetSession(): void {
		this.session = null;
		this.sessionCwd = null;
		this.loading = false;
	}

	// Stops the agent, dismissing any question it was asking.
	close(): void {
		this.watching.clear();
		this.settled({ type: "dismiss" });
		this.listening?.dispose();
		this.listening = null;
		this.stream = null;
		this.process?.kill();
		this.process = null;
		this.connection = null;
	}

	/** What the agent may ask of this side, all of it routed to the person. */
	private client(): acp.Client {
		const { host } = this;
		return {
			sessionUpdate: async ({ update }) => {
				if (this.suppressReplay) {
					return;
				}
				// A replay says the person's words too, which the log keeps as
				// prompts, as though said here; it says nothing of when.
				if (this.loading) {
					if (update.sessionUpdate === "user_message_chunk") {
						if (update.content.type === "text") {
							this.heard = (this.heard ?? "") + update.content.text;
						}
						return;
					}
					this.logHeard();
					host.log.write({ kind: "update", update });
					fold(host.state, update);
					if (mayCompleteInlineMedia(host.state, update)) {
						await host.captureMedia({ streaming: true });
					}
					host.changed();
					return;
				}
				const at = host.now();
				// Claude starts a turn of its own when a task it left running in
				// the background ends: a turn like any, though no prompt ends it.
				if (this.tells && host.state.status === "idle" && starts(update)) {
					this.unprompted = true;
					this.finishing = false;
					host.set({ status: "running", error: null });
				}
				if (finalAnswer(update) && parentOf(update) === null) {
					this.finishing = true;
				}
				host.log.write({ kind: "update", update, at });
				fold(host.state, update, at);
				if (mayCompleteInlineMedia(host.state, update)) {
					await host.captureMedia({ streaming: true });
				}
				this.antigravity?.heard(update);
				this.watchCommand(update);
				host.changed();
				if (result(update)) {
					this.tells = true;
					if (this.unprompted) {
						this.unprompted = false;
						this.settled({ type: "dismiss" });
						host.ended(null);
					}
				}
			},
			requestPermission: async (params) => {
				if (this.suppressReplay) {
					return { outcome: { outcome: "cancelled" } };
				}
				const { toolCall } = params;
				const existing = toolIn(host.state, toolCall.toolCallId);
				const title = toolCall.title ?? existing?.title ?? "Allow this?";
				// Approval requests may omit the title already streamed, or add
				// command details to a call we have already seen. Keep both.
				const at = host.now();
				const update: acp.SessionUpdate = {
					...toolCall,
					sessionUpdate: "tool_call",
					title,
					kind: toolCall.kind ?? undefined,
					status: toolCall.status ?? undefined,
					name: toolCall.name ?? undefined,
					content: toolCall.content ?? undefined,
					locations: toolCall.locations ?? undefined,
				};
				host.log.write({ kind: "update", update, at });
				fold(host.state, update, at);
				const askedAt = host.now();
				const asked: Asked = {
					type: "permission",
					id: toolCall.toolCallId,
					title,
					options: params.options.map((option) => ({
						id: option.optionId,
						name: option.name,
						kind: option.kind,
					})),
				};
				const answer = await this.ask(asked, askedAt);
				this.decided(toolCall.toolCallId, answer, askedAt, asked.options);
				return permitted(answer);
			},
			createElicitation: async (params) => {
				if (this.suppressReplay || params.mode !== "form") {
					return { action: "decline" };
				}
				const asked: Asked = {
					type: "question",
					id: new UuidProvider().next(),
					message: params.message,
					fields: fieldsIn(params.requestedSchema),
				};
				return elicited(await this.ask(asked));
			},
			// Kept, since on a worker its commands outlive a restart; a log
			// read back with its process gone has none running.
			extNotification: async (method, params) => {
				if (method === SESSION_LIST_CHANGES) {
					this.listed(params);
					return;
				}
				if (
					method === ASYNC_TASK_UPDATE &&
					!this.loading &&
					!this.suppressReplay
				) {
					const update = params.update as AsyncTaskUpdate;
					const at = host.now();
					host.log.write({ kind: "background", update, at });
					foldBackground(host.state, update, at);
					host.changed();
				}
			},
		};
	}

	/**
	 * Watches each command the agent runs from when it starts, and keeps what
	 * it did to git that it should not have once it ends.
	 */
	private watchCommand(update: acp.SessionUpdate): void {
		const { host } = this;
		const { watch } = this.deps;
		if (
			watch === null ||
			host.cwd === null ||
			(update.sessionUpdate !== "tool_call" &&
				update.sessionUpdate !== "tool_call_update")
		) {
			return;
		}
		const tool = toolIn(host.state, update.toolCallId);
		if (tool?.kind !== "execute") {
			return;
		}
		const watched = this.watching.get(tool.id);
		if (tool.status !== "completed" && tool.status !== "failed") {
			if (watched === undefined) {
				const started = watch.command(host.cwd);
				const entry = { watched: started, failed: false };
				void started.looked().catch((error: unknown) => {
					entry.failed = true;
					this.deps.log?.error(
						`could not watch command ${tool.id}: ${messageOf(error)}`,
					);
				});
				this.watching.set(tool.id, entry);
			}
			return;
		}
		if (watched === undefined) {
			return;
		}
		this.watching.delete(tool.id);
		void watched.watched
			.done(tool.command)
			.then((flags) => {
				if (flags.length > 0) {
					tool.flags = flags;
					host.log.write({ kind: "flags", tool: tool.id, flags });
					host.changed();
				}
			})
			// Git it cannot read is nothing to flag.
			.catch((error: unknown) => {
				if (!watched.failed) {
					this.deps.log?.error(
						`could not watch command ${tool.id}: ${messageOf(error)}`,
					);
				}
			});
	}

	/** Logs the person's words the replay has said, as one prompt. */
	private logHeard(): void {
		const text = this.heard?.trim() ?? "";
		this.heard = null;
		if (text === "") {
			return;
		}
		this.host.log.write({ kind: "prompt", text });
		this.host.state.messages.push(said(text, null));
		this.host.changed();
	}

	/** Keeps how the person answered the permission asked for tool call `id`. */
	private decided(
		id: string,
		answer: Answer,
		askedAt: string,
		offered: Offered,
	): void {
		const { host } = this;
		const tool = toolIn(host.state, id);
		if (tool === null) {
			return;
		}
		const picked =
			answer.type === "permission"
				? offered.find((option) => option.id === answer.option)
				: undefined;
		const decision: Decision = {
			askedAt,
			option:
				picked === undefined ? null : { name: picked.name, kind: picked.kind },
			at: host.now(),
		};
		tool.decision = decision;
		host.log.write({ kind: "decision", tool: id, decision });
		host.changed();
	}

	/**
	 * Holds `asked` until the person answers it, or the turn is cancelled,
	 * logged with the request it came in, so a server started again can
	 * answer it there.
	 */
	private ask(asked: Asked, at = this.host.now()): Promise<Answer> {
		this.settled({ type: "dismiss" });
		return new Promise((resolve) => {
			this.settle = resolve;
			const ask = { ...asked, at };
			this.host.log.write({
				kind: "ask",
				rpc: this.stream?.asking ?? null,
				ask,
			});
			this.host.set({ ask });
		});
	}

	/** Settles the pending ask, if any, with `answer`, and logs that it is answered. */
	private settled(answer: Answer): void {
		const settle = this.settle;
		this.settle = null;
		if (settle === null && this.host.state.ask === null) {
			return;
		}
		this.host.log.write({ kind: "ask", ask: null });
		this.host.set({ ask: null });
		settle?.(answer);
	}
}

/** What the agent hears back for `asked`, as the person answered it. */
function answered(
	asked: Asked,
	answer: Answer,
): acp.RequestPermissionResponse | acp.CreateElicitationResponse {
	return asked.type === "permission" ? permitted(answer) : elicited(answer);
}

function permitted(answer: Answer): acp.RequestPermissionResponse {
	return answer.type === "permission"
		? { outcome: { outcome: "selected", optionId: answer.option } }
		: { outcome: { outcome: "cancelled" } };
}

function elicited(answer: Answer): acp.CreateElicitationResponse {
	return answer.type === "question"
		? { action: "accept", content: answer.values }
		: { action: "decline" };
}

/** Fast check before scanning for inline media while streaming text chunks. */
function mayCompleteInlineMedia(
	state: ConversationHost["state"],
	update: acp.SessionUpdate,
): boolean {
	if (
		update.sessionUpdate !== "agent_message_chunk" ||
		update.content.type !== "text" ||
		parentOf(update) !== null ||
		!update.content.text.includes(")")
	) {
		return false;
	}
	const last = state.messages.findLast((each) => each.role === "agent");
	const part = last?.parts.at(-1);
	return part?.type === "text" && part.text.includes("![");
}
