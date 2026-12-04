import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import {
	INTERNAL_SUBDIR,
	RELEASES_SUBDIR,
	UNRELEASED_SUBDIR,
} from "./changelog-entries";
import { type InternalCommit, stripLeadingV } from "./changelog-query";
import type { Ctx } from "./ctx";
import { releaseTag } from "./unshipped";

/** Options for collecting shipped commits for mono-only `changelog/internal/<version>.md`. */
export interface InternalCommitsOptions {
	/** Package whose newest `<package>@*` tag marks the previous ship, if any. */
	release?: string;
	/** Explicit previous git ref (used in place of `release` when provided). */
	sinceRef?: string;
	/** Upper commit bound (typically `monoSha`, defaults to `"HEAD"`). */
	untilRef?: string;
	/** Paths whose commits are included. */
	paths: readonly string[];
	/** Repo-relative paths or globs excluded from triggering inclusion. */
	excludePaths?: readonly string[];
}

/** Options for stamping per-release changelog files and pruning shipped drafts onto `main`. */
export interface StampOnMainOptions {
	/** Project changelog directory relative to repo root (e.g. `"vexml/changelog"`). */
	dir: string;
	/** Released version (e.g. `"1.4.0"`). */
	version: string;
	/** Target or package label used in the commit message (e.g. `"@stringsync/vexml"`). */
	label: string;
	/** Exact repo-relative paths inside `<dir>/unreleased/` present at the shipped commit. */
	entryPaths: readonly string[];
	/** Content for `<dir>/releases/<version>.md`, or undefined for internal-only releases. */
	releaseContent?: string;
	/** Content for `<dir>/internal/<version>.md`, or undefined when no internal commits exist. */
	internalContent?: string;
	/** Remote to fetch and push (default `"origin"`). */
	remote?: string;
	/** Branch to stamp onto (default `"main"`). */
	branch?: string;
	/** Max push-race retry attempts (default 3). */
	maxAttempts?: number;
}

/**
 * Lists commits touching `paths` since the previous release tag up to `untilRef`,
 * excluding automated changelog stamp commits, for mono-only `changelog/internal/<version>.md`.
 */
export async function readInternalCommits(
	ctx: Pick<Ctx, "sh">,
	opts: InternalCommitsOptions,
): Promise<InternalCommit[]> {
	if (opts.paths.length === 0) {
		return [];
	}
	const until = opts.untilRef ?? "HEAD";
	const excludes = [
		...new Set(
			(opts.excludePaths ?? [])
				.map(excludePathspec)
				.filter((spec): spec is string => spec !== undefined),
		),
	];
	const paths = [...opts.paths, ...excludes].map(quote).join(" ");
	const format = "--format=%H%x09%s";
	const command =
		opts.sinceRef !== undefined
			? `git log ${format} ${quote(`${opts.sinceRef}..${until}`)} -- ${paths}`
			: opts.release !== undefined
				? `m=$(git for-each-ref --sort=-v:refname --count=1 --format='%(refname)' ${quote(`refs/tags/${releaseTag(opts.release, "*")}`)}); ` +
					`if [ -n "$m" ]; then git log ${format} "$m..${until}" -- ${paths}; else git log ${format} ${quote(until)} -- ${paths}; fi`
				: `git log ${format} ${quote(until)} -- ${paths}`;

	const out = await ctx.sh(command);
	const commits: InternalCommit[] = [];
	for (const line of out.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) {
			continue;
		}
		const tab = trimmed.indexOf("\t");
		if (tab <= 0) {
			continue;
		}
		const sha = trimmed.slice(0, tab);
		const subject = trimmed.slice(tab + 1).trim();
		if (!subject || STAMP_COMMIT_SUBJECT.test(subject)) {
			continue;
		}
		commits.push({ sha, subject });
	}
	return commits;
}

/**
 * Checks whether `<remote>/<branch>` already contains the stamped release/internal
 * files and has already deleted all `entryPaths`.
 */
export async function isStampedOnRemote(
	ctx: Pick<Ctx, "sh">,
	opts: Pick<
		StampOnMainOptions,
		| "dir"
		| "version"
		| "entryPaths"
		| "releaseContent"
		| "internalContent"
		| "remote"
		| "branch"
	>,
): Promise<boolean> {
	const remote = opts.remote ?? "origin";
	const branch = opts.branch ?? "main";
	const ref = `${remote}/${branch}`;
	const normalizedDir = normalizeDir(opts.dir);
	const version = stripLeadingV(opts.version);
	const expectedFiles: string[] = [];
	if (opts.releaseContent !== undefined) {
		expectedFiles.push(
			posix.join(normalizedDir, RELEASES_SUBDIR, `${version}.md`),
		);
	}
	if (opts.internalContent !== undefined) {
		expectedFiles.push(
			posix.join(normalizedDir, INTERNAL_SUBDIR, `${version}.md`),
		);
	}
	if (expectedFiles.length === 0 && opts.entryPaths.length === 0) {
		return true;
	}

	await ctx.sh(`git fetch ${quote(remote)} ${quote(branch)}`);
	const listed = await ctx.sh(
		`git ls-tree -r --name-only ${quote(ref)} -- ${quote(normalizedDir)}`,
	);
	const present = new Set(
		listed
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean),
	);

	for (const file of expectedFiles) {
		if (!present.has(file)) {
			return false;
		}
	}
	for (const entry of opts.entryPaths) {
		if (present.has(toPosix(entry))) {
			return false;
		}
	}
	return true;
}

/**
 * Commits stamped per-release files (`releases/<version>.md` and/or
 * `internal/<version>.md`) and deletes ONLY the exact `entryPaths` from
 * `unreleased/` onto `<remote>/<branch>` using an isolated detached worktree.
 *
 * Retries cleanly on concurrent push races so newer entries merged to `main`
 * while the ship ran are never lost or conflicted, and the caller's own
 * checkout is never disturbed.
 */
export async function stampOnMain(
	ctx: Pick<Ctx, "sh">,
	opts: StampOnMainOptions,
): Promise<boolean> {
	const remote = opts.remote ?? "origin";
	const branch = opts.branch ?? "main";
	const maxAttempts = opts.maxAttempts ?? 3;
	const normalizedDir = normalizeDir(opts.dir);
	const version = stripLeadingV(opts.version);
	const unreleasedPrefix = `${posix.join(normalizedDir, UNRELEASED_SUBDIR)}/`;

	const validatedEntries = opts.entryPaths.map((entry) => {
		const rel = toPosix(entry);
		if (!rel.startsWith(unreleasedPrefix) || rel.includes("..")) {
			throw new Error(
				`Refusing to delete "${entry}": expected a file under "${unreleasedPrefix}"`,
			);
		}
		return rel;
	});

	const releasePath =
		opts.releaseContent !== undefined
			? posix.join(normalizedDir, RELEASES_SUBDIR, `${version}.md`)
			: undefined;
	const internalPath =
		opts.internalContent !== undefined
			? posix.join(normalizedDir, INTERNAL_SUBDIR, `${version}.md`)
			: undefined;

	if (
		releasePath === undefined &&
		internalPath === undefined &&
		validatedEntries.length === 0
	) {
		return false;
	}

	let lastError: unknown;
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		await ctx.sh(`git fetch ${quote(remote)} ${quote(branch)}`);
		const tempRoot = await mkdtemp(join(tmpdir(), "core-ship-stamp-"));
		const worktree = join(tempRoot, "wt");
		try {
			await ctx.sh(
				`git worktree add --detach ${quote(worktree)} ${quote(`${remote}/${branch}`)}`,
			);
			if (releasePath !== undefined && opts.releaseContent !== undefined) {
				await writeIfDifferent(
					join(worktree, releasePath),
					opts.releaseContent,
				);
			}
			if (internalPath !== undefined && opts.internalContent !== undefined) {
				await writeIfDifferent(
					join(worktree, internalPath),
					opts.internalContent,
				);
			}
			for (const rel of validatedEntries) {
				await rm(join(worktree, rel), { force: true });
			}

			await ctx.sh(
				`git -C ${quote(worktree)} add -A -- ${quote(normalizedDir)}`,
			);
			const changed = (
				await ctx.sh(
					`git -C ${quote(worktree)} diff --cached --quiet && echo clean || echo dirty`,
				)
			).includes("dirty");
			if (!changed) {
				return false;
			}

			const message = `Stamp changelog for ${opts.label} v${version}`;
			await ctx.sh(`git -C ${quote(worktree)} commit -m ${quote(message)}`);
			try {
				await ctx.sh(
					`git -C ${quote(worktree)} push ${quote(remote)} ${quote(`HEAD:refs/heads/${branch}`)}`,
				);
				return true;
			} catch (error) {
				lastError = error;
				if (attempt === maxAttempts) {
					throw error;
				}
			}
		} finally {
			await ctx
				.sh(`git worktree remove --force ${quote(worktree)}`)
				.catch(() => {});
			await rm(tempRoot, { recursive: true, force: true });
		}
	}

	throw lastError;
}

async function writeIfDifferent(path: string, content: string): Promise<void> {
	try {
		if ((await readFile(path, "utf8")) === content) {
			return;
		}
	} catch {
		// File does not exist yet; fall through to write it.
	}
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, content, "utf8");
}

function normalizeDir(dir: string): string {
	return toPosix(dir).replace(/\/+$/, "");
}

function toPosix(path: string): string {
	return path.replaceAll("\\", "/");
}

function excludePathspec(raw: string): string | undefined {
	const cleaned = toPosix(raw)
		.replace(/^\.?\//, "")
		.replace(/\/+$/, "");
	if (!cleaned) {
		return undefined;
	}
	return /[*?[]/.test(cleaned)
		? `:(exclude,glob)${cleaned}`
		: `:(exclude)${cleaned}`;
}

function quote(word: string): string {
	return /^[\w@%+=:,./-]+$/.test(word)
		? word
		: `'${word.replaceAll("'", `'\\''`)}'`;
}

const STAMP_COMMIT_SUBJECT = /^Stamp changelog for /;
