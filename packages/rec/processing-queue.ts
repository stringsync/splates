import { messageOf } from "core/error";
import { Dispatcher, type Eventful, type Events } from "core/events";
import type { Logger } from "core/log";

export interface ProcessingEvents extends Record<string, unknown> {
	processed: { name: string; dir: string };
	failed: { name: string; dir: string; reason: string };
}

/**
 * Runs post-recording processing one clip at a time, tracks which clips are
 * still processing, emits live completion/failure events, and invokes an
 * optional notifier only after a clip finishes successfully.
 */
export class ProcessingQueue implements Eventful<ProcessingEvents> {
	private readonly dispatcher = new Dispatcher<ProcessingEvents>();
	/** Raised as each queued clip finishes processing or fails. */
	readonly events: Events<ProcessingEvents> = this.dispatcher.events;
	private readonly jobs = new Set<Promise<void>>();
	private readonly pending = new Map<string, string>();
	private readonly notifier: ProcessedNotifier | undefined;
	private chain = Promise.resolve();

	constructor(
		private readonly processor: ClipProcessor,
		private readonly log: Logger,
		opts: ProcessingQueueOptions = {},
	) {
		this.notifier = opts.notifier;
	}

	/** Queues a saved clip folder to process, optionally notifying the callback on success. */
	enqueue(dir: string, name: string, opts: EnqueueOptions = {}): void {
		const notify = opts.notify ?? true;
		this.pending.set(dir, name);
		const job = this.chain
			.then(async () => {
				const outcome = await this.processor.process(
					dir,
					new Set(this.pending.keys()),
				);
				const ok = typeof outcome === "boolean" ? outcome : outcome.ok;
				if (ok) {
					this.dispatcher.dispatch("processed", { name, dir });
					if (notify) {
						await this.notifier?.notify(name, dir);
					}
				} else {
					const reason =
						typeof outcome === "boolean" || outcome.ok
							? "Processing failed"
							: outcome.reason;
					this.dispatcher.dispatch("failed", { name, dir, reason });
				}
			})
			.catch((error: unknown) => {
				this.log.error(`could not finish session ${dir}: ${error}`);
				this.dispatcher.dispatch("failed", {
					name,
					dir,
					reason: messageOf(error),
				});
			})
			.finally(() => {
				this.jobs.delete(job);
				this.pending.delete(dir);
			});
		this.chain = job;
		this.jobs.add(job);
	}

	/** The session names currently waiting or running in the queue. */
	names(): string[] {
		return [...this.pending.values()];
	}

	/** How many sessions are still queued or processing. */
	get size(): number {
		return this.pending.size;
	}

	/** Resolves once every queued clip has finished processing and notifying. */
	async drain(): Promise<void> {
		await Promise.all(this.jobs);
	}
}

export type ClipProcessResult =
	| boolean
	| { ok: true }
	| { ok: false; reason: string };

export interface ClipProcessor {
	/** Processes a saved clip folder; resolves true/{ ok: true } on success and false/{ ok: false, reason } on failure. */
	process(
		dir: string,
		activeDirs: ReadonlySet<string>,
	): Promise<ClipProcessResult>;
}

export interface ProcessedNotifier {
	/** Notifies an external listener that `name` at `dir` finished processing. */
	notify(name: string, dir: string): Promise<void>;
}

export interface ProcessingQueueOptions {
	/** Optional listener notified after clips recorded in this launch finish successfully. */
	notifier?: ProcessedNotifier;
}

export interface EnqueueOptions {
	/** Whether to notify the callback once processing succeeds; defaults to true. */
	notify?: boolean;
}
