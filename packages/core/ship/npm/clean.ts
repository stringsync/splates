/**
 * Strips standalone `// vet-ignore` and `// vet-ignore-file` comments (including
 * wrapped continuation lines) from a JS/TS source file for public mirrors,
 * keeping adjacent license headers and Biome-compatible spacing intact.
 */
export function stripVetIgnores(source: string): string {
	if (!source.includes("vet-ignore")) {
		return source;
	}
	const lines = source.split("\n");
	const out: string[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i] as string;
		const match = VET_IGNORE.exec(line);
		if (!match) {
			out.push(line);
			i++;
			continue;
		}
		const indent = match[1] as string;
		const atTop = out.length === 0;
		let prev = line.trimEnd();
		i++;
		while (i < lines.length && !SENTENCE_END.test(prev)) {
			const next = lines[i] as string;
			if (!isContinuationComment(next, indent)) {
				break;
			}
			prev = next.trimEnd();
			i++;
		}
		if (atTop) {
			while (i < lines.length && (lines[i] as string).trim() === "") {
				i++;
			}
		} else if (
			out.length > 0 &&
			(out[out.length - 1] as string).trim() === ""
		) {
			while (i < lines.length && (lines[i] as string).trim() === "") {
				i++;
			}
		}
	}
	return out.join("\n");
}

/**
 * Removes the monorepo-only `paths:` key from YAML frontmatter of a mirrored
 * `SKILL.md` file so external agents can activate the skill outside mono.
 */
export function stripSkillPaths(markdown: string): string {
	const match = FRONTMATTER.exec(markdown);
	if (!match) {
		return markdown;
	}
	const newline = match[1] as string;
	const frontmatter = match[2] as string;
	const trailing = match[3] as string;
	const rest = markdown.slice(match[0].length);
	const lines = frontmatter.split(/\r?\n/);
	const kept: string[] = [];
	let skipping = false;
	for (const line of lines) {
		if (skipping) {
			if (line === "" || /^[ \t]/.test(line) || /^-/.test(line)) {
				continue;
			}
			skipping = false;
		}
		if (/^paths\s*:/.test(line)) {
			skipping = true;
			continue;
		}
		kept.push(line);
	}
	if (kept.length === lines.length) {
		return markdown;
	}
	return `---${newline}${kept.join(newline)}${newline}---${trailing}${rest}`;
}

/**
 * Builds a clean, deduplicated `.gitignore` for a public mirror from mono's
 * root `.gitignore` and the project's own `.gitignore`, dropping monorepo-only
 * tooling comments and entries.
 */
export function cleanGitignore(rootText: string, ownText?: string): string {
	const seen = new Set<string>();
	const paragraphs: string[] = [];
	for (const source of [rootText, ownText]) {
		if (!source) {
			continue;
		}
		for (const block of source.split(/\r?\n\s*\r?\n/)) {
			const kept: string[] = [];
			let pendingComments: string[] = [];
			for (const raw of block.split(/\r?\n/)) {
				const line = raw.trimEnd();
				if (line.trim() === "") {
					continue;
				}
				if (line.trimStart().startsWith("#")) {
					if (!MONO_IGNORE_COMMENT.test(line)) {
						pendingComments.push(line);
					}
					continue;
				}
				const trimmed = line.trim();
				if (MONO_IGNORE_ENTRY.test(trimmed)) {
					pendingComments = [];
					continue;
				}
				const key = trimmed.replace(/\/+$/, "");
				if (seen.has(key)) {
					pendingComments = [];
					continue;
				}
				seen.add(key);
				if (pendingComments.length > 0) {
					kept.push(...pendingComments);
					pendingComments = [];
				}
				kept.push(line);
			}
			if (kept.length > 0) {
				paragraphs.push(kept.join("\n"));
			}
		}
	}
	return paragraphs.length > 0 ? `${paragraphs.join("\n\n")}\n` : "";
}

function isContinuationComment(line: string, indent: string): boolean {
	if (!line.startsWith(`${indent}//`) || line.startsWith(`${indent}///`)) {
		return false;
	}
	if (EMPTY_COMMENT.test(line) || NON_CONTINUATION_COMMENT.test(line)) {
		return false;
	}
	return true;
}

const VET_IGNORE = /^([ \t]*)\/\/\s*vet-ignore(?:-file)?\b/;
const SENTENCE_END = /[.!?]$/;
const EMPTY_COMMENT = /^\s*\/\/\s*$/;
const NON_CONTINUATION_COMMENT =
	/^\s*\/\/\s*(?:vet-ignore(?:-file)?\b|biome-ignore\b|eslint-disable\b|@?ts-|SPDX-License-Identifier:|Copyright\b)/i;

const FRONTMATTER = /^---(\r?\n)([\s\S]*?)\r?\n---(\r?\n|$)/;

const MONO_IGNORE_COMMENT =
	/\b(?:splates|arbor|wiz|jev)\b|release under way|agent's browser|agent scratch/i;

const MONO_IGNORE_ENTRY =
	/^(?:\/?RELEASE(?:\.\*)?|ARBOR\.md|SPLATES\.md|\.arbor-shots\/?|\.splates-shots\/?|\.playwright-mcp\/?|\.wiz(?:\/.*)?|splates\/.*)$/;
