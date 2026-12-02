import { Disposer, type Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { Duration, SystemClock, SystemTimer, type Timer } from "core/time";
import type { AutoRestart, AutoRestartState } from "./auto-restart";
import type { Restarting } from "./checkpoint-dialog";
import {
	badgeOf,
	type Run,
	type Slide,
	slideOf,
	standing,
	titleOf,
} from "./checkpoint-slide";
import {
	listProjects,
	type ProjectChoice,
	type Projects,
	powerNow,
} from "./project-api";
import { refusalOf } from "./refusal";
import { ontoOf } from "./release";

export type CheckpointControllerEvents = { changed: undefined };

/** Configuration for `CheckpointController`. */
export interface CheckpointControllerOptions {
	autoRestart: AutoRestart;
	every: Duration;
	restartShown: Duration;
	reload: () => void;
	noticeTimer: Timer;
}

/**
 * Coordinates the page's checkpoint and Power state machine: project polling,
 * restart/shutdown slides, reload handoff, inline update confirmation, and
 * auto-restart countdown coordination.
 */
export class CheckpointController
	implements Eventful<CheckpointControllerEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<CheckpointControllerEvents>();
	readonly events = this.dispatcher.events;

	private listed: Projects | null = null;
	private open = false;
	private restartDone: boolean;
	private askingRestart = false;
	private from: string | null;
	private checkpoint = true;
	private ended: Ended | null = null;
	private restarting: Restarting | null = null;
	private back: string | null = null;
	private unreachable = false;
	private refusal: string | null = null;
	private auto: AutoRestartState;

	private reloadFn: () => void;
	private returning: boolean;
	private running: string | null = null;
	private restartSince: Duration | null = null;
	private last: ProjectChoice[] = [];
	private resumed = false;
	private listings = 0;
	private applied = 0;
	private restartAsked = false;
	private disposed = false;
	private active = false;

	private sessionDisposer: Disposer | undefined = undefined;
	private noticeTimeout: Resource | undefined = undefined;
	private restartWaitTimeout: Resource | undefined = undefined;
	private endedTimeout: Resource | undefined = undefined;
	private pollInterval: Resource | undefined = undefined;
	private refusalTimeout: Resource | undefined = undefined;

	constructor(private readonly opts: CheckpointControllerOptions) {
		const returned = sessionStorage.getItem(RESTARTED);
		this.restartDone = returned !== null;
		this.returning = returned !== null;
		this.from = returned || null;
		this.auto = opts.autoRestart.state;
		this.reloadFn = opts.reload;
	}

	/** Keeps the reload callback up to date across renders without recreating the controller. */
	setReload(reload: () => void): void {
		this.reloadFn = reload;
	}

	/** Starts watching `autoRestart`, clears the reload marker, and arms timers until disposed. */
	start(): Resource {
		this.sessionDisposer?.dispose();
		const disposer = new Disposer();
		this.sessionDisposer = disposer;
		this.active = true;
		sessionStorage.removeItem(RESTARTED);
		disposer.use(this.opts.autoRestart.start());
		disposer.defer(
			this.opts.autoRestart.events.on("changed", () => this.onAutoChanged()),
		);
		this.opts.autoRestart.hold(this.open);
		this.syncNoticeTimer();
		this.syncTimers();
		disposer.defer(() => {
			this.active = false;
			this.clearTimers();
		});
		return disposer;
	}

	/** Reads the current project listings, discarding responses overtaken by newer ones. */
	load(): Promise<void> {
		const ask = ++this.listings;
		return listProjects().then(
			(next) => {
				if (this.disposed || ask < this.applied) {
					return;
				}
				this.applied = ask;
				this.listed = next;
				this.unreachable = false;
				this.reconcileListing();
				this.finishTransition();
			},
			(error: unknown) => {
				if (this.disposed || ask < this.applied) {
					return;
				}
				this.applied = ask;
				// The next ask finds it once it is back.
				// A tunnel can answer with an HTTP error while its origin stops.
				if (error instanceof TypeError || this.restarting !== null) {
					this.unreachable = true;
					this.finishTransition();
				} else {
					this.fail("Projects not listed", error);
				}
			},
		);
	}

	/** Opens the Power dialog and pauses any auto-restart countdown. */
	openDialog(): void {
		this.open = true;
		this.finishTransition();
	}

	/** Closes the Power dialog and clears seen completion banners. */
	closeDialog(): void {
		const slide = this.compute().slide;
		this.open = false;
		if (slide === "counting") {
			this.opts.autoRestart.cancel();
		}
		// Seen, so the button is free for the next one.
		if (slide === "ended") {
			this.ended = null;
		}
		this.back = null;
		this.from = null;
		this.finishTransition();
	}

	/** Records whether a shutdown should checkpoint active agents first. */
	setCheckpoint(checkpoint: boolean): void {
		this.checkpoint = checkpoint;
		this.dispatcher.dispatch("changed");
	}

	/** Marks an in-progress restart or shutdown initiated from the Power dialog. */
	beginRestart(shutdown = false): void {
		this.restarting =
			this.listed === null
				? null
				: { run: this.listed.run, resume: false, shutdown };
		this.reconcileListing();
		this.finishTransition();
	}

	/** Triggers an immediate inline restart/update without opening Power. */
	restart(): void {
		if (this.listed === null || this.restarting !== null || this.restartAsked) {
			return;
		}
		const run = this.listed.run;
		this.restartAsked = true;
		this.askingRestart = true;
		this.setRestartDone(false);
		this.open = false;
		this.opts.autoRestart.cancel();
		this.finishTransition();
		const started = () => {
			if (this.disposed) {
				return;
			}
			this.restarting = { run, resume: false, shutdown: false };
			this.reconcileListing();
			this.finishTransition();
		};
		void powerNow(false)
			.then(started, (error: unknown) => {
				if (this.disposed) {
					return;
				}
				// A restart can stop the connection before its response arrives.
				if (error instanceof TypeError) {
					started();
				} else {
					this.fail("Update failed", error);
				}
			})
			.finally(() => {
				if (this.disposed) {
					return;
				}
				this.restartAsked = false;
				this.askingRestart = false;
				this.finishTransition();
			});
	}

	/** Cancels an active auto-restart countdown. */
	cancelAutoRestart(): void {
		this.opts.autoRestart.cancel();
	}

	/** Triggers an immediate restart from the auto-restart countdown slide. */
	restartNow(): void {
		void this.opts.autoRestart.restartNow();
	}

	/** Current derived view state for rendering `CheckpointProvider` and `CheckpointDialog`. */
	snapshot(): CheckpointSnapshot {
		const { shown, all, ending, started, slide } = this.compute();
		const restarted =
			slide === "ended"
				? (ending?.restarted ?? null)
				: slide === "restarted"
					? this.back
					: slide === "resuming"
						? (this.listed?.running ?? null)
						: null;
		const run: Run =
			this.restarting === null
				? null
				: this.restarting.shutdown
					? "shutdown"
					: "restart";
		const updating = this.auto.step !== "watching";
		const title = titleOf(slide, run, restarted !== null, updating);
		// Checkpointed and not yet told to carry on.
		const waiting = all.asked.filter(
			(each) => each.checkpoint === "done",
		).length;
		const badge = badgeOf(slide, run, waiting);
		const restartBusy =
			this.askingRestart ||
			(this.restarting !== null && !this.restarting.shutdown);
		return {
			slide,
			badge: restartBusy && !this.open ? null : badge,
			title,
			refusal: this.refusal,
			restartBusy,
			restartDone: this.restartDone,
			version: this.listed?.running ?? null,
			dialogOpen: (this.open && !started) || slide === "counting",
			checkpoint: this.checkpoint,
			projects:
				slide === "ended"
					? (ending?.projects ?? [])
					: slide === "restarted"
						? []
						: slide === "resuming" && this.last.length > 0
							? this.last
							: shown,
			restarting: this.restarting,
			run,
			restarted,
			from: this.from,
			onto: this.listed === null ? null : ontoOf(this.listed),
			current: this.listed?.projects ?? [],
			restartable: this.listed?.restartable ?? false,
			held: this.listed?.held ?? [],
			updating,
			countdown:
				this.auto.step === "counting"
					? { left: this.auto.left, onto: this.auto.onto }
					: null,
		};
	}

	dispose(): void {
		this.disposed = true;
		this.active = false;
		this.sessionDisposer?.dispose();
		this.sessionDisposer = undefined;
		this.clearTimers();
	}

	private onAutoChanged(): void {
		if (this.disposed) {
			return;
		}
		this.auto = this.opts.autoRestart.state;
		// Gone to restart on its own, the restart is Power's to see through.
		if (this.auto.step === "restarting") {
			this.restarting = {
				run: this.auto.run,
				resume: false,
				shutdown: false,
			};
			this.reconcileListing();
		}
		this.finishTransition();
	}

	private compute() {
		const shown = offered(this.listed?.projects ?? []);
		const all = standing(shown.flatMap((each) => each.conversations));
		const live = slideOf(all);
		// Ended as of this listing, before reconciliation says so, so the
		// dialog goes straight to it rather than through the start.
		const ending =
			this.ended ??
			(this.listed === null || this.restarting !== null
				? null
				: endOf(this.listed, live, this.resumed, this.last));
		// Shut down, then started again: over, so the dialog closes rather than
		// reading as shutting down once more.
		const started =
			this.restarting?.shutdown === true &&
			this.listed !== null &&
			this.listed.run !== this.restarting.run;
		// Gone to restart, its agents have answered, if not as the page last saw.
		const slide: Slide =
			live === "going" && !(this.restarting !== null && this.unreachable)
				? "going"
				: ending !== null
					? "ended"
					: this.restarting?.shutdown
						? this.unreachable || started
							? "shutDown"
							: "shuttingDown"
						: this.restarting !== null
							? "restarting"
							: this.back !== null
								? "restarted"
								: this.listed?.restarted === "resuming"
									? "resuming"
									: live === "pick" && this.auto.step === "counting"
										? "counting"
										: live;
		return { shown, all, live, ending, started, slide };
	}

	private reconcileListing(): void {
		if (this.listed === null) {
			return;
		}
		const shown = offered(this.listed.projects);
		const live = slideOf(standing(shown.flatMap((each) => each.conversations)));
		if (this.restarting === null || this.listed.run === this.restarting.run) {
			this.running = this.listed.running;
		}
		if (this.restarting?.shutdown && this.listed.run !== this.restarting.run) {
			this.restarting = null;
			this.open = false;
			this.from = null;
			this.last = [];
			return;
		}
		if (this.restarting !== null && this.listed.run !== this.restarting.run) {
			const clock = new SystemClock();
			this.restartSince ??= clock.now();
			const left = this.opts.restartShown.subtract(
				clock.now().subtract(this.restartSince),
			);
			if (left.isGreaterThan(Duration.zero())) {
				this.restartWaitTimeout?.dispose();
				this.restartWaitTimeout = new SystemTimer().setTimeout(() => {
					if (this.disposed) {
						return;
					}
					this.restartWaitTimeout = undefined;
					this.reconcileListing();
					this.finishTransition();
				}, left);
				return;
			}
			this.restartWaitTimeout?.dispose();
			this.restartWaitTimeout = undefined;
			this.restartSince = null;
			// Served afresh, so the page runs what the new run built, and
			// confirms there that the restart ended.
			sessionStorage.setItem(RESTARTED, this.running ?? "");
			this.from = this.running;
			this.reloadFn();
			const previous = this.restarting;
			this.restarting = null;
			this.setRestartDone(true);
			// Carried on before the page saw them told to.
			if (previous.resume && this.listed.restarted === null) {
				this.ended = { projects: this.last, restarted: this.listed.running };
				this.last = [];
			} else if (!previous.resume && live === "pick") {
				this.back = this.listed.running;
			} else if (this.listed.restarted === "resuming") {
				this.resumed = true;
				if (this.last.length === 0) {
					this.last = shown;
				}
			} else if (live !== "pick") {
				this.last = shown;
			}
			return;
		}
		if (this.listed.restarting !== null && this.restarting === null) {
			this.restarting = { run: this.listed.run, ...this.listed.restarting };
		}
		if (this.listed.restarted === "resuming") {
			this.resumed = true;
			if (this.last.length === 0) {
				this.last = shown;
			}
			return;
		}
		const end = endOf(this.listed, live, this.resumed, this.last);
		if (end !== null) {
			this.ended = end;
		}
		// Back after the agents carried on, or with none to: restarted, then.
		if (this.returning) {
			this.returning = false;
			if (end === null && live === "pick") {
				this.back = this.listed.running;
			}
		}
		if (this.resumed) {
			this.resumed = false;
			this.last = [];
			return;
		}
		if (live !== "pick") {
			this.last = shown;
			this.ended = null;
			this.back = null;
		} else {
			this.last = [];
		}
	}

	private finishTransition(): void {
		if (this.disposed) {
			return;
		}
		const { slide } = this.compute();
		if (slide === "restarting") {
			this.restartSince ??= new SystemClock().now();
		}
		if (this.active) {
			this.opts.autoRestart.hold(this.open);
			this.syncTimers();
		}
		this.dispatcher.dispatch("changed");
	}

	private setRestartDone(done: boolean): void {
		if (this.restartDone === done) {
			return;
		}
		this.restartDone = done;
		if (this.active) {
			this.syncNoticeTimer();
		}
	}

	private syncNoticeTimer(): void {
		this.noticeTimeout?.dispose();
		this.noticeTimeout = undefined;
		if (!this.restartDone || this.disposed) {
			return;
		}
		this.noticeTimeout = this.opts.noticeTimer.setTimeout(() => {
			if (this.disposed) {
				return;
			}
			this.noticeTimeout = undefined;
			this.restartDone = false;
			this.finishTransition();
		}, UPDATED_SHOWN);
	}

	private syncTimers(): void {
		const { all, slide } = this.compute();
		const shouldClearEnded =
			(this.ended !== null || this.back !== null) && !this.open;
		if (shouldClearEnded) {
			if (this.endedTimeout === undefined) {
				this.endedTimeout = new SystemTimer().setTimeout(() => {
					if (this.disposed) {
						return;
					}
					this.endedTimeout = undefined;
					this.ended = null;
					this.back = null;
					this.finishTransition();
				}, ENDED);
			}
		} else {
			this.endedTimeout?.dispose();
			this.endedTimeout = undefined;
		}

		const shouldPoll = !(
			all.going === 0 &&
			!this.open &&
			this.restarting === null &&
			slide !== "resuming"
		);
		if (shouldPoll) {
			if (this.pollInterval === undefined) {
				this.pollInterval = new SystemTimer().setInterval(
					() => void this.load(),
					this.opts.every,
				);
			}
		} else {
			this.pollInterval?.dispose();
			this.pollInterval = undefined;
		}
	}

	private fail(title: string, error: unknown): void {
		this.refusalTimeout?.dispose();
		this.refusal = refusalOf(title, error);
		this.finishTransition();
		this.refusalTimeout = new SystemTimer().setTimeout(() => {
			if (this.disposed) {
				return;
			}
			this.refusalTimeout = undefined;
			this.refusal = null;
			this.finishTransition();
		}, REFUSAL_SHOWN);
	}

	private clearTimers(): void {
		this.noticeTimeout?.dispose();
		this.noticeTimeout = undefined;
		this.restartWaitTimeout?.dispose();
		this.restartWaitTimeout = undefined;
		this.endedTimeout?.dispose();
		this.endedTimeout = undefined;
		this.pollInterval?.dispose();
		this.pollInterval = undefined;
		this.refusalTimeout?.dispose();
		this.refusalTimeout = undefined;
	}
}

/** A checkpoint whose agents carried on, after `splates server` restarted or not. */
interface Ended {
	projects: ProjectChoice[];
	/** The splates it restarted on; null when it did not restart. */
	restarted: string | null;
}

/** Projection of checkpoint state consumed by `CheckpointProvider` and `CheckpointDialog`. */
export interface CheckpointSnapshot {
	slide: Slide;
	badge: string | null;
	title: string;
	refusal: string | null;
	restartBusy: boolean;
	restartDone: boolean;
	version: string | null;
	dialogOpen: boolean;
	checkpoint: boolean;
	projects: ProjectChoice[];
	restarting: Restarting | null;
	run: Run;
	restarted: string | null;
	from: string | null;
	onto: string | null;
	current: ProjectChoice[];
	restartable: boolean;
	held: Projects["held"];
	updating: boolean;
	countdown: { left: Duration; onto: string } | null;
}

/** How long a checkpoint whose agents carried on still says it is done. */
const ENDED = Duration.mins(1);
const UPDATED_SHOWN = Duration.secs(10);
const REFUSAL_SHOWN = Duration.secs(4);

/**
 * Where a restart's reload leaves word that it restarted, and the splates it
 * left, for the tab alone.
 */
const RESTARTED = "splates.power.restarted";

/** The projects the dialog offers: those with agents running. */
function offered(projects: ProjectChoice[]): ProjectChoice[] {
	return projects.filter((each) => !each.gone && each.conversations.length > 0);
}

/**
 * The checkpoint `listed` ends, if it ends one, given what was seen before:
 * its agents told to carry on after a restart now have, or it is no longer
 * listed.
 */
function endOf(
	listed: Projects,
	live: Slide,
	resumed: boolean,
	last: ProjectChoice[],
): Ended | null {
	return listed.restarted === "resuming"
		? null
		: resumed
			? { projects: last, restarted: listed.running }
			: live === "pick" && last.length > 0
				? { projects: last, restarted: null }
				: null;
}
