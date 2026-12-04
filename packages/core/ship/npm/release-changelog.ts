import { posix } from "node:path";
import {
	type ChangelogEntry,
	compileGitHubReleaseNotes,
	compileInternalFile,
	compileReleaseFile,
	INTERNAL_SUBDIR,
	RELEASES_SUBDIR,
	readInternalCommits,
	readPendingEntriesAtRef,
	stitchMirrorChangelog,
	UNRELEASED_SUBDIR,
	utcDate,
} from "../changelog";
import type { Ctx } from "../ctx";

/**
 * Adds mirror omit globs for `unreleased/`, `releases/`, and `internal/` when
 * `changelogDir` sits inside `mirrorBaseDir`, keeping `media/` mirrored.
 */
export function mirrorOmitsForChangelog(
	omit: readonly string[] | undefined,
	changelogDir: string | undefined,
	mirrorBaseDir: string,
): readonly string[] | undefined {
	if (!changelogDir) {
		return omit;
	}
	const dir = changelogDir.replaceAll("\\", "/").replace(/\/+$/, "");
	const base = mirrorBaseDir.replaceAll("\\", "/").replace(/\/+$/, "");
	const rel = posix.relative(base, dir);
	if (!rel || rel.startsWith("..")) {
		return omit;
	}
	const extra = [
		`${rel}/${UNRELEASED_SUBDIR}/**`,
		`${rel}/${RELEASES_SUBDIR}/**`,
		`${rel}/${INTERNAL_SUBDIR}/**`,
	];
	const merged = [...(omit ?? [])];
	for (const glob of extra) {
		if (!merged.includes(glob)) {
			merged.push(glob);
		}
	}
	return merged;
}

/**
 * Compiles pending entries at `monoSha`, stitches the mirror's `CHANGELOG.md`,
 * and collects internal commits into a `ChangelogState` snapshot.
 */
export async function prepareReleaseChangelog(
	ctx: Pick<Ctx, "sh">,
	opts: PrepareReleaseChangelogOptions,
): Promise<{ state: ChangelogState; stitched?: string }> {
	const normalizedDir = opts.changelog.dir
		.replaceAll("\\", "/")
		.replace(/\/+$/, "");
	const unreleasedDir = posix.join(normalizedDir, UNRELEASED_SUBDIR);
	const releasesDir = posix.join(normalizedDir, RELEASES_SUBDIR);
	const entries = await readPendingEntriesAtRef(
		ctx,
		normalizedDir,
		opts.monoSha,
		{ filter: opts.changelog.filter },
	);
	const date = utcDate();
	const releaseContent = compileReleaseFile({
		version: opts.version,
		date,
		entries,
		fromDir: unreleasedDir,
		toDir: releasesDir,
		maintenanceRelease: opts.changelog.maintenanceRelease,
	});
	const githubNotes = compileGitHubReleaseNotes({
		version: opts.version,
		entries,
		repository: opts.repository,
		fromDir: unreleasedDir,
		mirrorBaseDir: opts.mirrorBaseDir,
	});
	const excludePaths = resolveExcludePaths(
		opts.mirrorBaseDir,
		opts.omit,
		opts.changelog.excludePaths,
	);
	const internalCommits = await readInternalCommits(ctx, {
		release: opts.packageName,
		untilRef: opts.monoSha,
		paths: opts.changelog.paths ?? [opts.mirrorBaseDir],
		...(excludePaths.length > 0 && { excludePaths }),
	});
	const internalContent = compileInternalFile({
		version: opts.version,
		date,
		commits: internalCommits,
	});
	const stitched = await stitchMirrorChangelog({
		dir: normalizedDir,
		root: opts.changelog.root,
		mirrorBaseDir: opts.mirrorBaseDir,
		...(releaseContent !== undefined && {
			current: { version: opts.version, content: releaseContent },
		}),
	});
	return {
		state: {
			date,
			entryPaths: entries.map((entry) => entry.path),
			...(releaseContent !== undefined && { releaseContent }),
			...(internalContent !== undefined && { internalContent }),
			githubNotes,
		},
		...(stitched !== undefined && { stitched }),
	};
}

/** Opt-in directory-based changelog, GitHub release notes, and post-ship stamping options for `npm.release`. */
export interface ReleaseChangelogOptions {
	/** Project changelog directory relative to mono root (e.g. `"vexml/changelog"`). */
	dir: string;
	/** Paths whose commits are auto-logged into mono-only `<dir>/internal/<version>.md`. */
	paths?: readonly string[];
	/** Repo-relative paths or globs excluded when collecting mono-only internal commits. */
	excludePaths?: readonly string[];
	/** Optional filter selecting entries belonging to this target. */
	filter?: (entry: ChangelogEntry) => boolean;
	/** Whether to emit a compact `"Maintenance release."` entry in `<dir>/releases/<version>.md` and stitched `CHANGELOG.md` when no entries are pending (default `false`). */
	maintenanceRelease?: boolean;
	/** Whether to push stamped per-release files and delete shipped drafts onto `main` after tagging (default `true`). */
	stamp?: boolean;
	/** Git remote for post-ship stamping (default `"origin"`). */
	remote?: string;
	/** Git branch for post-ship stamping (default `"main"`). */
	branch?: string;
	/** Repo root used to read existing `<dir>/releases/` when stitching mirror `CHANGELOG.md` (default `process.cwd()`). */
	root?: string;
}

/** Snapshot persisted across release steps so retries consume the exact entries from `monoSha`. */
export interface ChangelogState {
	date: string;
	entryPaths: string[];
	releaseContent?: string;
	internalContent?: string;
	githubNotes: string;
}

interface PrepareReleaseChangelogOptions {
	changelog: ReleaseChangelogOptions;
	packageName: string;
	repository: string;
	version: string;
	monoSha: string;
	mirrorBaseDir: string;
	omit?: readonly string[];
}

function resolveExcludePaths(
	mirrorBaseDir: string,
	omit: readonly string[] | undefined,
	excludePaths: readonly string[] | undefined,
): string[] {
	const base = mirrorBaseDir.replaceAll("\\", "/").replace(/\/+$/, "");
	const resolved: string[] = [];
	const seen = new Set<string>();
	const add = (path: string) => {
		if (path && !seen.has(path)) {
			seen.add(path);
			resolved.push(path);
		}
	};
	for (const pattern of omit ?? []) {
		const cleaned = pattern
			.replaceAll("\\", "/")
			.replace(/^\.?\//, "")
			.replace(/\/+$/, "");
		if (!cleaned) {
			continue;
		}
		add(base && base !== "." ? posix.join(base, cleaned) : cleaned);
	}
	for (const path of excludePaths ?? []) {
		add(
			path
				.replaceAll("\\", "/")
				.replace(/^\.?\//, "")
				.replace(/\/+$/, ""),
		);
	}
	return resolved;
}
