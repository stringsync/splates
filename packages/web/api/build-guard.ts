import { BUILD_HEADER, BUILD_META } from "@splates/server/server/browser";
import { Duration, SystemWallClock, type WallClock } from "core/time";

/** Minimum time between automatic reloads in one tab, to prevent reload loops. */
export const RELOAD_COOLDOWN = Duration.mins(1);

const STORAGE_KEY = "splates.build-reload-at";

/** Minimal storage surface `BuildGuard` uses for the per-tab cooldown. */
export type BuildStorage = Pick<Storage, "getItem" | "setItem">;

/** Target `BuildGuard` reloads when the server moves to a newer page build. */
export interface ReloadTarget {
	reload(): void;
}

export interface BuildGuardOptions {
	/**
	 * The build id this page was served with. Defaults to reading the
	 * `<meta name="splates-build">` tag stamped by the server.
	 */
	build?: string | null;
	/** Wall clock for the per-tab reload cooldown. */
	clock?: WallClock;
	/** Per-tab storage for the last reload timestamp; defaults to `sessionStorage`. */
	storage?: BuildStorage | null;
	/** Target to reload on mismatch; defaults to `location`. */
	target?: ReloadTarget | null;
	/** Minimum time between automatic reloads in one tab. */
	cooldown?: Duration;
}

/**
 * Watches API responses for a server build id that differs from the page's own.
 * On mismatch, reloads the tab (at most once per `cooldown`, tracked per tab in
 * `sessionStorage`) and holds responses unsettled so old code never draws new
 * data shapes while the reload is underway.
 */
export class BuildGuard {
	private reloading = false;
	private readonly explicitBuild: string | null | undefined;
	private readonly clock: WallClock;
	private readonly storage: BuildStorage | null | undefined;
	private readonly target: ReloadTarget | null | undefined;
	private readonly cooldown: Duration;

	constructor(opts: BuildGuardOptions = {}) {
		this.explicitBuild = opts.build;
		this.clock = opts.clock ?? new SystemWallClock();
		this.storage = opts.storage;
		this.target = opts.target;
		this.cooldown = opts.cooldown ?? RELOAD_COOLDOWN;
	}

	/**
	 * Returns `response` when the server build matches (or cannot be compared,
	 * or a reload was already attempted within `cooldown`). Otherwise triggers a
	 * reload and returns a promise that stays pending until the page unloads.
	 */
	check(response: Response): Promise<Response> {
		if (this.reloading) {
			return new Promise<Response>(() => {});
		}
		const mine = this.pageBuild();
		if (mine === null || mine === "") {
			return Promise.resolve(response);
		}
		const theirs = response.headers.get(BUILD_HEADER);
		if (theirs === null || theirs === "" || theirs === mine) {
			return Promise.resolve(response);
		}
		const now = this.clock.now();
		const last = this.readLast();
		if (last !== null && now >= last && now - last < this.cooldown.ms) {
			return Promise.resolve(response);
		}
		this.writeLast(now);
		this.reloading = true;
		this.reloadTarget()?.reload();
		return new Promise<Response>(() => {});
	}

	private pageBuild(): string | null {
		if (this.explicitBuild !== undefined) {
			return this.explicitBuild;
		}
		return (
			globalThis.document
				?.querySelector(`meta[name="${BUILD_META}"]`)
				?.getAttribute("content") ?? null
		);
	}

	private reloadTarget(): ReloadTarget | null {
		if (this.target !== undefined) {
			return this.target;
		}
		return typeof globalThis.location?.reload === "function"
			? globalThis.location
			: null;
	}

	private readLast(): number | null {
		try {
			const storage =
				this.storage !== undefined
					? this.storage
					: (globalThis.sessionStorage ?? null);
			const raw = storage?.getItem(STORAGE_KEY);
			if (raw === null || raw === undefined || raw === "") {
				return null;
			}
			const parsed = Number(raw);
			return Number.isFinite(parsed) ? parsed : null;
		} catch {
			return null;
		}
	}

	private writeLast(now: number): void {
		try {
			const storage =
				this.storage !== undefined
					? this.storage
					: (globalThis.sessionStorage ?? null);
			storage?.setItem(STORAGE_KEY, String(now));
		} catch {
			// Restricted storage must not block a needed reload.
		}
	}
}

/** Shared guard used by every API response on the page. */
export const BUILD_GUARD = new BuildGuard();
