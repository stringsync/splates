import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import {
	CHANGELOG_CATEGORIES,
	type ChangelogCategory,
	type ChangelogEntry,
	compileReleaseNotes,
	firstLineSummary,
	INTERNAL_SUBDIR,
	isEntryFilename,
	isNotFound,
	RELEASES_SUBDIR,
	readPendingEntries,
	rebaseMediaLinks,
	rewriteMediaForGitHubRelease,
	suggestFromEntries,
	toPosix,
} from "./changelog-entries";
import type { Suggestion } from "./target";

/** Options for querying a project's bounded changelog view. */
export interface ChangelogQuery {
	/** Project changelog directory (e.g. `"vexml/changelog"`). */
	dir: string;
	/** Root directory to resolve relative `dir` from (default `process.cwd()`). */
	root?: string;
	/** Show only pending entries under `unreleased/`. */
	unreleased?: boolean;
	/** Read mono-only `internal/` logs instead of user-facing `releases/`. */
	internal?: boolean;
	/** Exact version to inspect (accepts `"1.4.0"` or `"v1.4.0"`). */
	version?: string;
	/** Inclusive lower semver bound. */
	from?: string;
	/** Inclusive upper semver bound. */
	to?: string;
	/** Inclusive lower date bound (`YYYY-MM-DD`). */
	since?: string;
	/** Inclusive upper date bound (`YYYY-MM-DD`). */
	until?: string;
	/** Maximum number of releases to include (defaults to 3, or 10 with `list`). */
	last?: number;
	/** Compact one-line-per-release listing instead of full release bodies. */
	list?: boolean;
	/** Optional entry filter when reading unreleased entries. */
	filter?: (entry: ChangelogEntry) => boolean;
}

/**
 * Compiles one bounded per-release file for `<dir>/releases/<version>.md`.
 * Returns `undefined` when `entries` is empty unless `maintenanceRelease` is `true`.
 */
export function compileReleaseFile(
	opts: CompileReleaseFileOptions,
): string | undefined {
	if (opts.entries.length === 0) {
		if (!opts.maintenanceRelease) {
			return undefined;
		}
		return `## ${stripLeadingV(opts.version)} (${opts.date})\n\n${INTERNAL_RELEASE_NOTE}`;
	}
	const fromDir = opts.fromDir;
	const toDir = opts.toDir;
	const notes = compileReleaseNotes(opts.entries, {
		...(fromDir !== undefined &&
			toDir !== undefined && {
				transformBody: (body) => rebaseMediaLinks(body, fromDir, toDir),
			}),
	});
	return `## ${stripLeadingV(opts.version)} (${opts.date})\n\n${notes}\n`;
}

/** Compiles GitHub Release notes (with raw GitHub media URLs or the internal fallback). */
export function compileGitHubReleaseNotes(
	opts: CompileGitHubReleaseNotesOptions,
): string {
	if (opts.entries.length === 0) {
		return INTERNAL_RELEASE_NOTE;
	}
	const notes = compileReleaseNotes(opts.entries, {
		transformBody: (body) =>
			rewriteMediaForGitHubRelease(body, {
				fromDir: opts.fromDir,
				mirrorBaseDir: opts.mirrorBaseDir,
				repository: opts.repository,
				version: opts.version,
			}),
	});
	return `${notes}\n`;
}

/**
 * Compiles one bounded mono-only internal log file for `<dir>/internal/<version>.md`.
 * Returns `undefined` when `commits` is empty.
 */
export function compileInternalFile(
	opts: CompileInternalFileOptions,
): string | undefined {
	if (opts.commits.length === 0) {
		return undefined;
	}
	const bullets = opts.commits.map(
		(commit) => `- ${commit.subject} (${commit.sha.slice(0, 7)})`,
	);
	return `## ${stripLeadingV(opts.version)} (${opts.date})\n\n${bullets.join("\n")}\n`;
}

/** Reads stamped release files from `<dir>/releases/` or `<dir>/internal/`, newest first. */
export async function readReleaseFiles(
	dir: string,
	opts: ReadReleaseFilesOptions = {},
): Promise<ReleaseRecord[]> {
	const root = opts.root ?? process.cwd();
	const kind = opts.kind ?? "releases";
	const normalizedDir = toPosix(dir).replace(/\/+$/, "");
	const folder = join(
		root,
		normalizedDir,
		kind === "internal" ? INTERNAL_SUBDIR : RELEASES_SUBDIR,
	);
	let names: string[];
	try {
		names = await readdir(folder);
	} catch (error) {
		if (isNotFound(error)) {
			return [];
		}
		throw error;
	}
	const records: ReleaseRecord[] = [];
	for (const name of names) {
		if (!isEntryFilename(name)) {
			continue;
		}
		const relPath = posix.join(
			normalizedDir,
			kind === "internal" ? INTERNAL_SUBDIR : RELEASES_SUBDIR,
			name,
		);
		const content = (await readFile(join(folder, name), "utf8")).trim();
		const parsed = parseReleaseHeading(content, name);
		records.push({
			version: parsed.version,
			...(parsed.date !== undefined && { date: parsed.date }),
			file: name,
			path: relPath,
			content,
			summary: summarizeReleaseMarkdown(content),
		});
	}
	return records.sort((left, right) =>
		compareVersionsDesc(left.version, right.version),
	);
}

/**
 * Stitches all release files in `<dir>/releases/` (plus an optional pending
 * release being cut right now) into a single public-mirror `CHANGELOG.md`,
 * rebasing relative media links to `mirrorBaseDir`.
 * Returns `undefined` when there are no user-facing releases at all.
 */
export async function stitchMirrorChangelog(
	opts: StitchMirrorChangelogOptions,
): Promise<string | undefined> {
	const normalizedDir = toPosix(opts.dir).replace(/\/+$/, "");
	const releasesDir = posix.join(normalizedDir, RELEASES_SUBDIR);
	const existing = await readReleaseFiles(normalizedDir, {
		root: opts.root,
		kind: "releases",
	});
	const byVersion = new Map<string, { version: string; content: string }>();
	for (const record of existing) {
		byVersion.set(record.version, {
			version: record.version,
			content: record.content,
		});
	}
	if (opts.current) {
		const ver = stripLeadingV(opts.current.version);
		byVersion.set(ver, {
			version: ver,
			content: opts.current.content.trim(),
		});
	}
	if (byVersion.size === 0) {
		return undefined;
	}
	const ordered = [...byVersion.values()].sort((left, right) =>
		compareVersionsDesc(left.version, right.version),
	);
	const sections = ordered.map((item) =>
		rebaseMediaLinks(item.content, releasesDir, opts.mirrorBaseDir),
	);
	return `# Changelog\n\n${sections.join("\n\n")}\n`;
}

/**
 * Queries a project's changelog directory with bounded defaults and filters
 * so humans and agents never load unbounded history into context.
 */
export async function queryChangelog(
	query: ChangelogQuery,
): Promise<ChangelogQueryResult> {
	const normalizedDir = toPosix(query.dir).replace(/\/+$/, "");
	const kind = query.internal ? "internal" : "releases";
	if (query.since && !ISO_DATE.test(query.since)) {
		throw new Error(
			`Invalid --since date "${query.since}": expected YYYY-MM-DD`,
		);
	}
	if (query.until && !ISO_DATE.test(query.until)) {
		throw new Error(
			`Invalid --until date "${query.until}": expected YYYY-MM-DD`,
		);
	}
	if (
		query.last !== undefined &&
		(!Number.isInteger(query.last) || query.last < 1)
	) {
		throw new Error(
			`Invalid --last "${query.last}": expected a positive integer`,
		);
	}

	const hasExplicitReleaseFilter =
		query.version !== undefined ||
		query.from !== undefined ||
		query.to !== undefined ||
		query.since !== undefined ||
		query.until !== undefined ||
		query.last !== undefined ||
		query.list === true ||
		query.internal === true;

	const includeUnreleased =
		query.unreleased === true || (!hasExplicitReleaseFilter && !query.internal);

	let unreleased: ChangelogEntry[] | undefined;
	let suggestion: Suggestion | undefined;
	if (includeUnreleased) {
		unreleased = await readPendingEntries(normalizedDir, {
			root: query.root,
			filter: query.filter,
		});
		if (unreleased.length > 0) {
			suggestion = suggestFromEntries(unreleased);
		}
	}

	if (query.unreleased) {
		return {
			dir: normalizedDir,
			kind,
			unreleased,
			...(suggestion && { suggestion }),
			releases: [],
			totalReleases: 0,
			omittedReleases: 0,
		};
	}

	const all = await readReleaseFiles(normalizedDir, {
		root: query.root,
		kind,
	});
	const targetVersion =
		query.version !== undefined ? stripLeadingV(query.version) : undefined;
	const fromVersion =
		query.from !== undefined ? stripLeadingV(query.from) : undefined;
	const toVersion =
		query.to !== undefined ? stripLeadingV(query.to) : undefined;

	const matched = all.filter((record) => {
		if (targetVersion !== undefined && record.version !== targetVersion) {
			return false;
		}
		if (
			fromVersion !== undefined &&
			compareVersionsDesc(record.version, fromVersion) > 0
		) {
			return false;
		}
		if (
			toVersion !== undefined &&
			compareVersionsDesc(record.version, toVersion) < 0
		) {
			return false;
		}
		if (query.since !== undefined) {
			if (record.date === undefined || record.date < query.since) {
				return false;
			}
		}
		if (query.until !== undefined) {
			if (record.date === undefined || record.date > query.until) {
				return false;
			}
		}
		return true;
	});

	const limit =
		query.last ??
		(targetVersion !== undefined
			? matched.length || 1
			: query.list
				? DEFAULT_LIST_LAST
				: DEFAULT_QUERY_LAST);

	const releases = matched.slice(0, limit);
	const omittedReleases = Math.max(0, matched.length - releases.length);

	return {
		dir: normalizedDir,
		kind,
		...(unreleased !== undefined && { unreleased }),
		...(suggestion && { suggestion }),
		releases,
		totalReleases: all.length,
		omittedReleases,
	};
}

/** Formats a `ChangelogQueryResult` for human/agent terminal reading. */
export function formatChangelogQuery(
	result: ChangelogQueryResult,
	opts: FormatChangelogQueryOptions = {},
): string {
	const blocks: string[] = [];

	if (result.unreleased !== undefined) {
		if (result.unreleased.length > 0) {
			const header = result.suggestion
				? `## Unreleased (suggested: ${result.suggestion.bump}, ${result.suggestion.reason})`
				: "## Unreleased";
			const body =
				result.suggestion?.notes ?? compileReleaseNotes(result.unreleased);
			blocks.push(`${header}\n\n${body}`);
		} else if (opts.unreleasedOnly) {
			blocks.push("No unreleased changelog entries.");
		}
	}

	if (!opts.unreleasedOnly) {
		if (result.releases.length > 0) {
			if (opts.list) {
				const lines = result.releases.map((record) => {
					const date = record.date ?? "undated";
					return `${record.version}  ${date}  ${record.summary}`;
				});
				blocks.push(lines.join("\n"));
			} else {
				blocks.push(
					result.releases.map((record) => record.content).join("\n\n"),
				);
			}
		} else if (blocks.length === 0) {
			blocks.push(
				result.kind === "internal"
					? "No matching internal changelog releases."
					: "No matching changelog releases.",
			);
		}
	}

	if (result.omittedReleases > 0) {
		const noun = result.omittedReleases === 1 ? "release" : "releases";
		blocks.push(
			`(+${result.omittedReleases} older ${noun} omitted; pass --last N, --version, --from/--to, --since/--until, or --list to inspect more)`,
		);
	}

	return blocks.join("\n\n");
}

/** Compares two version strings descending (newest first), semver-aware. */
export function compareVersionsDesc(left: string, right: string): number {
	const leftTuple = parseSemverTuple(left);
	const rightTuple = parseSemverTuple(right);
	if (leftTuple && rightTuple) {
		if (leftTuple.major !== rightTuple.major) {
			return rightTuple.major - leftTuple.major;
		}
		if (leftTuple.minor !== rightTuple.minor) {
			return rightTuple.minor - leftTuple.minor;
		}
		if (leftTuple.patch !== rightTuple.patch) {
			return rightTuple.patch - leftTuple.patch;
		}
		if (leftTuple.pre === rightTuple.pre) {
			return 0;
		}
		if (leftTuple.pre === undefined) {
			return -1;
		}
		if (rightTuple.pre === undefined) {
			return 1;
		}
		return rightTuple.pre.localeCompare(leftTuple.pre);
	}
	if (leftTuple && !rightTuple) {
		return -1;
	}
	if (!leftTuple && rightTuple) {
		return 1;
	}
	return right.localeCompare(left, undefined, { numeric: true });
}

/** Today's date in `YYYY-MM-DD` (UTC). */
export function utcDate(now = new Date()): string {
	return now.toISOString().slice(0, 10);
}

/** Strips an optional leading `v` from a version tag. */
export function stripLeadingV(version: string): string {
	return version.replace(/^v(?=\d)/, "");
}

/** Fallback release notes used on GitHub Releases (and opt-in maintenance entries) when no user-facing entries exist. */
export const INTERNAL_RELEASE_NOTE = "Maintenance release.\n";

/** Default bounded window for human/agent changelog inspection. */
export const DEFAULT_QUERY_LAST = 3;
export const DEFAULT_LIST_LAST = 10;

/** A single commit recorded in mono-only `<dir>/internal/<version>.md`. */
export interface InternalCommit {
	readonly sha: string;
	readonly subject: string;
}

/** A parsed stamped release file from `<dir>/releases/` or `<dir>/internal/`. */
export interface ReleaseRecord {
	readonly version: string;
	readonly date?: string;
	readonly file: string;
	readonly path: string;
	/** Full Markdown content of the release file. */
	readonly content: string;
	/** Compact summary line derived from the release's sections or bullets. */
	readonly summary: string;
}

/** Result of a bounded changelog query. */
export interface ChangelogQueryResult {
	readonly dir: string;
	readonly kind: "releases" | "internal";
	readonly unreleased?: readonly ChangelogEntry[];
	readonly suggestion?: Suggestion;
	readonly releases: readonly ReleaseRecord[];
	readonly totalReleases: number;
	readonly omittedReleases: number;
}

interface CompileReleaseFileOptions {
	version: string;
	date: string;
	entries: readonly ChangelogEntry[];
	fromDir?: string;
	toDir?: string;
	maintenanceRelease?: boolean;
}

interface CompileGitHubReleaseNotesOptions {
	version: string;
	entries: readonly ChangelogEntry[];
	repository: string;
	fromDir: string;
	mirrorBaseDir: string;
}

interface CompileInternalFileOptions {
	version: string;
	date: string;
	commits: readonly InternalCommit[];
}

interface ReadReleaseFilesOptions {
	root?: string;
	kind?: "releases" | "internal";
}

interface StitchMirrorChangelogOptions {
	dir: string;
	root?: string;
	mirrorBaseDir: string;
	current?: {
		version: string;
		content: string;
	};
}

interface FormatChangelogQueryOptions {
	list?: boolean;
	unreleasedOnly?: boolean;
}

function parseSemverTuple(
	raw: string,
): { major: number; minor: number; patch: number; pre?: string } | undefined {
	const clean = stripLeadingV(raw);
	const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(clean);
	if (!match) {
		return undefined;
	}
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		...(match[4] !== undefined && { pre: match[4] }),
	};
}

function parseReleaseHeading(
	content: string,
	filename: string,
): { version: string; date?: string } {
	const fallbackVersion = stripLeadingV(filename.replace(/\.md$/i, ""));
	const firstLine = content.split(/\r?\n/, 1)[0]?.trim() ?? "";
	const match =
		/^##\s+\[?v?([^\s\]\u2014-]+)\]?(?:\s*(?:\((\d{4}-\d{2}-\d{2})\)|[\u2014-]\s*(\d{4}-\d{2}-\d{2})))?/.exec(
			firstLine,
		);
	if (!match) {
		return { version: fallbackVersion };
	}
	const date = match[2] ?? match[3];
	return {
		version: stripLeadingV(match[1] ?? fallbackVersion),
		...(date !== undefined && { date }),
	};
}

function summarizeReleaseMarkdown(content: string): string {
	const counts = new Map<ChangelogCategory, number>();
	let current: ChangelogCategory | undefined;
	let bullets = 0;

	for (const line of content.split(/\r?\n/)) {
		const heading = /^###\s+(.+?)\s*$/.exec(line);
		if (heading?.[1]) {
			const lower = heading[1].toLowerCase();
			if (lower.startsWith("breaking")) {
				current = "breaking";
			} else if (lower === "added") {
				current = "added";
			} else if (lower === "changed") {
				current = "changed";
			} else if (lower === "fixed") {
				current = "fixed";
			} else {
				current = undefined;
			}
			continue;
		}
		if (/^-\s+/.test(line)) {
			bullets++;
			if (current) {
				counts.set(current, (counts.get(current) ?? 0) + 1);
			}
		}
	}

	const parts = CHANGELOG_CATEGORIES.filter(
		(cat) => (counts.get(cat) ?? 0) > 0,
	).map((cat) => `${counts.get(cat)} ${cat}`);
	if (parts.length > 0) {
		return parts.join(", ");
	}
	if (bullets > 0) {
		return `${bullets} ${bullets === 1 ? "change" : "changes"}`;
	}
	return firstLineSummary(content.replace(/^##[^\n]*\n*/, ""));
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
