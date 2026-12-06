import { Dispatcher, type Eventful } from "core/events";
import { Duration, SystemWallClock, type WallClock } from "core/time";

export type SignInEvents = { changed: undefined };

/** How long passive checks (such as tab focus) wait between probes while signed in. */
const CHECK_THROTTLE = Duration.secs(10);

/** Matches the message HostGate returns when a Cloudflare Access token is missing or invalid. */
const ACCESS_REFUSAL = /cloudflare access token/i;

type ProbeResult = "signed-out" | "signed-in" | "unknown";

export interface SignInOptions {
	clock?: WallClock;
	fetcher?: (input: string, init: RequestInit) => Promise<Response>;
}

/**
 * Tracks whether Cloudflare Access has signed this tab out. When an Access
 * session lapses, Access intercepts requests with a login redirect that `fetch`
 * cannot follow; probing `/` with `redirect: "manual"` separates a lapsed
 * sign-in (`opaqueredirect`) from a down server or lost network so the page can
 * show a `Signed out` indicator instead of reloading automatically.
 */
export class SignIn implements Eventful<SignInEvents> {
	private readonly dispatcher = new Dispatcher<SignInEvents>();
	readonly events = this.dispatcher.events;

	/** True once a probe or Access refusal shows the session has expired. */
	signedOut = false;

	private pending: Promise<boolean> | null = null;
	private checkedAt = Number.NEGATIVE_INFINITY;
	private readonly clock: WallClock;
	private readonly fetcher: (
		input: string,
		init: RequestInit,
	) => Promise<Response>;

	constructor(opts: SignInOptions = {}) {
		this.clock = opts.clock ?? new SystemWallClock();
		this.fetcher = opts.fetcher ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Checks whether Cloudflare Access wants the person to sign in again,
	 * updating `signedOut` when the probe gives a definitive answer. Concurrent
	 * calls share one in-flight probe; passive calls while signed in are
	 * throttled unless `force` is set.
	 */
	check({ force = false }: { force?: boolean } = {}): Promise<boolean> {
		if (globalThis.navigator?.onLine === false) {
			return Promise.resolve(this.signedOut);
		}
		if (this.pending !== null) {
			return this.pending;
		}
		if (
			!force &&
			!this.signedOut &&
			this.clock.now() - this.checkedAt < CHECK_THROTTLE.ms
		) {
			return Promise.resolve(this.signedOut);
		}
		const run = this.probe()
			.then((result) => {
				this.checkedAt = this.clock.now();
				if (result === "signed-out") {
					this.setSignedOut(true);
				} else if (result === "signed-in") {
					this.setSignedOut(false);
				}
				return this.signedOut;
			})
			.finally(() => {
				if (this.pending === run) {
					this.pending = null;
				}
			});
		this.pending = run;
		return run;
	}

	/** Updates `signedOut` from any API response the page receives. */
	observe(response: Response): void {
		if (response.type === "opaqueredirect") {
			this.setSignedOut(true);
			return;
		}
		if (response.ok) {
			this.setSignedOut(false);
			return;
		}
		if (response.status === 403) {
			void isAccessRefusal(response).then((refused) => {
				if (refused) {
					this.setSignedOut(true);
				}
			});
		}
	}

	/** Clears `signedOut` once a server response or open stream proves access is active. */
	markSignedIn(): void {
		this.setSignedOut(false);
	}

	/** Marks `signedOut` directly when an Access redirect or token refusal is observed. */
	markSignedOut(): void {
		this.setSignedOut(true);
	}

	/** Resets state between tests. */
	reset(): void {
		this.pending = null;
		this.checkedAt = Number.NEGATIVE_INFINITY;
		this.setSignedOut(false);
	}

	private setSignedOut(next: boolean): void {
		if (this.signedOut === next) {
			return;
		}
		this.signedOut = next;
		this.dispatcher.dispatch("changed");
	}

	private async probe(): Promise<ProbeResult> {
		try {
			// The shell: the service worker serves it from cache only to navigations.
			const response = await this.fetcher("/", {
				redirect: "manual",
				cache: "no-store",
				credentials: "include",
			});
			if (response.type === "opaqueredirect") {
				return "signed-out";
			}
			if (response.ok) {
				return "signed-in";
			}
			if (response.status === 403 && (await isAccessRefusal(response))) {
				return "signed-out";
			}
			return "unknown";
		} catch {
			return "unknown";
		}
	}
}

async function isAccessRefusal(response: Response): Promise<boolean> {
	try {
		const text = await response.clone().text();
		return ACCESS_REFUSAL.test(text);
	} catch {
		return false;
	}
}

/** The page's shared sign-in tracker. */
export const SIGN_IN = new SignIn();
