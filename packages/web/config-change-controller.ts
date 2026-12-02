import type { FieldProgress } from "@splates/server/setup";
import type { FileDiff } from "@splates/server/tasks";
import { Disposer, type Resource } from "core/disposable";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { Duration, SystemTimer, type Timer } from "core/time";
import { taskDiff } from "./api";
import { restartIdle } from "./project-api";

export type ConfigField = Extract<FieldProgress, { kind: "config" }>;

/** How the page has an agent change the config, and approve what it made. */
export interface ConfigChanges {
	/** Starts a conversation that makes `field`'s change, answering its id. */
	start(field: ConfigField): Promise<string>;
	/** Tells that conversation the person approved the diff, so it merges. */
	merge(conversation: string): Promise<void>;
	/** Opens that conversation. */
	open(conversation: string): void;
}

export type ConfigChangeEvents = { changed: undefined };

/** The conversation making each task's change, which outlives the field. */
const MAKING = new Map<string, string>();
const DEFAULT_TIMER = new SystemTimer();

/**
 * Coordinates a setup step's change to `splates.config.ts`: starts an agent
 * task, polls its diff until it lands, approves and merges it, and restarts
 * the server once landed.
 */
export class ConfigChangeController
	implements Eventful<ConfigChangeEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<ConfigChangeEvents>();
	readonly events = this.dispatcher.events;

	conversation: string | undefined;
	files: FileDiff[] = [];
	landed = false;
	error: string | undefined = undefined;
	restarted = false;
	approved = false;

	private disposed = false;
	private pollDisposer: Disposer | undefined = undefined;

	constructor(
		private readonly field: ConfigField,
		private readonly pollMs: number,
		private readonly timer: Timer = DEFAULT_TIMER,
	) {
		this.conversation = MAKING.get(field.task);
	}

	/** Polls the task's diff until disposed, marking it landed once a seen diff disappears. */
	start(): Resource {
		this.pollDisposer?.dispose();
		const disposer = new Disposer();
		this.pollDisposer = disposer;
		let stopped = false;
		let seen = false;
		disposer.defer(() => {
			stopped = true;
		});
		const read = async () => {
			const now = await taskDiff(this.field.task).catch(() => undefined);
			if (stopped || this.disposed) {
				return;
			}
			if (now !== undefined && now.length > 0) {
				seen = true;
				this.files = now;
				this.dispatcher.dispatch("changed");
			} else if (seen) {
				// The task's tree went with its merge.
				this.files = [];
				this.landed = true;
				this.dispatcher.dispatch("changed");
			}
		};
		void read();
		disposer.use(
			this.timer.setInterval(() => void read(), Duration.ms(this.pollMs)),
		);
		return disposer;
	}

	/** Asks an agent to make the config change and records its conversation id. */
	startAgent(changes: ConfigChanges | null): void {
		this.error = undefined;
		this.dispatcher.dispatch("changed");
		void changes?.start(this.field).then(
			(id) => {
				if (this.disposed) {
					return;
				}
				MAKING.set(this.field.task, id);
				this.conversation = id;
				this.dispatcher.dispatch("changed");
			},
			(failed: unknown) => this.fail(failed),
		);
	}

	/** Approves the diff and tells the conversation to merge it. */
	approve(changes: ConfigChanges | null): void {
		const id = this.conversation;
		if (id === undefined) {
			return;
		}
		this.error = undefined;
		this.approved = true;
		this.dispatcher.dispatch("changed");
		void changes?.merge(id).catch((failed: unknown) => {
			if (this.disposed) {
				return;
			}
			this.approved = false;
			this.fail(failed);
		});
	}

	/** Restarts `splates server` once the config change has landed. */
	restart(): void {
		this.error = undefined;
		this.dispatcher.dispatch("changed");
		void restartIdle().then(
			() => {
				if (this.disposed) {
					return;
				}
				this.restarted = true;
				this.dispatcher.dispatch("changed");
			},
			(failed: unknown) => this.fail(failed),
		);
	}

	dispose(): void {
		this.disposed = true;
		this.pollDisposer?.dispose();
		this.pollDisposer = undefined;
	}

	private fail(failed: unknown): void {
		if (this.disposed) {
			return;
		}
		this.error = messageOf(failed);
		this.dispatcher.dispatch("changed");
	}
}
