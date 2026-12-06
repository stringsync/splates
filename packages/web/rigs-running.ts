import type { RigsPage } from "@splates/server/rigs/browser";
import type { Resource } from "core/disposable";
import { Duration, SystemTimer, type Timer } from "core/time";
import { rigsPage } from "./api/rigs";

/** How often the nav asks whether a rig runs. */
const EVERY = Duration.secs(5);

/**
 * Whether any rig run has not exited, asked every few seconds while anything
 * listens, so a nav can mark Rigs from any page.
 */
export class RigsRunning {
	private running = false;
	private readonly listeners = new Set<() => void>();
	private tick: Resource | null = null;

	constructor(
		private readonly read: () => Promise<RigsPage> = () => rigsPage(),
		private readonly timer: Timer = new SystemTimer(),
	) {}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		if (this.tick === null) {
			void this.poll();
			this.tick = this.timer.setInterval(() => void this.poll(), EVERY);
		}
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size === 0) {
				this.tick?.dispose();
				this.tick = null;
			}
		};
	};

	readonly isRunning = (): boolean => this.running;

	private async poll(): Promise<void> {
		let next: boolean;
		try {
			next = (await this.read()).runs.some((run) => run.state !== "exited");
		} catch {
			return;
		}
		if (this.tick === null || next === this.running) {
			return;
		}
		this.running = next;
		for (const listener of this.listeners) {
			listener();
		}
	}
}
