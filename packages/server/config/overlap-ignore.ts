/**
 * Lockfiles ignored by default in overlap checks, anywhere in the repository,
 * because package installs touch them across unrelated tasks.
 */
const DEFAULT_OVERLAP_IGNORE: readonly string[] = [
	"**/bun.lock",
	"**/bun.lockb",
	"**/package-lock.json",
	"**/pnpm-lock.yaml",
	"**/yarn.lock",
];

/** Refuses an `overlapIgnore` setting that is not a list of non-empty globs. */
export function checkOverlapIgnore(globs: unknown): void {
	if (globs === undefined) {
		return;
	}
	if (!Array.isArray(globs)) {
		throw new Error(
			'splates.config.ts: `overlapIgnore` is a list of path globs, as ["package.json", "docs/generated/**"]',
		);
	}
	for (const glob of globs) {
		if (typeof glob !== "string" || !glob.trim()) {
			throw new Error(
				'splates.config.ts: each of `overlapIgnore` is a non-empty path glob, as "package.json"',
			);
		}
	}
}

/**
 * Whether a repository-relative path is ignored for overlap checks: matches
 * the default lockfiles plus any extra globs configured in `splates.config.ts`.
 */
export function isOverlapIgnored(
	globs: readonly string[] = [],
): (path: string) => boolean {
	const matchers = [...DEFAULT_OVERLAP_IGNORE, ...globs].map(
		(pattern) => new Bun.Glob(stripLeadingDot(pattern)),
	);
	return (path: string) => {
		const clean = stripLeadingDot(path);
		return matchers.some((glob) => glob.match(clean));
	};
}

function stripLeadingDot(value: string): string {
	return value.replace(/^(?:\.\/)+/u, "");
}
