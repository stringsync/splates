import { parseTimeline } from "./report-body";

/** One thing a Ready to merge card says it built: `- **Lead.** Body. ![alt](src)`. */
export interface Change {
	/** Its bold lead, or "" for a bullet with none. */
	lead: string;
	/** What follows the lead, its picture taken out. */
	body: string;
	/** The first picture the bullet holds, which the card draws beside it; null when none. */
	picture: { src: string; alt: string } | null;
}

/** The line a card's list of changes opens with. */
const LABEL = /^\*\*Changes:\*\*[ \t]*$/i;
const FENCE = /^[ \t]*(```|~~~)/;
const BULLET = /^[-*][ \t]+/;
/** A markdown image: its alt, then its address bare or in angle brackets. */
const IMAGE = /!\[([^\]]*)\]\(\s*(<[^>]*>|[^)\s]+)[^)]*\)/;

/**
 * The changes a review's `details` list under `**Changes:**`, in order;
 * none when it has no such list, as older cards do.
 */
export function changesOf(details: string): Change[] {
	const lines = details.split("\n");
	let fenced = false;
	let start = -1;
	for (const [at, line] of lines.entries()) {
		if (FENCE.test(line)) {
			fenced = !fenced;
		} else if (!fenced && LABEL.test(line.trim())) {
			start = at + 1;
			break;
		}
	}
	if (start === -1) {
		return [];
	}
	// The list runs through its bullets and the lines indented under them, up
	// to the first line at the margin that is neither.
	const list: string[] = [];
	for (const line of lines.slice(start)) {
		const blank = line.trim() === "";
		if (!blank && !BULLET.test(line) && !/^[ \t]/.test(line)) {
			break;
		}
		list.push(line);
	}
	return parseTimeline(list.join("\n")).map((item) => {
		const text = item.body;
		const image = IMAGE.exec(text);
		return {
			lead: item.lead,
			body: (image === null ? text : text.replace(image[0], ""))
				.replace(/[ \t]+\n/g, "\n")
				.replace(/\s+$/, "")
				.trim(),
			picture:
				image === null
					? null
					: {
							src: (image[2] ?? "").replace(/^<|>$/g, "").trim(),
							alt: image[1] ?? "",
						},
		};
	});
}
