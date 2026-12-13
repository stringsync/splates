import { realpath } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { type Fs, NodeFs } from "core/system";
import type { ArtifactLimits } from "../artifacts";
import { Git } from "../git";
import { checkSignalFunctions } from "../signals/call";
import {
	MAX_UPLOAD_BYTES,
	MEDIA_CAPACITY,
	MEDIA_RETENTION_MS,
} from "../uploads";
import type { Config } from "./config";
import { checkOverlapIgnore } from "./overlap-ignore";
import { recLogSources } from "./rec-logs";
import { Scopes } from "./scopes";

/** Reads the TypeScript files a repo keeps its settings in, through `fs`. */
export class ConfigFiles {
	constructor(private readonly fs: Fs = new NodeFs()) {}

	/**
	 * What `root`'s `splates.config.ts` names, or nothing when there is no such
	 * file.
	 */
	async read(root: string): Promise<Partial<Config>> {
		return (await this.importConfig(root)) as Partial<Config>;
	}

	/**
	 * Everything `root`'s `splates.config.ts` exports as its default, unchecked, or
	 * nothing when there is no such file.
	 */
	importConfig(root: string): Promise<Record<string, unknown>> {
		return this.importDefault(root, CONFIG_FILE);
	}

	/**
	 * Read `file` relative to the repository's `root`, returning its default
	 * export or an empty record when absent. Throws if the file cannot load;
	 * call again after an edit to read the updated settings.
	 */
	async importDefault(
		root: string,
		file: string,
	): Promise<Record<string, unknown>> {
		const path = `${root}/${file}`;
		if (!(await this.fs.exists(path))) {
			return {};
		}
		// `import()` keeps a module for as long as the process runs, keyed by what
		// it was asked for, so asking by the file's contents re-imports it only
		// once it has changed.
		const version = Bun.hash(await this.fs.read(path)).toString(36);
		// Asked through a symlinked directory, such as macOS's `/var`, Bun's
		// resolver misses a file made after it first listed the directory. Not on
		// disk, as a fake `fs` has it, the path stays as it is.
		const real = await realpath(path).catch(() => path);
		// Falling back to the defaults would be worse than failing: a config splates
		// silently ignored is a `preMerge` gate that silently stopped running.
		const mod = (await import(`${real}?v=${version}`).catch(
			(cause: unknown) => {
				throw new Error(
					`could not load ${path}: ${cause}. Its imports may be stale: try \`bun install\` in ${root}.`,
					{ cause },
				);
			},
		)) as { default?: Record<string, unknown> };
		return mod.default ?? {};
	}
}

/** What `splates.config.ts` leaves the artifact limits at unless it says otherwise. */
export const ARTIFACT_LIMITS: ArtifactLimits = {
	file: 50 * 1024 * 1024,
	conversation: 250 * 1024 * 1024,
	project: 2 * 1024 * 1024 * 1024,
};

/** How long a merge's gate may run before it is killed, on a machine whose cores it fits, unless `preMergeTimeoutMs` says otherwise. */
const PREMERGE_TIMEOUT_MS = 3 * 60 * 1000;

/** The file a repo's settings are in, at its root. */
export const CONFIG_FILE = "splates.config.ts";

interface LoadConfigOptions {
	/** What `splates.config.ts` is looked for through; the real one by default. */
	fs?: Fs;
	/** What the trunk is detected through; the repo's own git by default. */
	git?: Git;
}

/**
 * The settings splates runs a repo with: what `splates.config.ts` names, then the
 * branch `origin/HEAD` points at for the trunk, then splates's own defaults.
 * Throws when the config file is there but cannot be imported.
 */
export async function loadConfig(
	root: string,
	opts: LoadConfigOptions = {},
): Promise<Config> {
	const found = renamedSettings(await new ConfigFiles(opts.fs).read(root));
	// Only a repo that has not said which branch is its trunk pays for the
	// detecting spawn.
	const trunk =
		found.trunk ??
		(await (opts.git ?? new Git(root)).defaultBranch()) ??
		"main";
	const config = { ...defaults(root, trunk), ...found };
	// Refused here, as a config splates half understood would put a task's
	// changes in the wrong project.
	new Scopes(config, basename(root));
	return config;
}

/**
 * `found` with each setting under the name this splates reads it by: a
 * `splates.config.ts` from before todos became tasks says `todoStalenessMs`.
 */
function renamedSettings(
	found: Partial<Config> & { todoStalenessMs?: number },
): Partial<Config> {
	const { todoStalenessMs, ...rest } = found;
	checkCommands(rest.ships, "ships", "ship", "bin/mdom ship");
	checkCommands(rest.rigs, "rigs", "rig", "bin/vex rig");
	checkOverlapIgnore(rest.overlapIgnore);
	checkSignalFunctions(rest.signals);
	checkPreMergeTimeout(rest.preMergeTimeoutMs);
	checkPositiveNumber(
		rest.finishedRetentionMs,
		"finishedRetentionMs",
		"30 * 24 * 60 * 60 * 1000",
	);
	checkPositiveNumber(
		rest.finishedMediaRetentionMs,
		"finishedMediaRetentionMs",
		"14 * 24 * 60 * 60 * 1000",
	);
	checkPositiveNumber(
		rest.finishedMediaCapacity,
		"finishedMediaCapacity",
		"500 * 1024 * 1024",
	);
	checkPositiveNumber(
		rest.maxUploadBytes,
		"maxUploadBytes",
		"2 * 1024 * 1024 * 1024",
	);
	checkPositiveNumber(
		rest.mediaCapacity,
		"mediaCapacity",
		"5 * 1024 * 1024 * 1024",
	);
	checkPositiveNumber(
		rest.mediaRetentionMs,
		"mediaRetentionMs",
		"14 * 24 * 60 * 60 * 1000",
	);
	recLogSources(rest.rec);
	return todoStalenessMs === undefined || rest.taskStalenessMs !== undefined
		? rest
		: { ...rest, taskStalenessMs: todoStalenessMs };
}

/** Refuses a numeric setting that is not a positive finite number. */
function checkPositiveNumber(
	value: unknown,
	key: string,
	example: string,
): void {
	if (value === undefined) {
		return;
	}
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		throw new Error(
			`splates.config.ts: \`${key}\` is a positive number, as ${example}`,
		);
	}
}

/** Refuses a `preMergeTimeoutMs` that is not a positive number of milliseconds. */
function checkPreMergeTimeout(ms: unknown): void {
	if (ms === undefined) {
		return;
	}
	if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) {
		throw new Error(
			"splates.config.ts: `preMergeTimeoutMs` is a positive number of milliseconds, as 6 * 60 * 1000",
		);
	}
}

/**
 * Refuses a `ships` or `rigs` that is not a list of commands, as the legacy
 * ships record was.
 */
function checkCommands(
	commands: unknown,
	key: string,
	kind: string,
	example: string,
): void {
	if (commands === undefined || commands === null) {
		return;
	}
	if (!Array.isArray(commands)) {
		throw new Error(
			`splates.config.ts: \`${key}\` is a list of ${kind} commands, as ["${example}"]`,
		);
	}
	for (const command of commands) {
		if (typeof command !== "string" || !command.trim()) {
			throw new Error(
				`splates.config.ts: each of \`${key}\` is a command, as "${example}"`,
			);
		}
	}
}

function defaults(root: string, trunk: string): Config {
	return {
		trunk,
		remote: null,
		// Spotlight skips a folder named `*.noindex`, and only that: indexing
		// every `bun install` and removal in the worktrees kept two cores busy
		// and made timing tests fail the merge gate. A file marking the folder,
		// `.metadata_never_index`, is ignored by macOS 26.
		worktreeRoot: resolve(root, "..", `${basename(root)}-splates.noindex`),
		postCheckout: null,
		postRewrite: null,
		preMerge: null,
		preLock: null,
		preMergeTimeoutMs: PREMERGE_TIMEOUT_MS,
		ship: null,

		afterBump: null,
		on: {},
		autoAllowBusyRuns: false,
		leaseStalenessMs: 90_000,
		mergeRetryCount: 5,
		mergeConflictCount: 10,
		removedCapacity: 50,
		finishedCapacity: 50_000,
		finishedRetentionMs: 30 * 24 * 60 * 60 * 1000,
		finishedMediaRetentionMs: 14 * 24 * 60 * 60 * 1000,
		finishedMediaCapacity: 500 * 1024 * 1024,
		maxUploadBytes: MAX_UPLOAD_BYTES,
		mediaCapacity: MEDIA_CAPACITY,
		mediaRetentionMs: MEDIA_RETENTION_MS,
		logCapacity: 1000,
		taskStalenessMs: 30 * 24 * 60 * 60 * 1000,
		attachmentCapacity: 100 * 1024 * 1024,
		artifactFileCapacity: ARTIFACT_LIMITS.file,
		artifactConversationCapacity: ARTIFACT_LIMITS.conversation,
		artifactProjectCapacity: ARTIFACT_LIMITS.project,
		vet: "vet/bin/vet",
		tunnel: null,
		platform: null,
		replica: null,
		dictationWords: [],
		projects: null,
		ships: [],
		rigs: [],
		shared: [],
		overlapIgnore: [],
		rec: null,
		signals: {},
	};
}
