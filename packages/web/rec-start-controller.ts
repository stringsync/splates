import type { AgentPick } from "@splates/server/models";
import type {
	RecAutoSend,
	RecSessions,
	RecState,
} from "@splates/server/rec/browser";
import { Disposer, type Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { Duration, SystemTimer, type Timer } from "core/time";
import {
	cancelRecAutoSend,
	closeRec,
	openRec,
	recName,
	recSessions,
	recState,
	updateRecAutoSend,
} from "./api";
import { bytesText } from "./rec-format";
import type { LastOutcome } from "./rec-saved-row";

export type RecStartEvents = { changed: undefined };

/** How often the page asks rec whether it runs. */
const POLL_INTERVAL = Duration.ms(2000);
const DEFAULT_TIMER = new SystemTimer();

export interface Followed {
	kind: "docker" | "file";
	name: string;
	on: boolean;
}

/**
 * Coordinates the Rec start form: polls `rec` status, tracks saved outcomes and
 * session history summary, auto-suggests session names, and opens or resets
 * recording sessions.
 */
export class RecStartController implements Eventful<RecStartEvents>, Resource {
	private readonly dispatcher = new Dispatcher<RecStartEvents>();
	readonly events = this.dispatcher.events;

	#state: RecState | undefined;
	name = "";
	nameCustomized = false;
	chosen: Record<string, boolean> = {};
	files: string[] = [];
	adding: string | undefined = undefined;
	opening = false;
	problem: string | undefined = undefined;
	outcome: LastOutcome | undefined = undefined;
	summary: string | undefined = undefined;
	policy: string | undefined = undefined;
	autoSendEnabled = false;
	autoSendAgent: AgentPick | null = null;
	autoSendCancelled: string[] = [];
	autoSendDispatched: string[] = [];

	private disposed = false;
	private wasRunning: string | undefined = undefined;
	private lastSavedName: string | undefined = undefined;
	private pollDisposer: Disposer | undefined = undefined;
	private autoSendPending = 0;
	private suggestSeq = 0;

	// A state carried from a past visit shows at once but never counts as seen
	// here, so the first poll still suggests a name once rec is available.
	private polled = false;

	constructor(
		private readonly timer: Timer = DEFAULT_TIMER,
		private readonly last: { state: RecState | undefined } = {
			state: undefined,
		},
	) {
		this.#state = last.state;
	}

	/** What rec said last, carried over from the page's last visit until it says again. */
	get state(): RecState | undefined {
		return this.#state;
	}

	set state(next: RecState | undefined) {
		this.#state = next;
		if (next !== undefined) {
			this.last.state = next;
		}
	}

	/** Starts reading history summary and polling Rec status until disposed. */
	start(): Resource {
		this.pollDisposer?.dispose();
		const disposer = new Disposer();
		this.pollDisposer = disposer;
		let live = true;
		disposer.defer(() => {
			live = false;
		});

		void recSessions().then(
			(store) => {
				if (!live || this.disposed) {
					return;
				}
				this.summary = sessionsSummary(store);
				this.policy = store.policy || undefined;
				this.dispatcher.dispatch("changed");
			},
			() => {},
		);

		const poll = () => {
			void recState().then(
				(next) => {
					if (!live || this.disposed) {
						return;
					}
					this.applyState(next, () => live && !this.disposed);
				},
				() => {},
			);
		};
		poll();
		disposer.use(this.timer.setInterval(poll, POLL_INTERVAL));
		return disposer;
	}

	/** Requests a fresh random session name from the server. */
	suggest(): void {
		const request = ++this.suggestSeq;
		void recName().then(
			(next) => {
				if (this.disposed || request !== this.suggestSeq) {
					return;
				}
				this.name = next;
				this.nameCustomized = false;
				this.dispatcher.dispatch("changed");
			},
			() => {},
		);
	}

	/** Sets the session name input, requesting a new suggestion if cleared while available. */
	setName(name: string): void {
		this.suggestSeq++;
		this.name = name;
		this.nameCustomized = name !== "";
		this.dispatcher.dispatch("changed");
		if (this.state?.available === true && name === "") {
			this.suggest();
		}
	}

	/** Toggles a single followable source key (`docker:...`, `file:...`, or `logs:...`). */
	setSource(key: string, on: boolean): void {
		this.chosen = { ...this.chosen, [key]: on };
		this.dispatcher.dispatch("changed");
	}

	/** Toggles every container in a Docker/Compose group together. */
	toggleGroup(names: readonly string[], on: boolean): void {
		this.chosen = {
			...this.chosen,
			...Object.fromEntries(names.map((each) => [`docker:${each}`, on])),
		};
		this.dispatcher.dispatch("changed");
	}

	/** Begins typing a log file path to follow. */
	startAddingFile(): void {
		this.adding = "";
		this.dispatcher.dispatch("changed");
	}

	/** Updates the pending log file path input. */
	setAddingFile(path: string): void {
		this.adding = path;
		this.dispatcher.dispatch("changed");
	}

	/** Commits the pending log file path to the followed list and closes the input. */
	commitFile(): void {
		const path = (this.adding ?? "").trim();
		if (path !== "" && !this.files.includes(path)) {
			this.files = [...this.files, path];
		}
		this.adding = undefined;
		this.dispatcher.dispatch("changed");
	}

	/** Refreshes `rec` state once, such as after a live session closes. */
	refreshState(): void {
		void recState().then(
			(next) => {
				if (this.disposed) {
					return;
				}
				this.state = next;
				if (next.autoSend !== undefined && this.autoSendPending === 0) {
					this.applyAutoSend(next.autoSend);
				}
				this.dispatcher.dispatch("changed");
			},
			() => {},
		);
	}

	/** Toggles auto-send on or off and syncs the choice to the server. */
	setAutoSendEnabled(enabled: boolean): void {
		this.autoSendEnabled = enabled;
		this.dispatcher.dispatch("changed");
		this.syncAutoSend(() =>
			updateRecAutoSend({ enabled, agent: this.autoSendAgent }),
		);
	}

	/** Picks which agent (or null for Autopick) receives auto-sent clips. */
	setAutoSendAgent(agent: AgentPick | null): void {
		this.autoSendAgent = agent;
		this.dispatcher.dispatch("changed");
		this.syncAutoSend(() =>
			updateRecAutoSend({ enabled: this.autoSendEnabled, agent }),
		);
	}

	/** Cancels auto-send for a clip currently processing while still saving it to History. */
	cancelAutoSend(name: string): void {
		if (!this.autoSendCancelled.includes(name)) {
			this.autoSendCancelled = [...this.autoSendCancelled, name];
			this.dispatcher.dispatch("changed");
		}
		this.syncAutoSend(() => cancelRecAutoSend(name));
	}

	/** Closes any stuck Rec session and reloads state. */
	async reset(): Promise<void> {
		this.opening = false;
		this.problem = undefined;
		this.dispatcher.dispatch("changed");
		try {
			await closeRec();
		} catch (error) {
			if (this.disposed) {
				return;
			}
			this.problem = (error as Error).message;
		}
		const next = await recState().catch(() => undefined);
		if (this.disposed) {
			return;
		}
		this.state = next;
		this.dispatcher.dispatch("changed");
	}

	/** Opens a new Rec session with the current name and selected sources. */
	async open(): Promise<void> {
		this.opening = true;
		this.problem = undefined;
		this.dispatcher.dispatch("changed");
		try {
			const followed = this.followedSources();
			const on = (kind: Followed["kind"]) =>
				followed
					.filter((each) => each.kind === kind && each.on)
					.map((each) => each.name);
			await openRec({
				name: this.name,
				randomNames: !this.nameCustomized,
				url: "about:blank",
				docker: on("docker"),
				tails: on("file"),
				logs: (this.state?.logs ?? [])
					.filter((each) => this.chosen[`logs:${each.name}`] ?? false)
					.map((each) => each.name),
				autoSend: {
					enabled: this.autoSendEnabled,
					agent: this.autoSendAgent,
				},
			});
			const next = await recState();
			if (this.disposed) {
				return;
			}
			this.state = next;
			if (next.autoSend !== undefined && this.autoSendPending === 0) {
				this.applyAutoSend(next.autoSend);
			}
		} catch (error) {
			if (this.disposed) {
				return;
			}
			this.problem = (error as Error).message;
		} finally {
			if (!this.disposed) {
				this.opening = false;
				this.dispatcher.dispatch("changed");
			}
		}
	}

	/** All docker and file sources with their current follow toggle state. */
	followedSources(): Followed[] {
		return [
			...(this.state?.sources ?? []).map((each) => ({
				...each,
				on: this.chosen[`docker:${each.name}`] ?? false,
			})),
			...this.files.map((path) => ({
				kind: "file" as const,
				name: path,
				on: this.chosen[`file:${path}`] ?? true,
			})),
		];
	}

	dispose(): void {
		this.disposed = true;
		this.pollDisposer?.dispose();
		this.pollDisposer = undefined;
	}

	private applyState(next: RecState, isLive: () => boolean): void {
		const wasAvailable = this.polled && this.state?.available === true;
		this.polled = true;
		this.state = next;
		if (next.autoSend !== undefined && this.autoSendPending === 0) {
			this.applyAutoSend(next.autoSend);
		}
		// Rec forgets its outcome when it exits, so keep the last one seen.
		if (next.status.lastOutcome !== undefined) {
			this.recordOutcome(next.status.lastOutcome);
		}
		const ranAs = this.wasRunning;
		this.wasRunning = next.status.running ? next.status.name : undefined;
		// Rec can exit between two polls, taking its outcome with it: when a run
		// vanished unreported, its saved session in History tells how it ended.
		if (ranAs !== undefined && this.wasRunning === undefined) {
			void recSessions().then(
				(store) => {
					if (!isLive()) {
						return;
					}
					if (store.sessions.some((each) => each.name === ranAs)) {
						if (
							!(this.outcome?.status === "saved" && this.outcome.name === ranAs)
						) {
							this.recordOutcome({ status: "saved", name: ranAs });
						}
						this.summary = sessionsSummary(store);
						this.policy = store.policy || undefined;
						this.dispatcher.dispatch("changed");
					}
				},
				() => {},
			);
		}
		if (!wasAvailable && next.available && this.name === "") {
			this.suggest();
		}
		this.dispatcher.dispatch("changed");
	}

	private recordOutcome(next: LastOutcome): void {
		this.outcome = next;
		// A finished recording used its name, so the next one starts on a fresh suggestion.
		if (next.status === "saved" && next.name !== this.lastSavedName) {
			this.lastSavedName = next.name;
			this.suggest();
		}
	}

	private applyAutoSend(next: RecAutoSend): void {
		this.autoSendEnabled = next.enabled;
		this.autoSendAgent = next.agent;
		this.autoSendCancelled = next.cancelled;
		this.autoSendDispatched = next.dispatched;
	}

	private syncAutoSend(request: () => Promise<RecAutoSend>): void {
		this.autoSendPending++;
		void request().then(
			(synced) => {
				this.autoSendPending = Math.max(0, this.autoSendPending - 1);
				if (this.disposed) {
					return;
				}
				if (this.autoSendPending === 0) {
					this.applyAutoSend(synced);
					this.dispatcher.dispatch("changed");
				}
			},
			() => {
				this.autoSendPending = Math.max(0, this.autoSendPending - 1);
			},
		);
	}
}

/** What the History row says of the saved sessions, such as "12 sessions · 1.2 GB". */
function sessionsSummary(store: RecSessions): string | undefined {
	const count = store.sessions.length;
	return count === 0
		? undefined
		: `${count} ${count === 1 ? "session" : "sessions"} · ${bytesText(store.totalSize)}`;
}
