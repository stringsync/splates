import { Duration } from "core/time";
import manifest from "../package.json" with { type: "json" };

/** The version of splates running now, as `ship` stamped it. */
export const RUNNING: string = manifest.version;

/** Where npm says which version of splates is the latest. */
const REGISTRY = "https://registry.npmjs.org/@stringsync%2fsplates/latest";

/** How long a check waits on the registry before giving up for this round. */
const PATIENCE = Duration.secs(10);

/** A newer splates than the one serving, published since it started. */
export interface Release {
	running: string;
	newest: string;
}

/**
 * Commits to splates's own source since `splates server` started from a checkout of
 * it, which a restart picks up.
 */
export interface Behind {
	/** The last commit to the source as the server started. */
	running: string;
	/** The last commit to it now. */
	newest: string;
}

/**
 * Commits to splates's own source on the checkout's upstream branch that the
 * local checkout has not fast-forwarded onto yet, so a restart alone would
 * still run the older local commit.
 */
export interface Stuck {
	/** The upstream branch ahead of local HEAD, e.g. `origin/main`. */
	upstream: string;
	/** The last commit to splates's source on local HEAD. */
	local: string;
	/** The newest commit to splates's source on `upstream`. */
	newest: string;
	/** How many server source commits `upstream` has past local HEAD. */
	commits: number;
	/** The source checkout's repository root, absolute. */
	root: string;
	/** Tracked uncommitted changes in `root` that may block fast-forwarding. */
	dirty: number;
}

/**
 * The latest version of splates on npm, or null when the registry cannot say:
 * offline, slow, or answering with something else. A check that fails has
 * nothing to tell the person at the page, so it never throws.
 */
export async function newest(registry = REGISTRY): Promise<string | null> {
	try {
		const response = await fetch(registry, {
			signal: AbortSignal.timeout(PATIENCE.ms),
		});
		if (!response.ok) {
			return null;
		}
		const { version } = (await response.json()) as { version?: unknown };
		return typeof version === "string" && parse(version) !== null
			? version
			: null;
	} catch {
		return null;
	}
}

/**
 * Whether `version` is past `than`, by major, minor and patch. A prerelease is
 * never newer: only what `@latest` installs is worth a restart.
 */
export function isNewer(version: string, than: string): boolean {
	const [mine, theirs] = [parse(version), parse(than)];
	if (mine === null || theirs === null) {
		return false;
	}
	for (let i = 0; i < 3; i += 1) {
		if (mine[i] !== theirs[i]) {
			return (mine[i] as number) > (theirs[i] as number);
		}
	}
	return false;
}

function parse(version: string): number[] | null {
	const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
	return match === null ? null : match.slice(1).map(Number);
}
