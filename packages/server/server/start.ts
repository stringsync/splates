import { homedir } from "node:os";
import { dirname } from "node:path";
import { CompositeLogger } from "core/log";
import { SystemTimer, SystemWallClock } from "core/time";
import { StartLock, Watch } from "../agents";
import { artifactLimits } from "../artifacts";
import { Health, statusPage } from "../autopick";
import { TaskStore, Tasks } from "../board";
import { type Config, loadConfig } from "../config";
import { Conversations } from "../conversations";
import { cannotReach, SYSTEM_STORES } from "../creds";
import {
	backfillDecisions,
	DecisionsStore,
	ReplicatedDecisionsLog,
} from "../decisions";
import { fail } from "../exit";
import { Git } from "../git";
import {
	antigravityLimits,
	codexLimits,
	isAntigravity,
	isCodex,
	isKimi,
	kimiLimits,
	Limits,
	Offered,
	splatesHome,
} from "../models";
import { devSlot, SERVER_PID, SLOT, SLOT_POOL, Slots, slotOf } from "../ports";
import { Projects } from "../projects";
import { inLinkedWorktree, Journal, ProjectHome } from "../records";
import { RigSlots } from "../rigs";
import { Spend } from "../spend";
import { Adherence, Outcomes } from "../stats";
import { FsStorage } from "../storage";
import {
	accessConfig,
	clearWildcardShadow,
	ensureWildcardTunnel,
	portsHostFlag,
	ServerTunnel,
	tunnelConfig,
} from "../tunnel";
import {
	CoordinatorIdentity,
	CoordinatorState,
	DevWorkers,
	FileLogger,
	LOCAL_WORKER,
	SUPERVISOR,
	UnixWorkerListener,
	WorkerRecords,
	workerGit,
	workerSocketPath,
} from "../workers";
import { LoopWatch } from "./loop-watch";
import { newest, RUNNING } from "./release";
import type { SplatesDeps } from "./runtime-deps";
import { type DevServer, dev, devPorts } from "./server";
import { devServers } from "./servers";
import { SourceCheckout } from "./source-checkout";
import {
	resolvePortsTarget,
	rosterOf,
	savedPortsHostOf,
	savedTunnelOf,
	seeded,
} from "./start-settings";
import {
	awakeCommand,
	NO_WORKER,
	SERVING,
	supervise,
	UNBUILT,
} from "./supervise";

const wallClock = new SystemWallClock();

/**
 * Runs `splates server` with its flags, serving the page for every registered
 * project, wherever it is started, through the tunnel and Access the flags
 * name, or else the ones saved for this machine.
 */
export async function serveDev(
	ctx: SplatesDeps,
	opts: DevFlags,
): Promise<DevServer | undefined> {
	const file = new FileLogger(
		ctx.fs,
		`${splatesHome(ctx.ps)}/${ctx.ps.env(SERVING) === undefined ? "server-supervisor" : "server"}.log`,
	);
	const log = new CompositeLogger([ctx.log, file]);
	try {
		return await start({ ...ctx, log }, () => file.flushed(), opts);
	} catch (error) {
		log.error(error instanceof Error ? (error.stack ?? error.message) : error);
		throw error;
	} finally {
		await file.flushed();
	}
}

async function start(
	ctx: SplatesDeps,
	flushed: () => Promise<void>,
	opts: DevFlags,
): Promise<DevServer | undefined> {
	// It runs itself as a supervised child, so the page can restart it.
	// Read before the child starts, so a half-given pair fails once.
	let access = accessConfig(opts["access-team"], opts["access-aud"]);
	const portsFlag = portsHostFlag(opts["ports-host"]);
	const here = await startedIn(
		ctx,
		opts.slot || ctx.ps.env(SLOT) !== undefined,
	);
	let tunnel = tunnelConfig(
		opts.tunnel,
		opts["tunnel-name"],
		access,
		here?.tunnel ?? null,
		ctx.ps,
	);
	if (
		opts.slot &&
		[
			opts.tunnel,
			opts["tunnel-name"],
			opts["access-team"],
			opts["access-aud"],
		].some((flag) => flag.trim() !== "")
	) {
		fail(
			"usage",
			"--slot runs a tunnel of its own: leave off the tunnel and Access flags",
			{},
		);
	}
	if (opts.keepalive && awakeCommand(ctx.ps.platform, ctx.ps.pid) === null) {
		fail(
			"usage",
			"--keepalive keeps macOS and Linux awake: this platform has nothing to do it",
			{},
		);
	}
	// Served from a child, so the page can restart it.
	if (ctx.ps.env(SERVING) === undefined) {
		// A checkout builds its page before each start, so a restart onto new
		// source serves its page.
		const checkout = (await new SourceCheckout(ctx.ps).commit()) !== null;
		const [runtime = "bun"] = ctx.ps.self;
		const build = checkout
			? {
					argv: [runtime, `${dirname(import.meta.dirname)}/../web/build.ts`],
					cwd: dirname(import.meta.dirname),
				}
			: null;
		// The slot is readied here, once, and its child serves it as a bare
		// `splates server` serves the machine's tunnel, from the slot's home.
		const slot = opts.slot
			? await devSlot(ctx, {
					reserved: () =>
						RigSlots.in(FsStorage.ofMachine(ctx), {
							exists: (path) => ctx.fs.exists(path),
						}).heldWords(),
				})
			: null;
		if (portsFlag !== undefined) {
			await savedPortsHostOf(ctx).save(portsFlag);
		}
		// Agents run on the local worker, beside the server, so a restart
		// leaves them running.
		const worker = ["worker", "run", "--id", LOCAL_WORKER, "--quiet"];
		// None beside a second server sharing a home: its worker would dial
		// the first one's socket and end the agents running there.
		const socket =
			slot === null
				? workerSocketPath(ctx.ps)
				: `${slot.env.SPLATES_HOME}/worker.sock`;
		const taken = await UnixWorkerListener.answers(socket);
		if (taken && slot === null && (await inLinkedWorktree(ctx.ps))) {
			fail(
				"usage",
				`another splates server listens at ${socket}, and this is a task worktree: a server here would share its state db and tunnel. Give it its own home with --slot`,
				{ at: socket },
			);
		}
		if (taken) {
			ctx.log.error(
				`another splates server listens at ${socket}: starting no worker or tunnel beside this one, so it runs no agents (give it its own home with --slot)`,
			);
		}
		const code = await supervise(ctx.ps, {
			build,
			env: { ...slot?.env, ...(taken ? { [NO_WORKER]: "1" } : {}) },
			worker: taken ? null : worker,
			checkout: build === null ? null : { path: build.cwd, fs: ctx.fs },
			awake: opts.keepalive,
			log: ctx.log,
		});
		await flushed();
		ctx.ps.exit(code);
		return;
	}
	// The saved tunnel only when no flag says how to reach the page, so a
	// flag never mixes with what was saved.
	const flagged = [
		opts.tunnel,
		opts["tunnel-name"],
		opts["access-team"],
		opts["access-aud"],
	].some((flag) => flag.trim() !== "");
	// A server without the worker serves no agents, so the tunnel's traffic
	// is not for it: a second connector would take half of the page requests.
	const workerless = ctx.ps.env(NO_WORKER) !== undefined;
	if (workerless) {
		access = null;
		tunnel = null;
	} else if (!flagged) {
		const saved = await new ServerTunnel(ctx).saved(savedTunnelOf(ctx));
		access = saved?.access ?? null;
		tunnel = saved?.tunnel ?? null;
	}
	const { portsHost, portsAccess } = await resolvePortsTarget({
		portsFlag,
		savedPortsHost: await savedPortsHostOf(ctx).read(),
		slotServer: ctx.ps.env(SLOT) !== undefined,
		workerless,
		flagged,
		access,
		tunnel,
		ensureWildcard: async () => {
			const held = await Slots.ofMachine(ctx)
				.status()
				.catch(() => []);
			const active = new Set(
				held
					.filter((each) => !each.orphaned || each.pid !== null)
					.map((each) => each.slot.word),
			);
			const clearWords = SLOT_POOL.map((each) => each.word).filter(
				(word) => !active.has(word),
			);
			return ensureWildcardTunnel({
				saved: savedTunnelOf(ctx),
				store: (ctx.secrets ?? SYSTEM_STORES).device,
				clearWords,
				log: ctx.log,
				fetch: ctx.fetch,
			});
		},
	});
	// A slot's server says which process it is, so the next start of the slot
	// can tell one left running by a killed wrapper.
	if (ctx.ps.env(SLOT) !== undefined) {
		await ctx.fs.write(
			`${splatesHome(ctx.ps)}/${SERVER_PID}`,
			String(ctx.ps.pid),
		);
	}
	// One for every project's conversations, so none overwrites another's.
	const settingsStorage = FsStorage.ofMachine(ctx);
	const offered = new Offered(settingsStorage.document("offered.json"));
	// Read once: a roster edited while it serves applies from the restart.
	const roster = await seeded(rosterOf(ctx), offered, ctx);
	const limits = new Limits(settingsStorage.document("limits.json"));
	const health = new Health(
		settingsStorage.document("health.json"),
		statusPage(),
	);
	// Judged as each turn ends, for the Stats page, across projects.
	const machine = FsStorage.ofMachine(ctx);
	const outcomes = new Outcomes(machine);
	const adherence = new Adherence(machine);
	const spend = new Spend(machine);
	// One for every project, and every other splates process here, so agents
	// resumed together start one at a time.
	const starting = StartLock.ofMachine(ctx);
	const projects = Projects.ofMachine(ctx);
	// Tasks that ended before Codex and OpenCode were priced get their cost
	// now, and merged tasks from before outcomes kept merge times get theirs.
	const backfilling = new Map<string, ProjectHome>();
	const recordsOf = async (project: string) => {
		let home = backfilling.get(project);
		if (home === undefined) {
			home = new ProjectHome(project, { ...ctx, projects });
			backfilling.set(project, home);
		}
		return (await home.exists())
			? await home.open()
			: new FsStorage(`${project}/.git/splates`, ctx.fs);
	};
	void outcomes
		.backfill(async (project, conversation) =>
			(await recordsOf(project)).log(`conversations/${conversation}.jsonl`),
		)
		.catch((error: unknown) => {
			ctx.log.error(`the price backfill failed: ${String(error)}`);
		})
		.then(() =>
			outcomes.backfillMerges(async (project) =>
				// Read only, so the capacity it would rotate at is never reached.
				new Journal(await recordsOf(project), Number.POSITIVE_INFINITY).all(),
			),
		)
		.catch((error: unknown) => {
			ctx.log.error(`the merge times backfill failed: ${String(error)}`);
		})
		.finally(() => {
			for (const home of backfilling.values()) {
				home.dispose();
			}
		});
	// Agents run on this machine's worker, which the supervisor starts beside
	// this server; what they are sent waits for it to join. The worker knows
	// this server by a session that outlives its restarts, so it keeps them
	// running through one.
	const coordinator = await CoordinatorState.open(
		settingsStorage.document("coordinator.json"),
	);
	// Keep the local worker’s settings across server restarts.
	const records = await WorkerRecords.open(
		settingsStorage.document("workers.json"),
	);
	const device = (ctx.secrets ?? SYSTEM_STORES).device;
	// Signs what workers challenge it with, so one tells it from whoever
	// answers for its host with a stolen tunnel token. A machine whose store
	// cannot be reached is told what it needs.
	const identity = await CoordinatorIdentity.open(device).catch(
		(error: unknown) => fail("no_secret_store", cannotReach(device, error)),
	);
	// The supervisor this server runs under, which ends a worker started
	// beside its own once it is gone, as it ends its own.
	const supervisor = (await ctx.ps.processes().catch(() => [])).find(
		(each) => each.pid === ctx.ps.pid,
	)?.ppid;
	const workers = new DevWorkers(ctx.log, {
		identity,
		session: coordinator.session,
		protocol: coordinator.protocol,
		records,
		startWorker: (id) => {
			if (supervisor === undefined) {
				return false;
			}
			// Not the server's child to keep: it outlives a restart, as the
			// supervisor's own does, and ends once its last agent has.
			ctx.ps
				.spawn([...ctx.ps.self, "worker", "run", "--id", id, "--quiet"], {
					env: { [SUPERVISOR]: String(supervisor) },
					unset: [SERVING, UNBUILT],
				})
				.then((result) => {
					if (result.exitCode !== 0) {
						ctx.log.error(`worker ${id} exited with code ${result.exitCode}`);
					}
				})
				.catch((error: unknown) => {
					ctx.log.error(`worker ${id} could not run: ${String(error)}`);
				});
			return true;
		},
	});
	const worker = workers.local;
	const { placement } = workers;
	const decisions = await DecisionsStore.openDefault(ctx.fs, ctx.ps);
	void backfillDecisions({
		store: decisions,
		home: splatesHome(ctx.ps),
		fs: ctx.fs,
		ps: ctx.ps,
		log: ctx.log,
	}).catch((error: unknown) => {
		ctx.log.error(`initial decisions backfill failed: ${String(error)}`);
	});
	const generalRoot = `${splatesHome(ctx.ps)}/general`;
	const general = new Conversations(`${generalRoot}/conversations`, roster, {
		fs: ctx.fs,
		decisions,
		kimiHome:
			ctx.ps.env("KIMI_CODE_HOME") ??
			`${ctx.ps.env("HOME") ?? homedir()}/.kimi-code`,
		storage: machine.within("general/conversations"),
		launcher: worker,
		placer: placement.project(generalRoot),
		machine: worker,
		log: ctx.log,
		starting,
		offered,
		limits,
		health,
		readLimits: async (agent) =>
			isAntigravity(agent)
				? antigravityLimits({
						ps: ctx.ps,
						now: () => wallClock.now(),
						cwd: generalRoot,
					})
				: isCodex(agent)
					? codexLimits({
							launch: worker.launch,
							timer: new SystemTimer(),
							now: () => wallClock.now(),
							cwd: generalRoot,
							codex: ctx.ps.env("CODEX_PATH"),
						})
					: isKimi(agent)
						? kimiLimits({
								fs: ctx.fs,
								now: () => wallClock.now(),
								home:
									ctx.ps.env("KIMI_CODE_HOME") ??
									`${ctx.ps.env("HOME") ?? homedir()}/.kimi-code`,
								baseUrl: ctx.ps.env("KIMI_CODE_BASE_URL"),
							})
						: [],
	});
	const checkout = new SourceCheckout(ctx.ps);
	const running = (await checkout.version()) ?? RUNNING;
	const server = await dev(
		{ ...ctx, projects },
		{
			ports: devPorts(opts.port),
			hosts: opts["allow-hosts"]
				.split(",")
				.map((host) => host.trim())
				.filter(Boolean),
			access,
			tunnel,
			portsHost,
			portsAccess,
			onRigSlotClaimed:
				portsAccess === null
					? undefined
					: async (claimed) => {
							const record = await savedTunnelOf(ctx)
								.read()
								.catch(() => null);
							if (record === null) {
								return;
							}
							await clearWildcardShadow({
								record,
								word: claimed.word,
								store: device,
								log: ctx.log,
								fetch: ctx.fetch,
							});
						},
			general: {
				conversations: general,
				root: generalRoot,
				scratchRoot: `${generalRoot}/workspaces`,
			},
			conversations: ({ dir, storage, git, config, service }) => {
				const board = new Tasks(new TaskStore(storage));
				return new Conversations(`${dir}/conversations`, roster, {
					fs: ctx.fs,
					kimiHome:
						ctx.ps.env("KIMI_CODE_HOME") ??
						`${ctx.ps.env("HOME") ?? homedir()}/.kimi-code`,
					storage: storage.within("conversations"),
					artifacts: artifactLimits(config),
					ownsMedia: (path) =>
						service.owns(path) ||
						board.owns(path) ||
						service.finished.owns(path),
					isMerging: async (task) => {
						const worktree = await service.find(task);
						return (
							worktree.status === "merging" || worktree.mergeSince !== null
						);
					},
					launcher: worker,
					placer: placement.project(git.root),
					machine: worker,
					log: ctx.log,
					starting,
					offered,
					limits,
					health,
					adherence,
					outcomes,
					decisions: new ReplicatedDecisionsLog(storage).mirror(
						decisions,
						ctx.log,
					),
					spend: { ledger: spend, prices: outcomes.prices },
					readLimits: async (agent) =>
						isAntigravity(agent)
							? antigravityLimits({
									ps: ctx.ps,
									now: () => wallClock.now(),
									cwd: git.root,
								})
							: isCodex(agent)
								? codexLimits({
										launch: worker.launch,
										timer: new SystemTimer(),
										now: () => wallClock.now(),
										cwd: git.root,
										codex: ctx.ps.env("CODEX_PATH"),
									})
								: isKimi(agent)
									? kimiLimits({
											fs: ctx.fs,
											now: () => wallClock.now(),
											home:
												ctx.ps.env("KIMI_CODE_HOME") ??
												`${ctx.ps.env("HOME") ?? homedir()}/.kimi-code`,
											baseUrl: ctx.ps.env("KIMI_CODE_BASE_URL"),
										})
									: [],
					watch: new Watch(workerGit(git.root, worker)),
					root: git.root,
					projects,
				});
			},
			// A login shell, as a terminal window opens, so the person's PATH
			// and aliases are there.
			shell: [ctx.ps.env("SHELL") ?? "/bin/sh", "-l"],
			newest: () => newest(),
			running,
			source: () => checkout.commit(),
			stuck: () => checkout.stuck(),
			unbuilt: ctx.ps.env(UNBUILT) !== undefined,
			slot: slotOf(ctx.ps.env(SLOT) ?? ""),
			servers: () => devServers(ctx),
			exit: (code) => ctx.ps.exit(code),
			workerSocket: workerSocketPath(ctx.ps),
			workers,
			worker,
			coordinator,
			limits,
		},
	);
	// Backstop for the long-running server: log any unhandled rejection with its
	// stack instead of letting Bun exit and kill every running agent. Tests and
	// CLI commands do not run this path, so bugs still fail loudly there.
	const rejections = ctx.ps.on("unhandledRejection", (reason: unknown) => {
		const detail =
			reason instanceof Error
				? (reason.stack ?? reason.message)
				: String(reason);
		ctx.log.error(`unhandled rejection (server kept running): ${detail}`);
	});
	const loop = new LoopWatch(ctx.log);
	return {
		port: server.port,
		disposeAsync: async () => {
			rejections.dispose();
			loop.dispose();
			await server.disposeAsync();
			decisions.dispose();
		},
	};
}

/**
 * The config of the repository `splates server` was started in, if it was
 * started in one, for the tunnel it names: the one thing it reads from
 * where it runs. Null outside a repository. A slot, which serves a task's
 * own code, reads its worktree's; any other, the main tree's.
 */
async function startedIn(
	{ fs, ps }: SplatesDeps,
	slot: boolean,
): Promise<Config | null> {
	const { exitCode, stdout } = await ps.spawnCapture(
		slot
			? ["git", "rev-parse", "--show-toplevel"]
			: ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
		{ cwd: ps.cwd() },
	);
	if (exitCode !== 0) {
		return null;
	}
	const root = slot ? stdout.trim() : dirname(stdout.trim());
	return loadConfig(root, { fs, git: new Git(root, { ps, fs }) });
}

/** The flags `splates server` takes, as `serveDev` reads them. */
export interface DevFlags {
	port: number;
	"allow-hosts": string;
	"access-team": string;
	"access-aud": string;
	tunnel: string;
	"tunnel-name": string;
	"ports-host": string;
	keepalive: boolean;
	slot: boolean;
}
