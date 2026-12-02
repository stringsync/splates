import { loadavg } from "node:os";
import { basename } from "node:path";
import type { Resource } from "core/disposable";
import { messageOf } from "core/error";
import type { Fs } from "core/system";
import { Duration, SystemTimer, sleep } from "core/time";
import type { Config } from "../config";
import type { Git } from "../git";
import {
	CHECKED_COMMIT,
	GATE_DEADLINE,
	GATE_PHASES,
	type LockHold,
	type PlacedAcquireOptions,
	type PlacedLock,
	PREMERGE_HELD,
	PREMERGE_HOLD_MS,
	RECENT_FAILED_FILES,
} from "../server/shared";
import type { LivePhase } from "../tasks";
import type { Shell } from "../terminal";
import { type GateTrail, gateDeadline } from "./gate-trail";
import type { MergeTiming } from "./merge-timing";
import { OutputFile } from "./output-file";
import { TimedPhases } from "./timed-phases";

const timer = new SystemTimer();

/** How often a whole gate's phases are read while it runs, to show it moving. */
const PHASES_EVERY_MS = 2000;

/** Told a whole gate's phases so far each time they change while it runs. */
type OnPhases = (phases: LivePhase[]) => Promise<void>;

/** How long a merge waits for the premerge lock before its line says it is queued. */
export const QUEUED_AFTER_MS = 1000;

/** What the premerge lock is held past a run's deadline, for the kill and the reads after it. */
const HOLD_PAST_DEADLINE_MS = 30_000;

/** Attempts to remove a gate checkout before giving up on a busy mount. */
const CHECKOUT_REMOVE_ATTEMPTS = 5;

/** Pause between checkout removal retries while killed children release mounts. */
const CHECKOUT_REMOVE_DELAY_MS = 250;

const TRANSIENT_REMOVE_ERROR =
	/permission denied|resource busy|not empty|ebusy|eacces|eperm|enotempty/i;
/** A scratch checkout of one commit, gone once disposed of. */
export interface Checkout extends AsyncDisposable {
	path: string;
}

/** A hook's output and its fresh JUnit report, kept together for attribution. */
export interface GateRun {
	exitCode: number;
	stdout: string;
	stderr: string;
	xml: string;
	/** Whether it ran past its timeout and was killed. */
	timedOut?: boolean;
	/** How long it had before it would be killed; left out when nothing ran. */
	deadlineMs?: number;
}

/** Optional settings for a `MergeGate`. */
interface MergeGateOptions {
	timeoutMs?: number;
	phasesEveryMs?: number;
	/** Pause between checkout removal retries on busy/permission errors; 0 in tests. */
	checkoutRemoveDelayMs?: number;
}

/**
 * Runs merge checks on this machine, including isolated retests: one merge's
 * gate at a time, holding the machine's premerge lock, each killed past
 * `timeoutMs`, which a whole gate stretches by its load (`gateDeadline`).
 */
export class MergeGate {
	private readonly timeoutMs: number;
	private readonly phasesEveryMs: number;
	private readonly checkoutRemoveDelayMs: number;
	/** This gate's holding of the premerge lock, from `reserve`, until it is disposed of. */
	private held: LockHold | null = null;

	constructor(
		private readonly git: Git,
		private readonly shell: Shell,
		private readonly fs: Fs,
		private readonly config: Config,
		private readonly timing: MergeTiming,
		private readonly premerge: PlacedLock,
		/** Sizes each run's workers, by the load less the gate before's share. */
		private readonly trail: GateTrail,
		opts: MergeGateOptions = {},
	) {
		this.timeoutMs = opts.timeoutMs ?? config.preMergeTimeoutMs;
		this.phasesEveryMs = opts.phasesEveryMs ?? PHASES_EVERY_MS;
		this.checkoutRemoveDelayMs =
			opts.checkoutRemoveDelayMs ?? CHECKOUT_REMOVE_DELAY_MS;
	}

	/**
	 * Holds the machine's premerge lock for a gate run, waiting for any other
	 * premerge on the machine: call it before a merge takes a tree lock, and
	 * dispose of the result once the gate and its retests are done.
	 */
	async reserve(
		/**
		 * Called when the lock is not had within `QUEUED_AFTER_MS`, with this
		 * merge's place in line (1 is next), and again each time the place
		 * changes, one call at a time.
		 */
		onQueued: (place: number) => Promise<void> = async () => {},
		/** Aborted by a merge that stops wanting the lock, as a batch's follower does once it is landed. */
		signal?: AbortSignal,
		opts?: PlacedAcquireOptions,
	): Promise<AsyncDisposable> {
		if (!this.command) {
			return { [Symbol.asyncDispose]: async () => {} };
		}
		using _wait = this.timing.track("capacityWaitMs");
		let place = 1;
		let queued = false;
		let telling = Promise.resolve();
		const tell = (at: number): Promise<void> => {
			telling = telling.then(() => onQueued(at));
			return telling;
		};
		const onPlace = (at: number) => {
			place = at;
			return queued ? tell(at) : undefined;
		};
		const held: Promise<LockHold> =
			this.premerge.hold?.(onPlace, signal, opts) ??
			this.premerge.acquire(onPlace, signal, opts).then(() => ({
				renew: (holdMs?: number) => this.premerge.renew?.(holdMs),
				release: () => this.premerge.release(),
			}));
		// A `Lock` cannot be tried without waiting, so a lock not had soon is taken as held.
		let timeout: Resource | undefined;
		let hold: LockHold | false;
		try {
			hold = await Promise.race([
				held,
				new Promise<false>((resolve) => {
					timeout = timer.setTimeout(
						() => resolve(false),
						Duration.ms(QUEUED_AFTER_MS),
					);
				}),
			]);
		} finally {
			timeout?.dispose();
		}
		if (hold === false) {
			queued = true;
			await tell(place);
			hold = await held;
			await telling;
		}
		const mine = hold;
		this.held = mine;
		return {
			[Symbol.asyncDispose]: async () => {
				if (this.held === mine) {
					this.held = null;
				}
				await mine.release();
			},
		};
	}

	/**
	 * Starts over the premerge hold before a bounded step of setup under it
	 * (a rebase, stacking a batch's follower, checking its tip out), for as
	 * long as such a step may run.
	 */
	renew(): void {
		this.renewFor(SETUP_MS + HOLD_PAST_DEADLINE_MS);
	}

	/** Renews this gate's own holding when it has one, so a holding the lock let go of never renews a later holder's. */
	private renewFor(holdMs?: number): void {
		if (this.held !== null) {
			this.held.renew(holdMs);
		} else {
			this.premerge.renew?.(holdMs);
		}
	}

	/** The checks to run before the merge waits for the lock, or "". */
	get preLock(): string {
		return this.config.preLock ?? "";
	}

	/**
	 * Runs the `preLock` checks in `cwd`: call it before the merge joins the
	 * line, and the whole gate skips them once they passed on this commit.
	 */
	// Needs neither the lock nor the cores, so it is not timed as the gate and holds nothing.
	async checkBeforeLock(
		cwd: string,
		task: string,
		output?: string,
	): Promise<GateRun> {
		const command = this.config.preLock;
		if (!command) {
			return { exitCode: 0, stdout: "", stderr: "", xml: "" };
		}
		const head = (await this.git.out(cwd, "rev-parse", "HEAD")).trim();
		await using printed = this.printed(output);
		const run = await this.shell.run(command, cwd, {
			env: { SPLATES_TASK: task, SPLATES_WORKTREE: cwd },
			timeoutMs: SETUP_MS,
			...(printed === null ? {} : { watcher: printed.watcher }),
		});
		if (run.exitCode === 0) {
			this.checked = head;
		}
		return { ...run, xml: "" };
	}

	/** The commit the `preLock` checks passed on, if they did. */
	private checked: string | undefined;

	/** The file a command's output goes to as it prints, when given one. */
	private printed(output: string | undefined): OutputFile | null {
		return output === undefined ? null : new OutputFile(this.fs, output);
	}

	/** How long the whole gate may run before it is killed, on a machine whose cores it fits. */
	get timeout(): Duration {
		return Duration.ms(this.timeoutMs);
	}

	get command(): string {
		return [this.config.postRewrite, this.config.preMerge]
			.filter(Boolean)
			.join(" && ");
	}

	/**
	 * Runs the gate in `cwd`, or just the test `files` of a retest, which with
	 * `at` run on that commit of the repository instead. The whole gate runs
	 * the `recent` test files that failed earlier gates before the rest, and
	 * tells `onPhases` its phases as they start and end, and what it prints to
	 * the file at `output`.
	 */
	async run(
		cwd: string,
		task: string,
		{
			files,
			at,
			recent,
			onPhases,
			output,
		}: {
			files?: string[];
			at?: string;
			recent?: string[];
			onPhases?: OnPhases;
			output?: string;
		} = {},
	): Promise<GateRun> {
		using _time = this.timing.track("gateMs");
		// Each run is bounded on its own, so the hold starts over with it: a
		// batch's rounds and retests add up past one hold without any hanging.
		this.renewFor();
		try {
			if (files === undefined ? !this.command : false) {
				return { exitCode: 0, stdout: "", stderr: "", xml: "" };
			}
			return await this.runHere(cwd, task, {
				files,
				at,
				recent,
				onPhases,
				output,
			});
		} catch (error) {
			return { exitCode: 1, stdout: "", stderr: String(error), xml: "" };
		}
	}

	/** Here, under the premerge lock; a retest `at` a commit in a checkout of it made for the run. */
	private async runHere(
		cwd: string,
		task: string,
		{
			files,
			at,
			recent,
			onPhases,
			output,
		}: {
			files?: string[];
			at?: string;
			recent?: string[];
			onPhases?: OnPhases;
			output?: string;
		},
	): Promise<GateRun> {
		if (at !== undefined) {
			// Making the baseline and installing its dependencies run before the
			// tests renew the hold, so they have one of their own.
			this.renew();
			let scratch: Checkout;
			try {
				scratch = await this.checkout(cwd, at, "splates-attribution");
			} catch (error) {
				return {
					exitCode: 1,
					stdout: "",
					stderr: `Could not create the baseline checkout: ${messageOf(error)}`,
					xml: "",
				};
			}
			let result: GateRun;
			try {
				// The baseline needs its own dependencies, never the task's node_modules.
				this.renew();
				const prepared = await this.prepare(scratch.path, task);
				result =
					prepared.exitCode === 0
						? await this.runIn(scratch.path, task, files, recent)
						: {
								...prepared,
								stderr: `Baseline setup failed: ${prepared.stdout}\n${prepared.stderr}`,
							};
			} catch (error) {
				result = { exitCode: 1, stdout: "", stderr: String(error), xml: "" };
			}
			try {
				await scratch[Symbol.asyncDispose]();
			} catch (error) {
				return {
					exitCode: 1,
					stdout: "",
					stderr: `Could not remove attribution checkout ${scratch.path}: ${messageOf(error)}`,
					xml: "",
				};
			}
			return result;
		}
		return this.runIn(cwd, task, files, recent, onPhases, output);
	}

	/**
	 * A detached checkout of `at` named `name` beside the task worktrees, as
	 * a batch gates its stacked tip in, removed when disposed of; throws when
	 * git cannot make or remove it. Run the whole gate there with `run`,
	 * which installs its dependencies as the command's `postRewrite` does.
	 */
	// Never inside the git directory: biome finds no `package.json` under
	// `.git`, so the gate's checks failed there before any test ran.
	async checkout(cwd: string, at: string, name: string): Promise<Checkout> {
		const path = `${this.config.worktreeRoot}/.gates/${basename(cwd)}-${name}`;
		// One a crashed or timed-out gate left behind would stop git adding it again.
		await this.git.removeWorktree(path);
		if (await this.fs.exists(path)) {
			await this.rmCheckoutDir(path);
			await this.git.pruneWorktrees();
		}
		const added = await this.git.run(
			cwd,
			"worktree",
			"add",
			"--detach",
			path,
			at,
		);
		if (added.code !== 0) {
			throw new Error(added.stderr || added.stdout);
		}
		return {
			path,
			[Symbol.asyncDispose]: () => this.disposeCheckout(path),
		};
	}

	/**
	 * Removes a scratch checkout, retrying briefly when a killed child (such as
	 * Docker over virtiofs) still holds a mount and falling back to removing an
	 * unregistered leftover directory plus pruning git's worktree metadata.
	 */
	private async disposeCheckout(path: string): Promise<void> {
		let removed = await this.git.removeWorktree(path);
		for (
			let attempt = 1;
			removed.code !== 0 &&
			attempt < CHECKOUT_REMOVE_ATTEMPTS &&
			isTransientRemoveMessage(removed.stderr || removed.stdout);
			attempt++
		) {
			await this.pauseCheckoutRemove();
			removed = await this.git.removeWorktree(path);
		}
		if (removed.code === 0) {
			return;
		}
		const message = removed.stderr || removed.stdout;
		if (
			!isTransientRemoveMessage(message) &&
			!message.includes("is not a working tree")
		) {
			throw new Error(message);
		}
		if (await this.fs.exists(path)) {
			await this.rmCheckoutDir(path);
		}
		await this.git.pruneWorktrees();
	}

	private async rmCheckoutDir(path: string): Promise<void> {
		for (let attempt = 0; ; attempt++) {
			try {
				await this.fs.rm(path, { recursive: true, force: true });
				return;
			} catch (error) {
				if (
					attempt + 1 >= CHECKOUT_REMOVE_ATTEMPTS ||
					!isTransientRemoveError(error)
				) {
					throw error;
				}
				await this.pauseCheckoutRemove();
			}
		}
	}

	private async pauseCheckoutRemove(): Promise<void> {
		if (this.checkoutRemoveDelayMs > 0) {
			await sleep(Duration.ms(this.checkoutRemoveDelayMs));
		}
	}

	private async runIn(
		cwd: string,
		task: string,
		files: string[] | undefined,
		recent: string[] = [],
		onPhases?: OnPhases,
		output?: string,
	): Promise<GateRun> {
		const gitDir = (
			await this.git.out(cwd, "rev-parse", "--absolute-git-dir")
		).trim();
		const report = `${gitDir}/splates-test-report.xml`;
		const phases = `${gitDir}/splates-gate-phases.jsonl`;
		await this.fs.rm(report, { force: true });
		await this.fs.rm(phases, { force: true });
		const command =
			files === undefined
				? this.config.preMerge
				: [
						"bun test --timeout 30000 --reporter=junit",
						`--reporter-outfile=${quoted(report)}`,
						...files.map((file) => quoted(`./${file}`)),
					].join(" ");
		const sizing = await this.trail.sizing();
		const load = loadavg()[0] ?? 0;
		const { workers } = sizing;
		const timeoutMs =
			files === undefined ? gateDeadline(this.timeoutMs, sizing) : 180_000;
		// A run given longer than the hold keeps the lock for all of it, and
		// the kill and its reads after.
		if (timeoutMs + HOLD_PAST_DEADLINE_MS > PREMERGE_HOLD_MS) {
			this.renewFor(timeoutMs + HOLD_PAST_DEADLINE_MS);
		}
		const started = performance.now();
		await using _watch = this.watchPhases(
			files === undefined ? onPhases : undefined,
			phases,
		);
		await using printed = this.printed(output);
		const env = {
			SPLATES_TASK: task,
			SPLATES_WORKTREE: cwd,
			SPLATES_TEST_REPORT: report,
			[PREMERGE_HELD]: "1",
			...(files === undefined && this.checked !== undefined
				? { [CHECKED_COMMIT]: this.checked }
				: {}),
			SPLATES_CORES: String(workers),
			...(files === undefined
				? {
						[GATE_PHASES]: phases,
						[GATE_DEADLINE]: String(timeoutMs),
						...(recent.length
							? { [RECENT_FAILED_FILES]: recent.join("\n") }
							: {}),
					}
				: {}),
		};
		const shellOptions = (ms: number) => ({
			...(printed === null ? {} : { watcher: printed.watcher }),
			env,
			timeoutMs: ms,
		});
		// postRewrite is its own step, so the deadline's SIGTERM reaches the
		// preMerge command itself, not a shell waiting on it.
		const installed =
			files === undefined && this.config.postRewrite
				? await this.shell.run(
						this.config.postRewrite,
						cwd,
						shellOptions(timeoutMs),
					)
				: null;
		const run =
			installed !== null && installed.exitCode !== 0
				? installed
				: await this.shell.run(
						command ?? "",
						cwd,
						shellOptions(
							Math.max(1, Math.ceil(timeoutMs - (performance.now() - started))),
						),
					);
		const ranMs = performance.now() - started;
		// A record lost only sizes the next gate by the whole load, as before.
		await this.trail.ran(workers, Duration.ms(ranMs)).catch(() => {});
		if (files === undefined) {
			const timed = new TimedPhases(await this.fs.read(phases).catch(() => ""));
			const peakMb = timed.peaks();
			const within = timed.within();
			this.timing.gated({
				workers,
				load,
				deadlineMs: timeoutMs,
				ms: timed.of(ranMs),
				...(Object.keys(peakMb).length ? { peakMb } : {}),
				...(Object.keys(within).length ? { within } : {}),
			});
		}
		return {
			...run,
			xml: await this.fs.read(report).catch(() => ""),
			timedOut: run.exitCode !== 0 && ranMs >= timeoutMs,
			deadlineMs: timeoutMs,
		};
	}

	/**
	 * Reads the phases file at `path` every few seconds until disposed of,
	 * telling `onPhases` whenever what it lists changed. A read or a telling
	 * that fails only leaves the page a step behind.
	 */
	private watchPhases(
		onPhases: OnPhases | undefined,
		path: string,
	): AsyncDisposable {
		if (onPhases === undefined) {
			return { [Symbol.asyncDispose]: async () => {} };
		}
		let told = "[]";
		let telling: Promise<void> = Promise.resolve();
		const look = async () => {
			const phases = new TimedPhases(
				await this.fs.read(path).catch(() => ""),
			).live();
			const said = JSON.stringify(phases);
			if (said !== told) {
				told = said;
				await onPhases(phases).catch(() => {});
			}
		};
		const interval = timer.setInterval(() => {
			// One at a time, so an older list never lands after a newer one.
			telling = telling.then(look);
		}, Duration.ms(this.phasesEveryMs));
		return {
			[Symbol.asyncDispose]: async () => {
				interval.dispose();
				await telling;
			},
		};
	}

	/** The baseline needs its own dependencies, never the task's node_modules. */
	private async prepare(cwd: string, task: string): Promise<GateRun> {
		if (!this.config.postRewrite) {
			return { exitCode: 0, stdout: "", stderr: "", xml: "" };
		}
		const run = await this.shell.run(this.config.postRewrite, cwd, {
			env: { SPLATES_TASK: task, SPLATES_WORKTREE: cwd },
			timeoutMs: SETUP_MS,
		});
		return { ...run, xml: "" };
	}
}

function quoted(text: string): string {
	return `'${text.replaceAll("'", `'\\''`)}'`;
}

function isTransientRemoveMessage(message: string): boolean {
	return TRANSIENT_REMOVE_ERROR.test(message);
}

function isTransientRemoveError(error: unknown): boolean {
	const code = (error as { code?: string } | null)?.code;
	if (
		code === "EACCES" ||
		code === "EPERM" ||
		code === "EBUSY" ||
		code === "ENOTEMPTY"
	) {
		return true;
	}
	return isTransientRemoveMessage(messageOf(error));
}

/** How long a setup step may run: a `postRewrite` install, or the checks before the lock. */
const SETUP_MS = 180_000;
