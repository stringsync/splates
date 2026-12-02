import { parseFrontmatterFields, splitFrontmatter } from "core/md";

/** The `version:` in a skill's frontmatter, or null when it has none. */
export function versionOf(md: string): string | null {
	// frontmatter only, so a `version:` inside a fenced example in the body is
	// not mistaken for the real one
	const front = splitFrontmatter(md);
	if (front === null) {
		return null;
	}
	const value = parseFrontmatterFields(front.raw).version;
	return value ? value : null;
}

/** `doc` with its frontmatter's `version:` line set to `version`. */
export function stampSkill(doc: string, version: string): string {
	const front = splitFrontmatter(doc);
	if (front === null) {
		throw new Error(
			'the skill has no "version:" line in its frontmatter to stamp',
		);
	}
	const lines = front.raw.split(/\r?\n/);
	const index = lines.findIndex((line) => /^version:/.test(line));
	if (index === -1) {
		throw new Error(
			'the skill has no "version:" line in its frontmatter to stamp',
		);
	}
	lines[index] = `version: ${version}`;
	return `---${front.newline}${lines.join(front.newline)}${front.newline}---${front.trailing}${front.body}`;
}
