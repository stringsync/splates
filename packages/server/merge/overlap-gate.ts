import { isOverlapIgnored } from "../config";
import type { Git } from "../git";

/** A base commit that changed non-ignored files the task branch also changed. */
interface OverlappingLanding {
	commit: string;
	subject: string;
	files: string[];
}

/**
 * First-parent commits on `onto` not yet in `HEAD` that modified non-ignored
 * files the current task branch also modified since their merge-base.
 */
export async function overlappingLandings(
	git: Git,
	cwd: string,
	onto: string,
	ignore: readonly string[] = [],
): Promise<OverlappingLanding[]> {
	const mergeBase = await git.run(cwd, "merge-base", "HEAD", onto);
	if (mergeBase.code !== 0 || !mergeBase.stdout || mergeBase.stdout === onto) {
		return [];
	}
	const base = mergeBase.stdout;
	const ownDiff = await git.run(
		cwd,
		"diff",
		"--name-only",
		"-z",
		`${base}..HEAD`,
	);
	if (ownDiff.code !== 0) {
		return [];
	}
	const ignored = isOverlapIgnored(ignore);
	const mine = new Set(
		ownDiff.stdout.split("\0").filter((path) => path !== "" && !ignored(path)),
	);
	if (mine.size === 0) {
		return [];
	}
	const log = await git.run(
		cwd,
		"log",
		"-m",
		"--first-parent",
		"-z",
		"--name-only",
		"--format=%x1e%H%x1f%s",
		`${base}..${onto}`,
	);
	if (log.code !== 0 || !log.stdout) {
		return [];
	}
	return parseOverlappingLog(log.stdout, mine);
}

/** Parses `git log -z --name-only --format=%x1e%H%x1f%s` output against `mine`. */
function parseOverlappingLog(
	output: string,
	mine: ReadonlySet<string>,
): OverlappingLanding[] {
	const results: OverlappingLanding[] = [];
	for (const record of output.split("\x1e")) {
		if (!record) {
			continue;
		}
		const [header = "", ...rawFiles] = record.split("\0");
		const sep = header.indexOf("\x1f");
		if (sep < 0) {
			continue;
		}
		const commit = header.slice(0, sep);
		const subject = header.slice(sep + 1);
		const files = new Set<string>();
		for (const raw of rawFiles) {
			const path = raw.replace(/^\n+/u, "");
			if (path !== "" && mine.has(path)) {
				files.add(path);
			}
		}
		if (files.size > 0) {
			results.push({
				commit,
				subject,
				files: [...files].sort(),
			});
		}
	}
	return results;
}

/** Refusal text naming every overlapping landing after a clean rebase onto `base`. */
export function overlapRefusal(
	base: string,
	onto: string,
	overlaps: readonly OverlappingLanding[],
): string {
	const lines = overlaps.map(({ commit, subject, files }) => {
		const label = subject
			? `${commit.slice(0, 8)} ${subject}`
			: commit.slice(0, 8);
		return `  ${label} (${files.join(", ")})`;
	});
	return [
		`rebased onto ${base} (${onto.slice(0, 8)}), which landed changes to files this task also changed:`,
		...lines,
		"",
		`The branch is now rebased onto ${base}. Review how these changes interact with yours,`,
		"rerun your scoped checks, and run `splates merge` again. No merge attempt was spent.",
	].join("\n");
}
