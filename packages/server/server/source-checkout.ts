import { dirname } from "node:path";
import type { Ps } from "core/system";
import { isNewer, type Stuck } from "./release";

/**
 * The directories splates runs from in a checkout: its own, and the wren
 * library it imports, whose commits change what the server runs just as much.
 */
const SOURCE = [
	dirname(import.meta.dirname),
	`${dirname(dirname(import.meta.dirname))}/splates`,
	`${dirname(dirname(import.meta.dirname))}/web`,
	...coreSource(),
];

/** The checkout `source` names, asked through `ps`. */
export class SourceCheckout {
	constructor(
		private readonly ps: Ps,
		private readonly source: string[] = SOURCE,
	) {}

	/**
	 * The last commit to `source`, or null when splates does not run from a
	 * checkout, as from npm, or git cannot say. Never throws, like `newest`.
	 */
	async commit(): Promise<string | null> {
		const [here = "", ...rest] = this.source;
		try {
			const { exitCode, stdout } = await this.ps.spawnCapture([
				"git",
				"-C",
				here,
				"log",
				"-1",
				"--format=%H",
				"--",
				here,
				...rest,
			]);
			const commit = stdout.trim();
			return exitCode === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null;
		} catch {
			return null;
		}
	}

	/**
	 * The highest semver release tag reachable from `HEAD` in this checkout, or
	 * null outside a tracked checkout or when no release tag exists. Prefers
	 * mono's `@stringsync/splates@*` tags over mirror `v*` tags so unrelated
	 * monorepo tags never shadow splates releases. Never throws.
	 */
	async version(): Promise<string | null> {
		if ((await this.commit()) === null) {
			return null;
		}
		const [here = ""] = this.source;
		const mono = await this.latestTag(here, "@stringsync/splates@");
		if (mono !== null) {
			return mono;
		}
		return this.latestTag(here, "v");
	}

	private async latestTag(dir: string, prefix: string): Promise<string | null> {
		try {
			const { exitCode, stdout } = await this.ps.spawnCapture([
				"git",
				"-C",
				dir,
				"tag",
				"--merged",
				"HEAD",
				"--list",
				`${prefix}*`,
			]);
			if (exitCode !== 0) {
				return null;
			}
			let best: string | null = null;
			for (const raw of stdout.split("\n")) {
				const tag = raw.trim();
				if (!tag.startsWith(prefix)) {
					continue;
				}
				const candidate = tag.slice(prefix.length);
				if (!/^\d+\.\d+\.\d+$/.test(candidate)) {
					continue;
				}
				if (best === null || isNewer(candidate, best)) {
					best = candidate;
				}
			}
			return best;
		} catch {
			return null;
		}
	}

	/**
	 * Whether `source`'s local checkout is behind its local remote-tracking
	 * upstream branch on commits touching `source`, without hitting the network.
	 * Returns null when up to date, outside a checkout, detached, or with no
	 * upstream configured. Never throws.
	 */
	async stuck(): Promise<Stuck | null> {
		const [here = "", ...rest] = this.source;
		try {
			const ahead = await this.ps.spawnCapture([
				"git",
				"-C",
				here,
				"log",
				"--format=%H",
				"HEAD..@{upstream}",
				"--",
				here,
				...rest,
			]);
			if (ahead.exitCode !== 0) {
				return null;
			}
			const commits = ahead.stdout
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => /^[0-9a-f]{40,64}$/.test(line));
			const newest = commits[0];
			if (newest === undefined) {
				return null;
			}
			const [upstreamOut, localSource, rootOut, statusOut] = await Promise.all([
				this.ps.spawnCapture([
					"git",
					"-C",
					here,
					"rev-parse",
					"--abbrev-ref",
					"@{upstream}",
				]),
				this.commit(),
				this.ps.spawnCapture([
					"git",
					"-C",
					here,
					"rev-parse",
					"--show-toplevel",
				]),
				this.ps.spawnCapture([
					"git",
					"-C",
					here,
					"status",
					"--porcelain",
					"--untracked-files=no",
				]),
			]);
			const local =
				localSource ??
				(await this.ps
					.spawnCapture(["git", "-C", here, "rev-parse", "HEAD"])
					.then(({ exitCode, stdout }) =>
						exitCode === 0 ? stdout.trim() : null,
					));
			const root = rootOut.exitCode === 0 ? rootOut.stdout.trim() : "";
			if (local === null || root === "") {
				return null;
			}
			const upstream =
				upstreamOut.exitCode === 0 && upstreamOut.stdout.trim() !== ""
					? upstreamOut.stdout.trim()
					: "upstream";
			const dirty =
				statusOut.exitCode === 0
					? statusOut.stdout.split("\n").filter((line) => line.trim() !== "")
							.length
					: 0;
			return {
				upstream,
				local,
				newest,
				commits: commits.length,
				root,
				dirty,
			};
		} catch {
			return null;
		}
	}
}

/** wren's directory, or none in a compiled binary, which has no files to resolve. */
function coreSource(): string[] {
	try {
		return [
			dirname(dirname(Bun.fileURLToPath(import.meta.resolve("core/time")))),
		];
	} catch {
		return [];
	}
}
