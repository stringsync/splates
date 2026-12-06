import type { RecState } from "@splates/server/rec/browser";
import type { Resource } from "core/disposable";
import { Duration, SystemTimer, type Timer } from "core/time";
import { recState } from "./api";

/** How often the nav asks whether rec has a session open. */
const EVERY = Duration.secs(5);

/**
 * Whether rec has a session open, asked every few seconds while anything
 * listens, so a nav can mark Rec from any page.
 */
export class RecRunning {
	private running = false;
	private readonly listeners = new Set<() => void>();
	private tick: Resource | null = null;

	constructor(
		private readonly read: () => Promise<RecState> = recState,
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
			next = (await this.read()).status.running;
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
