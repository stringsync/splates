import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { parseFrontmatterFields, splitFrontmatter } from "core/md";
import type { WallClock } from "core/time";
import {
	type AssessReadinessOptions,
	assessReadiness,
	type ReadinessThresholds,
	readPendingEntryDates,
} from "./changelog-readiness";
import type { Ctx } from "./ctx";
import type { Bump, Suggestion, SuggestionEntry } from "./target";
import type { CommitsSinceOptions } from "./unshipped";
import { commitsSince } from "./unshipped";

/**
 * Parses and validates one author-time changelog entry file.
 * Throws a clear error naming `path` when frontmatter is missing or invalid.
 */
export function parseEntry(content: string, path: string): ChangelogEntry {
	const normalizedPath = toPosix(path);
	const file = posix.basename(normalizedPath);
	const front = splitFrontmatter(content);
	if (front === null) {
		throw new Error(
			`Changelog entry "${normalizedPath}" is missing YAML frontmatter (--- ... ---)`,
		);
	}
	const fields = parseFrontmatterFields(front.raw);
	const bump = fields.bump;
	if (bump !== "patch" && bump !== "minor" && bump !== "major") {
		throw new Error(
			`Changelog entry "${normalizedPath}" has invalid bump "${bump ?? ""}": expected patch, minor, or major`,
		);
	}
	const category = fields.category;
	if (!isCategory(category)) {
		throw new Error(
			`Changelog entry "${normalizedPath}" has invalid category "${category ?? ""}": expected ${CHANGELOG_CATEGORIES.join(", ")}`,
		);
	}
	let highlight: boolean | undefined;
	if (fields.highlight !== undefined && fields.highlight !== "") {
		if (fields.highlight === "true") {
			highlight = true;
		} else if (fields.highlight === "false") {
			highlight = false;
		} else {
			throw new Error(
				`Changelog entry "${normalizedPath}" has invalid highlight "${fields.highlight}": expected true or false`,
			);
		}
	}
	const rawTargets = fields.targets ?? fields.scope;
	const targets = rawTargets
		? rawTargets
				.replace(/^\[(.*)\]$/, "$1")
				.split(",")
				.map((item) => item.trim().replace(/^(["'])(.*)\1$/, "$2"))
				.filter(Boolean)
		: undefined;
	const body = front.body.trim();
	if (!body) {
		throw new Error(
			`Changelog entry "${normalizedPath}" has an empty body; describe the change`,
		);
	}
	return {
		file,
		path: normalizedPath,
		bump,
		category,
		...(highlight !== undefined && { highlight }),
		...(targets && targets.length > 0 && { targets }),
		body,
	};
}

/** Reads and validates all pending entries from `<dir>/unreleased/`. */
export async function readPendingEntries(
	dir: string,
	opts: ReadPendingEntriesOptions = {},
): Promise<ChangelogEntry[]> {
	const root = opts.root ?? process.cwd();
	const normalizedDir = toPosix(dir).replace(/\/+$/, "");
	const unreleasedDir = join(root, normalizedDir, UNRELEASED_SUBDIR);
	let names: string[];
	try {
		names = await readdir(unreleasedDir);
	} catch (error) {
		if (isNotFound(error)) {
			return [];
		}
		throw error;
	}
	const files = names
		.filter((name) => isEntryFilename(name))
		.sort((left, right) => left.localeCompare(right));
	const entries: ChangelogEntry[] = [];
	for (const name of files) {
		const relPath = posix.join(normalizedDir, UNRELEASED_SUBDIR, name);
		const text = await readFile(join(unreleasedDir, name), "utf8");
		const entry = parseEntry(text, relPath);
		if (!opts.filter || opts.filter(entry)) {
			entries.push(entry);
		}
	}
	return entries;
}

/**
 * Reads all pending entries tracked at git ref `ref` under `<dir>/unreleased/`,
 * guaranteeing a release consumes only the exact entries present at `monoSha`.
 */
export async function readPendingEntriesAtRef(
	ctx: Pick<Ctx, "sh">,
	dir: string,
	ref: string,
	opts: ReadPendingAtRefOptions = {},
): Promise<ChangelogEntry[]> {
	const normalizedDir = toPosix(dir).replace(/\/+$/, "");
	const prefix = posix.join(normalizedDir, UNRELEASED_SUBDIR);
	const out = await ctx.sh(
		`git ls-tree -r --name-only ${quote(ref)} -- ${quote(prefix)}`,
	);
	const paths = out
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((path) => {
			if (!path.startsWith(`${prefix}/`)) {
				return false;
			}
			const rest = path.slice(prefix.length + 1);
			return !rest.includes("/") && isEntryFilename(rest);
		})
		.sort((left, right) => left.localeCompare(right));

	const entries: ChangelogEntry[] = [];
	for (const path of paths) {
		const text = await ctx.sh(`git show ${quote(`${ref}:${path}`)}`);
		const entry = parseEntry(text, path);
		if (!opts.filter || opts.filter(entry)) {
			entries.push(entry);
		}
	}
	return entries;
}

/** Highest semantic bump across `entries` (`major` > `minor` > `patch`), or `undefined` when empty. */
export function highestBump(
	entries: readonly Pick<ChangelogEntry, "bump">[],
): Bump | undefined {
	let best: Bump | undefined;
	for (const entry of entries) {
		if (best === undefined || BUMP_RANK[entry.bump] > BUMP_RANK[best]) {
			best = entry.bump;
		}
	}
	return best;
}

/** Short human-readable summary of entry counts, e.g. `"2 added, 1 fixed"`. */
export function summarizeEntries(
	entries: readonly Pick<ChangelogEntry, "category">[],
): string {
	if (entries.length === 0) {
		return "internal changes only";
	}
	const counts = new Map<ChangelogCategory, number>();
	for (const entry of entries) {
		counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
	}
	return CHANGELOG_CATEGORIES.filter((cat) => (counts.get(cat) ?? 0) > 0)
		.map((cat) => `${counts.get(cat)} ${cat}`)
		.join(", ");
}

/** Compiles grouped Markdown sections (without a version heading) from `entries`. */
export function compileReleaseNotes(
	entries: readonly ChangelogEntry[],
	opts: CompileReleaseNotesOptions = {},
): string {
	const sections: string[] = [];
	for (const category of CHANGELOG_CATEGORIES) {
		const matching = entries.filter((entry) => entry.category === category);
		if (matching.length === 0) {
			continue;
		}
		const items = matching.map((entry) => {
			const body = opts.transformBody
				? opts.transformBody(entry.body, entry)
				: entry.body;
			return formatBullet(body);
		});
		sections.push(
			`### ${CATEGORY_HEADINGS[category]}\n\n${items.join("\n\n")}`,
		);
	}
	return sections.join("\n\n");
}

/**
 * Computes a `Suggestion` from pending entries and optional unshipped count.
 * Returns `undefined` when there are no pending entries and `unshipped === 0`.
 */
export function suggestFromEntries(
	entries: readonly ChangelogEntry[],
	opts: SuggestFromEntriesOptions = {},
): Suggestion | undefined {
	if (entries.length === 0) {
		if (opts.unshipped === 0) {
			return undefined;
		}
		return {
			bump: "patch",
			reason: "internal changes only",
			entries: [],
			ready: { recommend: false },
		};
	}
	const bump = highestBump(entries) ?? "patch";
	const reason = summarizeEntries(entries);
	const items: SuggestionEntry[] = entries.map((entry) => ({
		file: entry.file,
		bump: entry.bump,
		category: entry.category,
		...(entry.highlight !== undefined && { highlight: entry.highlight }),
		summary: firstLineSummary(entry.body),
		body: entry.body,
	}));
	const notes = compileReleaseNotes(entries);
	const ready = assessReadiness(entries, opts.readiness);
	return {
		bump,
		reason,
		entries: items,
		notes,
		ready,
	};
}

/**
 * Builds a `Target.suggest` reader backed by `<dir>/unreleased/`.
 * Falls back to `patch` (`"internal changes only"`) when `unshipped` reports
 * commits with no pending entries, and returns `undefined` when nothing is unshipped.
 */
export function suggest(
	opts: SuggestOptions,
): (ctx: Pick<Ctx, "sh">) => Promise<Suggestion | undefined> {
	return async (ctx) => {
		const entries = await readPendingEntries(opts.dir, {
			root: opts.root,
			filter: opts.filter,
		});
		if (entries.length > 0) {
			const entryDates = await readPendingEntryDates(
				ctx,
				entries.map((entry) => entry.path),
				{ root: opts.root },
			);
			return suggestFromEntries(entries, {
				readiness: {
					entryDates,
					...(opts.clock !== undefined && { clock: opts.clock }),
					...(opts.readiness !== undefined && { thresholds: opts.readiness }),
				},
			});
		}
		if (opts.unshipped === undefined) {
			return undefined;
		}
		const count =
			typeof opts.unshipped === "function"
				? await opts.unshipped(ctx)
				: await commitsSince(ctx, opts.unshipped);
		return suggestFromEntries([], { unshipped: count });
	};
}

/**
 * Rewrites relative Markdown links/images and HTML media `src` attributes,
 * skipping fenced code blocks, inline code spans, URLs with schemes, anchors,
 * and root-relative paths.
 */
export function rewriteMediaLinks(
	markdown: string,
	rewrite: (url: string) => string,
): string {
	const lines = markdown.split("\n");
	const out: string[] = [];
	let fence: string | undefined;

	for (const line of lines) {
		const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
		if (fenceMatch) {
			const marker = fenceMatch[1] as string;
			if (fence === undefined) {
				fence = marker[0]?.repeat(marker.length);
			} else if (
				marker[0] === fence[0] &&
				marker.length >= fence.length &&
				/^\s*(`{3,}|~{3,})\s*$/.test(line)
			) {
				fence = undefined;
			}
			out.push(line);
			continue;
		}
		if (fence !== undefined) {
			out.push(line);
			continue;
		}
		out.push(rewriteOutsideInlineCode(line, rewrite));
	}
	return out.join("\n");
}

/** Rebases relative media paths in `markdown` from `fromDir` to `toDir` (both POSIX dirs). */
export function rebaseMediaLinks(
	markdown: string,
	fromDir: string,
	toDir: string,
): string {
	const from = normalizeDir(fromDir);
	const to = normalizeDir(toDir);
	if (from === to) {
		return markdown;
	}
	return rewriteMediaLinks(markdown, (url) => {
		const [target, suffix] = splitUrlSuffix(url);
		const resolved = posix.normalize(posix.join(from, target));
		const rebased = posix.relative(to, resolved);
		return `${rebased || "."}${suffix}`;
	});
}

/**
 * Rewrites relative media paths in `markdown` (resolved from `fromDir`) into
 * raw GitHub URLs pointing at tag `v<version>` of `repository` when the
 * resolved file lives inside `mirrorBaseDir`.
 */
export function rewriteMediaForGitHubRelease(
	markdown: string,
	opts: RewriteMediaForGitHubOptions,
): string {
	const from = normalizeDir(opts.fromDir);
	const base = normalizeDir(opts.mirrorBaseDir);
	const tag = opts.version.startsWith("v") ? opts.version : `v${opts.version}`;
	return rewriteMediaLinks(markdown, (url) => {
		const [target, suffix] = splitUrlSuffix(url);
		const resolved = posix.normalize(posix.join(from, target));
		const rel = posix.relative(base, resolved);
		if (!rel || rel.startsWith("..")) {
			return url;
		}
		const encoded = rel
			.split("/")
			.map((segment) => encodeURIComponent(segment))
			.join("/");
		return `https://raw.githubusercontent.com/${opts.repository}/${tag}/${encoded}${suffix}`;
	});
}

export function firstLineSummary(body: string): string {
	const line =
		body
			.split(/\r?\n/)
			.map((each) => each.trim())
			.find((each) => each.length > 0) ?? "";
	return line.replace(/^[-*]\s+/, "");
}

export function isEntryFilename(name: string): boolean {
	return (
		name.endsWith(".md") &&
		!name.startsWith(".") &&
		name.toLowerCase() !== "readme.md"
	);
}

export function isNotFound(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { code?: unknown }).code === "ENOENT"
	);
}

export function toPosix(path: string): string {
	return path.replaceAll("\\", "/");
}

/** Canonical user-facing changelog categories in display order. */
export const CHANGELOG_CATEGORIES = [
	"breaking",
	"added",
	"changed",
	"fixed",
] as const;

export type ChangelogCategory = (typeof CHANGELOG_CATEGORIES)[number];

/** Standard subdirectories under a project's `changelog/` directory. */
export const UNRELEASED_SUBDIR = "unreleased";
export const RELEASES_SUBDIR = "releases";
export const INTERNAL_SUBDIR = "internal";
export const MEDIA_SUBDIR = "media";

/** A parsed author-time changelog entry from `<dir>/unreleased/<slug>.md`. */
export interface ChangelogEntry {
	/** Basename of the entry file, e.g. `"add-clef-spacing.md"`. */
	readonly file: string;
	/** Repo-relative path to the entry file, e.g. `"vexml/changelog/unreleased/add-clef-spacing.md"`. */
	readonly path: string;
	readonly bump: Bump;
	readonly category: ChangelogCategory;
	readonly highlight?: boolean;
	/** Optional target/scope tags declared in frontmatter (`targets:` or `scope:`). */
	readonly targets?: readonly string[];
	/** Trimmed Markdown body of the entry. */
	readonly body: string;
}

/** Options for `changelog.suggest(...)`. */
export interface SuggestOptions {
	/** Project changelog directory relative to mono root (e.g. `"vexml/changelog"`). */
	dir: string;
	/** Root directory to resolve relative `dir` from (default `process.cwd()`). */
	root?: string;
	/**
	 * How to tell whether unshipped commits exist when there are no pending
	 * entries: a `commitsSince` spec or a custom counter. When it reports `0`
	 * and there are no pending entries, `suggest` returns `undefined`.
	 */
	unshipped?: CommitsSinceOptions | ((ctx: Pick<Ctx, "sh">) => Promise<number>);
	/** Optional filter selecting entries belonging to this target. */
	filter?: (entry: ChangelogEntry) => boolean;
	/** Optional overrides for conservative release-readiness thresholds. */
	readiness?: Partial<ReadinessThresholds>;
	/** Wall clock used to measure pending entry age (default `SystemWallClock`). */
	clock?: WallClock;
}

interface ReadPendingEntriesOptions {
	root?: string;
	filter?: (entry: ChangelogEntry) => boolean;
}

interface ReadPendingAtRefOptions {
	filter?: (entry: ChangelogEntry) => boolean;
}

interface CompileReleaseNotesOptions {
	transformBody?: (body: string, entry: ChangelogEntry) => string;
}

interface SuggestFromEntriesOptions {
	unshipped?: number;
	readiness?: AssessReadinessOptions;
}

interface RewriteMediaForGitHubOptions {
	fromDir: string;
	mirrorBaseDir: string;
	repository: string;
	version: string;
}

const CATEGORY_HEADINGS: Record<ChangelogCategory, string> = {
	breaking: "Breaking Changes",
	added: "Added",
	changed: "Changed",
	fixed: "Fixed",
};

const BUMP_RANK: Record<Bump, number> = {
	patch: 0,
	minor: 1,
	major: 2,
};

function formatBullet(body: string): string {
	const lines = body.trim().split(/\r?\n/);
	const first = (lines[0] ?? "").replace(/^-\s+/, "");
	if (lines.length === 1) {
		return `- ${first}`;
	}
	const rest = lines
		.slice(1)
		.map((line) => (line.trim() === "" ? "" : `  ${line}`));
	return [`- ${first}`, ...rest].join("\n");
}

function rewriteOutsideInlineCode(
	line: string,
	rewrite: (url: string) => string,
): string {
	// Split preserving inline code spans (`...`, ``...``, etc.) so code stays untouched.
	const parts = line.split(/(`+[^`]*`+)/g);
	return parts
		.map((part, idx) =>
			idx % 2 === 1 ? part : rewriteMarkdownAndHtml(part, rewrite),
		)
		.join("");
}

function rewriteMarkdownAndHtml(
	text: string,
	rewrite: (url: string) => string,
): string {
	const withMd = text.replace(
		/(!?\[[^\]]*\]\()([^)\s]+)([^)]*\))/g,
		(full, open: string, url: string, close: string) =>
			isRelativeUrl(url) ? `${open}${rewrite(url)}${close}` : full,
	);
	return withMd.replace(
		/(<(?:img|source|video|a)\b[^>]*?\b(?:src|href)=["'])([^"']+)(["'])/gi,
		(full, open: string, url: string, close: string) =>
			isRelativeUrl(url) ? `${open}${rewrite(url)}${close}` : full,
	);
}

function isRelativeUrl(url: string): boolean {
	if (!url || url.startsWith("#") || url.startsWith("/")) {
		return false;
	}
	return !/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(url);
}

function splitUrlSuffix(url: string): [string, string] {
	const match = /^([^?#]+)([?#].*)?$/.exec(url);
	return match ? [match[1] as string, match[2] ?? ""] : [url, ""];
}

function normalizeDir(dir: string): string {
	const cleaned = toPosix(dir).replace(/\/+$/, "");
	return cleaned === "" || cleaned === "." ? "." : cleaned;
}

function isCategory(value: string | undefined): value is ChangelogCategory {
	return (
		value !== undefined &&
		(CHANGELOG_CATEGORIES as readonly string[]).includes(value)
	);
}

function quote(word: string): string {
	return /^[\w@%+=:,./-]+$/.test(word)
		? word
		: `'${word.replaceAll("'", `'\\''`)}'`;
}
