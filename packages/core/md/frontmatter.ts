const FRONTMATTER = /^---(\r?\n)([\s\S]*?)\r?\n---(\r?\n|$)/;

/** The parsed envelope of a markdown document's leading YAML frontmatter. */
export interface FrontmatterBlock {
	/** The line ending used inside the frontmatter (`"\n"` or `"\r\n"`). */
	newline: string;
	/** The text between the opening and closing `---` delimiters. */
	raw: string;
	/** The line ending right after the closing `---`, or `""` at EOF. */
	trailing: string;
	/** Everything in the document after the frontmatter block. */
	body: string;
	/** Lines the frontmatter block occupies, for source line numbers. */
	offset: number;
}

/**
 * Splits a markdown document's leading `---` frontmatter block from its body,
 * handling both LF and CRLF line endings. Returns null when there is none.
 */
export function splitFrontmatter(text: string): FrontmatterBlock | null {
	const match = FRONTMATTER.exec(text);
	if (!match) {
		return null;
	}
	return {
		newline: match[1] as string,
		raw: match[2] as string,
		trailing: match[3] as string,
		body: text.slice(match[0].length),
		offset: match[0].split(/\r?\n/).length - 1,
	};
}

/**
 * Parses flat `key: value` scalar fields from a frontmatter block, trimming
 * whitespace and unquoting matching single- or double-quoted values.
 */
export function parseFrontmatterFields(raw: string): Record<string, string> {
	const fields: Record<string, string> = {};
	// flat `key: value` scalars only, not YAML. Nested data belongs in the
	// body. Swap in a YAML parser if a real document ever needs more.
	for (const line of raw.split(/\r?\n/)) {
		const kv = line.match(/^(\S+):\s*(.*)$/);
		if (kv?.[1]) {
			// quoted values mean the value, as they would in YAML
			fields[kv[1]] = (kv[2] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
		}
	}
	return fields;
}
