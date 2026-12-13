import type { TaskEventName } from "../hooks";
import type { ReplicaPlace } from "../replica";
import type { SignalFunction } from "../signals/call";
import type { TunnelProvider } from "../tunnel";

export interface Config {
	/**
	 * The integration branch name. `merge` rebases a task onto this branch and
	 * then fast-forwards it to the result; new worktrees start from it.
	 */
	trunk: string;
	/**
	 * The git remote each task's branch is pushed to as `splates/<task>`,
	 * after every commit and at every checkpoint, so a task outlives the
	 * machine it runs on: the project's GitHub origin, as `"origin"`. With
	 * one, trunk is the remote's: a merge rebases onto it and the
	 * server alone pushes it. Unset, it is `"origin"` where the
	 * server is deployed or being and `origin` is an SSH URL, and null
	 * elsewhere, which pushes nothing, so tasks live on this machine alone;
	 * `null` set here keeps it so everywhere.
	 */
	remote: string | null;
	/** Directory holding one worktree per task, a sibling of the repo. */
	worktreeRoot: string;
	/** Command run by `add` in the new worktree, via `sh -c`. */
	postCheckout: string | null;
	/**
	 * Command run by `merge` after the rebase, before `preMerge`, via `sh -c`.
	 * A rebase can bring in a dependency the worktree has never installed, and
	 * whatever `preMerge` runs needs it. A ship runs it too, in the main tree
	 * before its command, and so does a landing that changes a lockfile.
	 */
	postRewrite: string | null;
	/**
	 * Command run by `merge` after the rebase, via `sh -c`. The last gate before
	 * the branch lands: a nonzero exit rolls the branch back and leaves the base
	 * untouched. Tests are the obvious thing to put here, but splates has no
	 * opinion; a repo with nothing to run leaves it null and merges on a green
	 * rebase alone.
	 *
	 * To have `merge` queue a task for each test slower than 5 seconds, write a
	 * JUnit XML report to the path in `$SPLATES_TEST_REPORT`, as `bun test
	 * --reporter=junit --reporter-outfile="$SPLATES_TEST_REPORT"` does.
	 * A Bun report also enables selective failure attribution: only failures
	 * reproduced with the task after passing on its base spend an attempt.
	 * Missing reports and inconclusive retests hold the merge without charging.
	 */
	preMerge: string | null;
	/**
	 * Command run by `merge` after the first rebase, via `sh -c`, before the
	 * merge waits for the premerge lock, so a check that needs neither the lock
	 * nor the cores fails without the wait. A nonzero exit refuses the merge as
	 * a failed gate. `preMerge` then runs with `$SPLATES_CHECKED` set to the
	 * commit this passed on, so it can skip what that run covered.
	 */
	preLock: string | null;
	/**
	 * How long `preMerge` may run before it is killed, on a machine whose cores
	 * it fits; a gate under load stretches this by its share of the load, up to
	 * twice. Three minutes by default.
	 */
	preMergeTimeoutMs: number;
	/**
	 * Command `splates ship` runs from the root, via `sh -c`, to release the
	 * project: publish its public packages at their next version and leave the
	 * release committed and tagged on the trunk, as `"wiz dev ship"`. Null
	 * means the project is never shipped from splates, though it still takes
	 * the bumps of those it depends on.
	 */
	ship: string | null;
	/**
	 * Command a project that pins this one's packages runs once a ship's
	 * cascade has moved its pins to the versions this one shipped, after `bun
	 * install`: its bump task lists it as a step for the agent to run in the
	 * task's worktree and commit what it changed, as `"bunx
	 * @stringsync/splates refresh"`. Null asks nothing past the install.
	 */
	afterBump: string | null;
	/**
	 * Commands run on task events, via `sh -c` in a detached checkout of
	 * trunk's tip readied with `postCheckout` and removed once the command
	 * exits, never the main tree (keep state in the git common dir), with the
	 * event in `$SPLATES_EVENT`, its tasks' numbers in `$SPLATES_TASKS`, comma
	 * separated, the started task's name, if any, in `$SPLATES_TASK`, and the
	 * hook's identity in `$SPLATES_HOOK` (allowing `splates signal fire` without
	 * a conversation): `{ "task.done": "./notify-team" }`. Checked in, so shell
	 * commands only; an agent hook spends its person's tokens, so each person
	 * sets their own from the Setup page or `splates hook add`.
	 */
	on: Partial<Record<TaskEventName, string>>;
	/**
	 * Whether the server answers a run-command card for the agent once the
	 * machine is no longer busy, when the card says its only reason for asking
	 * was that the machine was busy (`Reason: busy`). A card with any other
	 * reason (`risk`, `cost`), or none, always waits for the person.
	 */
	autoAllowBusyRuns: boolean;
	/** How long since its last heartbeat before a task's lease is up for grabs. */
	leaseStalenessMs: number;
	/** Failed `merge` attempts a task gets before only a person's `splates retry` lets it try again. */
	mergeRetryCount: number;
	/**
	 * Maximum conflicted rebases before you must allow more with `splates retry`.
	 * Conflicts count separately from failed merge gates (`mergeRetryCount`).
	 */
	mergeConflictCount: number;
	/**
	 * How many removed task names to remember. Increase this to keep `remove`
	 * reporting "already removed" for older tasks.
	 */
	removedCapacity: number;
	/**
	 * How many finished tasks to keep, each with the `SPLATES.md` it ended on,
	 * for the Tasks page's Finished list, which shows every one kept. The
	 * oldest to finish goes first.
	 */
	finishedCapacity: number;
	/**
	 * How long finished task plans stay in the hot project database before
	 * archiving to plain files beside it (`splates show` still reads archived plans).
	 */
	finishedRetentionMs: number;
	/**
	 * How long finished screenshots and recordings stay on local disk beside
	 * the project database before being pruned.
	 */
	finishedMediaRetentionMs: number;
	/**
	 * Maximum total bytes of finished screenshots and recordings kept on local
	 * disk beside the project database; oldest tasks are pruned first.
	 */
	finishedMediaCapacity: number;
	/** Maximum byte size of a single uploaded file (default 2 GB). */
	maxUploadBytes: number;
	/** Maximum total bytes of local heavy media (videos & files > 16 MB) per project (default 5 GB). */
	mediaCapacity: number;
	/** How long local heavy media stays on disk before automatic pruning (default 14 days). */
	mediaRetentionMs: number;
	/**
	 * Maximum events per log file. Increase this to keep more events together
	 * before the log rotates.
	 */
	logCapacity: number;
	/**
	 * How long a queued task can wait before `merge` stops recommending it and offers
	 * it for removal instead: work deferred that long has usually been done
	 * some other way, or stopped mattering.
	 */
	taskStalenessMs: number;
	/**
	 * How many bytes of files `splates attach` lets one task hold, all of them
	 * together: a screen recording is the one thing here that grows fast.
	 */
	attachmentCapacity: number;
	/** How many bytes one artifact a conversation keeps may be (`artifacts.ts`). */
	artifactFileCapacity: number;
	/**
	 * How many bytes of artifacts one conversation may keep, every version
	 * whose bytes have not been deleted.
	 */
	artifactConversationCapacity: number;
	/** How many bytes of artifacts every conversation in the project may keep together. */
	artifactProjectCapacity: number;
	/**
	 * The command the `splates server` Budget page runs `budgets` with, from
	 * the repo's root: vet, whose `budgets` command keeps them.
	 */
	vet: string;
	/**
	 * What carries `splates server --tunnel` to its public host, a TunnelProvider
	 * of your own for any tunnel; null runs `cloudflared`.
	 */
	tunnel: TunnelProvider | null;
	/**
	 * The platform the project's agents must run on, for a project that
	 * builds only there: its tasks wait for a worker on it rather than run
	 * elsewhere. Null runs them on any.
	 */
	platform: "linux" | "macos" | "windows" | null;
	/**
	 * Where `splates server` keeps a copy of the project's records, a few
	 * seconds behind every change: a bucket of any S3-compatible store, as
	 * `{ provider: "s3", endpoint: "https://<store's endpoint>", bucket: "my-splates" }`,
	 * whose key and secret the Creds page asks for as `REPLICA_ACCESS_KEY` and
	 * `REPLICA_SECRET_KEY`, or a folder, as `{ provider: "dir", path: "/Volumes/Backup/splates" }`.
	 * The copy is where the records move from when the server moves to
	 * another machine. Null keeps none.
	 */
	replica: ReplicaPlace | null;
	/**
	 * Words the composer's mic should spell as written, for everyone who
	 * dictates in the project: its tools, modules and names, as
	 * `["wren", "vet"]`. Splates and the project's name are always
	 * told; each person adds their own on the Setup page.
	 */
	dictationWords: string[];
	/**
	 * The projects inside this repository, each a slug and the path globs
	 * (relative to the root, as `core/**`) it owns, as
	 * `{ core: ["core/**"], wren: ["wren/**"] }`. A repository keeps the git
	 * side (trunk, remote, worktrees, merge lock, hooks); a project is a set
	 * of its paths, and may override `ship` and `afterBump` as
	 * `{ wren: { paths: ["wren/**"], ship: "wren/bin/ship" } }`, falling back
	 * to the repository's for any it leaves out. Two projects may not claim
	 * overlapping paths. Null
	 * makes the whole repository one project at its root.
	 */
	projects: Record<string, string[] | ProjectConfig> | null;
	/**
	 * The commands that ship this repository's targets, as
	 * `["bin/mdom ship", "bin/net ship"]`. Each serves one target or several
	 * with core/ship's `serve`, and runs from the repository's root.
	 */
	ships: string[];
	/**
	 * The commands that declare this repository's dev servers, as
	 * `["bin/vex rig", "bin/s2s rig"]`. Each answers `describe` with the rigs
	 * it serves and `start <rig>` with one of them, from the tree the user
	 * picks; the Rigs page lists them. See `docs/rigs.md`.
	 */
	rigs: string[];
	/**
	 * Path globs that count against no project, such as the root `package.json`
	 * or `bun.lock`, which every project shares. Only read with `projects`.
	 */
	shared: string[];
	/**
	 * Path globs ignored by overlap checks (`splates merge`'s overlap gate,
	 * `splates add`, `splates list`, and `splates show`), in addition to common
	 * lockfiles (`bun.lock`, `bun.lockb`, `package-lock.json`, `pnpm-lock.yaml`,
	 * `yarn.lock`), which are always ignored.
	 */
	overlapIgnore: string[];
	/**
	 * What the Rec page offers to record beside the page, as
	 * `{ logs: [{ name: "api", command: "bin/logs api --since {since} --until {until}" }] }`:
	 * each a log that lives somewhere rec cannot follow (a cloud service, a
	 * remote box), ticked on the page and run once at Stop for the
	 * recording's window. Null offers none.
	 */
	rec: RecConfig | null;
	/**
	 * Signal functions this project declares, each as `{ description, args, main,
	 * examples, poll }`: `args` are fields as `{ type, description, optional }`,
	 * `main` the field a plain value maps to, `poll` a `{ interval, script }` run
	 * with the arguments as JSON in `$SPLATES_ARGS` while something waits. The
	 * prefixes clock., task., machine. and quota. are reserved.
	 */
	signals: Record<string, SignalFunction>;
}

/** What the Rec page offers to record (`rec` in `splates.config.ts`). */
export interface RecConfig {
	/** Log sources, each a ticked choice on the page; none when absent. */
	logs?: RecLogSource[];
}

/**
 * A log a project can bring to a recording: rec runs `command` once at Stop,
 * via the shell in the project's root, with `{since}` and `{until}` (ISO, UTC)
 * or `{sinceMs}` and `{untilMs}` filled in with the recording's window, a
 * minute before it to 30 seconds after, and keeps what it prints as
 * `logs/cmd-<name>.log`.
 */
export interface RecLogSource {
	/** Lowercase letters and digits joined by dashes, unique in the list. */
	name: string;
	/** The shell command that prints the window's lines. */
	command: string;
	/** What a stamp the command prints without an offset means; local when absent. */
	zone?: "utc" | "local";
	/** What the page calls it; the name when absent. */
	label?: string;
}

/** A project inside a repository: its paths, and the ship settings it overrides. */
export interface ProjectConfig {
	/** The path globs the project owns, as `["wren/**"]`. */
	paths: string[];
	/** Overrides `ship` for this project; `null` never ships it. */
	ship?: string | null;
	/** Overrides `afterBump` for this project. */
	afterBump?: string | null;
}

/**
 * What `splates.config.ts` exports as its default, as
 * `{ preMerge: "bun test" } satisfies ConfigFile`, with `ConfigFile` imported
 * type-only from `@stringsync/splates/config` so a reader can import the file
 * without splates installed.
 */
export type ConfigFile = Partial<Config>;

/**
 * Return your project settings with their types checked.
 *
 * @deprecated Use `satisfies ConfigFile` on your default export instead.
 */
export function defineConfig(config: Partial<Config>): Partial<Config> {
	return config;
}
