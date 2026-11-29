/** The callout kind of a Timeline entry; `step` is an unmarked routine step. */
export type TimelineKind = "step" | "pivot" | "decision" | "caveat";

/** One entry in a terminal report's Timeline section. */
export interface TimelineItem {
	kind: TimelineKind;
	/** Bold lead phrase when the bullet opens with `**...**`, else "". */
	lead: string;
	/** Remaining description markdown, or the whole bullet when there is no bold lead. */
	body: string;
}

/** A terminal report body split into its summary, timeline items, inline Before/After, and any trailing prose. */
export interface ReportBody {
	summary: string;
	timeline: TimelineItem[];
	/** Inline `#### Before` section from the report body, when written there; else "". */
	before: string;
	/** Inline `#### After` section from the report body, when written there; else "". */
	after: string;
	/** Any other trailing sections or markdown outside Summary, Timeline, Before, and After. */
	rest: string;
}

const FENCE = /^\s*(```|~~~)/;
const FIELD = /^\*\*([A-Za-z][A-Za-z ]{0,23}):\*\*[ \t]*(.*)$/;
const HEADING = /^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const BULLET = /^[-*][ \t]+(.*)$/;
const CALLOUT =
	/^(?:\*\*(pivot|decision|caveat):?\*\*:?|(pivot|decision|caveat):)[ \t]*([\s\S]*)$/i;
const BOLD_LEAD = /^\*\*([^*]+?)\*\*(?:\s+([\s\S]*))?$/;

/**
 * Splits a terminal report's markdown body (`Merged`, `Done`, or `Removed`)
 * into its opening summary, structured Timeline entries, optional inline
 * `#### Before` / `#### After` sections, and any remaining sections.
 */
export function reportBody(text: string): ReportBody {
	const lines = text.trim().split("\n");
	if (lines.length === 1 && lines[0] === "") {
		return { summary: "", timeline: [], before: "", after: "", rest: "" };
	}

	const summaryLines: string[] = [];
	const timelineLines: string[] = [];
	const beforeLines: string[] = [];
	const afterLines: string[] = [];
	const restLines: string[] = [];

	type Bucket = "summary" | "timeline" | "before" | "after" | "rest";
	let bucket: Bucket = "summary";
	let fenced = false;

	for (const line of lines) {
		if (FENCE.test(line)) {
			fenced = !fenced;
			target(bucket).push(line);
			continue;
		}
		if (!fenced) {
			const field = FIELD.exec(line);
			if (field !== null) {
				const label = (field[1] ?? "").trim().toLowerCase();
				const inline = (field[2] ?? "").trim();
				if (label === "summary") {
					bucket = "summary";
					if (inline !== "") {
						summaryLines.push(inline);
					}
					continue;
				}
				if (label === "timeline") {
					bucket = "timeline";
					if (inline !== "") {
						timelineLines.push(inline);
					}
					continue;
				}
			}
			const heading = HEADING.exec(line);
			if (heading !== null) {
				const title = (heading[1] ?? "").trim().toLowerCase();
				if (title === "summary") {
					bucket = "summary";
					continue;
				}
				if (title === "timeline") {
					bucket = "timeline";
					continue;
				}
				if (title === "before") {
					bucket = "before";
					continue;
				}
				if (title === "after") {
					bucket = "after";
					continue;
				}
				bucket = "rest";
				restLines.push(line);
				continue;
			}
		}
		target(bucket).push(line);
	}

	function target(name: Bucket): string[] {
		switch (name) {
			case "summary":
				return summaryLines;
			case "timeline":
				return timelineLines;
			case "before":
				return beforeLines;
			case "after":
				return afterLines;
			case "rest":
				return restLines;
		}
	}

	const timeline = parseTimeline(timelineLines.join("\n"));
	return {
		summary: summaryLines.join("\n").trim(),
		timeline,
		before: beforeLines.join("\n").trim(),
		after: afterLines.join("\n").trim(),
		rest: restLines.join("\n").trim(),
	};
}

/** Parses a markdown bullet list (e.g. from `**Timeline:**` or `## Timeline`) into structured timeline items. */
export function parseTimeline(text: string): TimelineItem[] {
	const raw: string[] = [];
	let fenced = false;
	for (const line of text.trim().split("\n")) {
		if (FENCE.test(line)) {
			fenced = !fenced;
		}
		const bullet = fenced ? null : BULLET.exec(line);
		if (bullet !== null) {
			raw.push((bullet[1] ?? "").trim());
		} else if (raw.length > 0 && line.trim() !== "") {
			const last = raw.length - 1;
			raw[last] = `${raw[last]}\n${line.trim()}`;
		}
	}
	return raw.filter((each) => each !== "").map(parseItem);
}

function parseItem(raw: string): TimelineItem {
	let kind: TimelineKind = "step";
	let rest = raw.trim();

	const callout = CALLOUT.exec(rest);
	if (callout !== null) {
		const matched = (callout[1] ?? callout[2] ?? "").toLowerCase();
		if (matched === "pivot" || matched === "decision" || matched === "caveat") {
			kind = matched;
		}
		rest = (callout[3] ?? "").trim();
	}

	const bold = BOLD_LEAD.exec(rest);
	if (bold !== null) {
		return {
			kind,
			lead: (bold[1] ?? "").trim(),
			body: (bold[2] ?? "").trim(),
		};
	}

	return { kind, lead: "", body: rest };
}
