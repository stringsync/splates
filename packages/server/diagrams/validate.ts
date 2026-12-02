import { messageOf } from "core/error";
import { D2Renderer } from "./d2-renderer";
import type { DiagramRenderer } from "./diagram-routes";

/** One fenced `d2` block found in a markdown document. */
interface D2Block {
	source: string;
	/** 1-based line number of the opening fence. */
	line: number;
	/** Enclosing `##` section heading, or null before the first one. */
	section: string | null;
}

const HEADING_H2 = /^##[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const OPEN_FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*(.*)$/;
const INDEX_PREFIX = /^index:(\d+:\d+):/;

/**
 * Turns a D2 compilation error into a concise human-readable message.
 * `@terrastruct/d2` throws JSON arrays of `{ range, errmsg }` entries; other
 * errors pass through as their message string.
 */
export function formatD2Error(error: unknown): string {
	const raw = messageOf(error).trim();
	if (raw.startsWith("[")) {
		try {
			const parsed: unknown = JSON.parse(raw);
			if (Array.isArray(parsed) && parsed.length > 0) {
				const messages = parsed.flatMap((entry) => {
					if (
						typeof entry === "object" &&
						entry !== null &&
						"errmsg" in entry &&
						typeof entry.errmsg === "string"
					) {
						const text = entry.errmsg.trim().replace(INDEX_PREFIX, "line $1:");
						return text === "" ? [] : [text];
					}
					return [];
				});
				if (messages.length > 0) {
					return messages.join("\n");
				}
			}
		} catch {
			// Fall back to the raw error message when not valid JSON.
		}
	}
	return raw === "" ? "Could not compile D2 diagram" : raw;
}

/** Extracts non-empty fenced `d2` blocks from markdown, with their section and line number. */
export function d2Blocks(markdown: string): D2Block[] {
	const blocks: D2Block[] = [];
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");
	let section: string | null = null;
	let fence: {
		char: string;
		length: number;
		isD2: boolean;
		line: number;
		section: string | null;
		body: string[];
	} | null = null;

	const finish = () => {
		if (fence?.isD2) {
			const source = fence.body.join("\n").trim();
			if (source !== "") {
				blocks.push({ source, line: fence.line, section: fence.section });
			}
		}
		fence = null;
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		if (fence !== null) {
			const trimmed = line.trim();
			if (trimmed.length >= fence.length && isOnlyChar(trimmed, fence.char)) {
				finish();
			} else {
				fence.body.push(line);
			}
			continue;
		}
		const open = OPEN_FENCE.exec(line);
		if (open !== null) {
			const marker = open[1] ?? "";
			const info = (open[2] ?? "").trim();
			const char = marker[0] ?? "`";
			if (char === "`" && info.includes("`")) {
				continue;
			}
			const lang = info.split(/\s+/)[0] ?? "";
			fence = {
				char,
				length: marker.length,
				isD2: lang === "d2",
				line: i + 1,
				section,
				body: [],
			};
			continue;
		}
		const heading = HEADING_H2.exec(line);
		if (heading !== null) {
			section = (heading[1] ?? "").trim();
		}
	}
	finish();
	return blocks;
}

/**
 * Compiles every fenced `d2` block in `markdown` and returns one readable
 * problem per failing block. Returns immediately without loading D2 when
 * `markdown` has no `d2` blocks.
 */
export async function validateD2Blocks(
	markdown: string,
	renderer?: DiagramRenderer,
): Promise<string[]> {
	const blocks = d2Blocks(markdown);
	if (blocks.length === 0) {
		return [];
	}
	let own: D2Renderer | null = null;
	let active: DiagramRenderer;
	if (renderer === undefined) {
		own = new D2Renderer();
		active = own;
	} else {
		active = renderer;
	}
	const problems: string[] = [];
	try {
		for (const block of blocks) {
			try {
				await active.render(block.source, "check");
			} catch (error) {
				const where =
					block.section === null
						? `line ${block.line}`
						: `## ${block.section} (line ${block.line})`;
				const detail = formatD2Error(error).split("\n").join("; ");
				problems.push(`${where}: ${detail}`);
			}
		}
	} finally {
		own?.dispose();
	}
	return problems;
}

function isOnlyChar(text: string, char: string): boolean {
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== char) {
			return false;
		}
	}
	return text.length > 0;
}
