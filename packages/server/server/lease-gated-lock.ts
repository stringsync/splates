import type { Resource } from "core/disposable";
import type { Logger } from "core/log";
import type { Fs } from "core/system";
import { announcedLease } from "../governor";
import type { PlacedAcquireOptions, PlacedLock } from "./ticketed-lock";

/** How often a gate waiting for a benchmark looks again. */
export const LEASE_POLL_MS = 1000;

/**
 * `inner`, asked for only once no exclusive benchmark lease is announced at
 * `path`: a lease drains the machine by holding new grants, while a gate
 * that already holds the lock finishes. A gate that waits says why once.
 */
export class LeaseGatedLock implements PlacedLock, Resource {
	constructor(
		private readonly inner: PlacedLock & Partial<Resource>,
		private readonly deps: {
			fs: Pick<Fs, "exists" | "read">;
			path: string;
			log: Logger;
			now?: () => number;
			pollMs?: number;
		},
	) {}

	async acquire(
		onPlace?: (place: number) => void | Promise<void>,
		signal?: AbortSignal,
		opts?: PlacedAcquireOptions,
	): Promise<void> {
		const now = this.deps.now ?? Date.now;
		let told: string | null = null;
		for (;;) {
			signal?.throwIfAborted();
			const lease = await announcedLease(this.deps.fs, this.deps.path, now());
			if (lease === null) {
				break;
			}
			if (told !== lease.id) {
				told = lease.id;
				this.deps.log.info(
					`waiting for benchmark: ${lease.label} holds the machine for an exclusive run; the merge goes on once it ends`,
				);
			}
			await new Promise((resolve) =>
				setTimeout(resolve, this.deps.pollMs ?? LEASE_POLL_MS),
			);
		}
		await this.inner.acquire(onPlace, signal, opts);
	}

	bump(task: string): Promise<void> {
		return this.inner.bump?.(task) ?? Promise.resolve();
	}

	renew(holdMs?: number): void {
		this.inner.renew?.(holdMs);
	}

	release(): Promise<void> {
		return this.inner.release();
	}

	releaseIfOurs(): Promise<void> {
		return this.inner.releaseIfOurs();
	}

	dispose(): void {
		this.inner.dispose?.();
	}
}
