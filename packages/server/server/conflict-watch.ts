import { type AsyncResource, Disposer } from "core/disposable";
import { Debouncer, Duration, SystemTimer } from "core/time";
import { ConflictChecks } from "../tasks";
import type { Project } from "./project";

/**
 * Checks active tasks after ref moves and records conflict predictions quietly
 * for the Tasks page and CLI status views, without interrupting agents.
 */
export class ConflictWatch implements AsyncResource {
	private readonly timer = new SystemTimer();
	private readonly settled = new Debouncer(this.timer, Duration.ms(500));
	private readonly checks: ConflictChecks;
	private readonly disposer = new Disposer();
	private running = Promise.resolve();
	private disposed = false;

	constructor(private readonly project: Project) {
		this.checks = new ConflictChecks(project.storage);
	}

	async start(): Promise<void> {
		const { fs, git, storage, log } = this.project;
		const changed = () => this.settled.call(() => void this.sweep());
		try {
			const common = await git.commonDir();
			this.disposer.use(
				fs.watch(`${common}/refs`, changed, { recursive: true }),
			);
			this.disposer.use(
				fs.watch(common, (path) => {
					if (path.endsWith("/packed-refs")) {
						changed();
					}
				}),
			);
			const tasks = storage.watch("tasks", { recursive: true });
			tasks.events.on("changed", changed);
			this.disposer.use(tasks);
		} catch (error) {
			log.error(`Conflict checks will poll: ${String(error)}`);
		}
		// Also catches worker branch moves that do not touch local refs.
		this.disposer.use(
			this.timer.setInterval(() => void this.sweep(), Duration.secs(15)),
		);
		await this.sweep();
	}

	/** Refreshes conflict predictions for active tasks without prompting agents. */
	sweep(): Promise<void> {
		this.running = this.running
			.then(async () => {
				if (this.disposed) {
					return;
				}
				const tasks = await this.project.service.list();
				for (const worktree of tasks) {
					if (worktree.status !== "working") {
						continue;
					}
					await this.checks.check(worktree);
				}
			})
			.catch((error: unknown) => this.project.log.error(String(error)));
		return this.running;
	}

	async disposeAsync(): Promise<void> {
		this.disposed = true;
		this.settled.cancel();
		this.disposer.dispose();
		await this.running;
	}
}
