/** Words, utterances and the timeline they make; none of it touches a file or the network. */

/** A silence this long, in seconds, ends an utterance. */
export const PAUSE_SECONDS = 0.8;
/** The most audio whisper-1 takes in one request. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** A chunk is cut to this share of the limit, so a bitrate wobble never tips it over. */
const CHUNK_SHARE = 0.8;

export interface Word {
	word: string;
	/** Seconds from the start of the recording. */
	start: number;
	end: number;
}

export interface Utterance {
	start: number;
	end: number;
	text: string;
	words: Word[];
}

export interface Transcript {
	version: 1;
	model: "whisper-1";
	/** The names given to whisper as its prompt. */
	prompt: string;
	/** When video time 0 was, in wall-clock ms. */
	startedAt: number;
	text: string;
	words: Word[];
	utterances: Utterance[];
}

export interface Chunk {
	start: number;
	length: number;
}

/** Where to cut audio of `bytes` and `duration` seconds so no chunk is over the upload limit. One chunk when it fits. */
export function planChunks(
	duration: number,
	bytes: number,
	limit = MAX_UPLOAD_BYTES,
): Chunk[] {
	if (bytes <= limit || duration <= 0) {
		return [{ start: 0, length: duration }];
	}
	const count = Math.ceil(bytes / (limit * CHUNK_SHARE));
	const length = duration / count;
	return Array.from({ length: count }, (_, i) => ({
		start: i * length,
		length: i === count - 1 ? duration - i * length : length,
	}));
}

/** The words of one chunk's response, moved to where that chunk sits in the recording. */
export function shiftWords(words: Word[], offset: number): Word[] {
	return words.map((item) => ({
		word: item.word,
		start: item.start + offset,
		end: item.end + offset,
	}));
}

/** Splits words into utterances wherever the gap between two is a pause. */
export function utterances(words: Word[], pause = PAUSE_SECONDS): Utterance[] {
	const out: Utterance[] = [];
	let current: Word[] = [];
	const flush = () => {
		const first = current[0];
		const last = current.at(-1);
		if (first && last) {
			out.push({
				start: first.start,
				end: last.end,
				text: current
					.map((item) => item.word.trim())
					.join(" ")
					.trim(),
				words: current,
			});
		}
		current = [];
	};
	for (const word of words) {
		const last = current.at(-1);
		if (last && word.start - last.end >= pause) {
			flush();
		}
		current.push(word);
	}
	flush();
	return out;
}

export function clock(seconds: number): string {
	const total = Math.max(0, seconds);
	const minutes = Math.floor(total / 60);
	const rest = total - minutes * 60;
	return `${String(minutes).padStart(2, "0")}:${rest.toFixed(1).padStart(4, "0")}`;
}

/** What kind of thing a structured timeline entry is. */
export type TimelineEntryKind =
	| "said"
	| "remark"
	| "route"
	| "pointer"
	| "snapshot"
	| "console"
	| "network"
	| "server";

/** One row of a session's structured timeline, in video seconds. */
export interface TimelineEntry {
	/** Seconds from the start of the recording. */
	at: number;
	kind: TimelineEntryKind;
	text: string;
	/** Who wrote a remark: the person in the panel (`typed remark:`) or an agent (`remark:`). */
	by?: "person" | "agent";
	/** Where it came from, such as a log file name. */
	source?: string;
	error: boolean;
}

/** A line of `timeline.md` that is not narration: where in a log to look, at what video time. */
export interface Pointer {
	/** Seconds into the video. */
	at: number;
	text: string;
	/** What the line opens with; "see" when a pointer into a file. */
	label?: string;
}

/** How wide a window of log lines one pointer covers, in seconds. */
const WINDOW = 10;

/**
 * Pointers into a log file, one per window of lines: the lines' numbers and
 * how many were errors, never the lines themselves. Lines open with the ISO
 * time Chrome stamped them with, and lines before the recording are left out.
 */
export function logPointers(
	file: string,
	text: string,
	startedAt: number,
): Pointer[] {
	const windows = new Map<
		number,
		{ first: number; last: number; count: number; errors: number }
	>();
	text.split("\n").forEach((line, index) => {
		const match = /^(\S+)\s+(\w+)/.exec(line);
		const when = match ? Date.parse(match[1] as string) : Number.NaN;
		if (Number.isNaN(when) || when < startedAt) {
			return;
		}
		const key = Math.floor((when - startedAt) / 1000 / WINDOW);
		const win = windows.get(key) ?? {
			first: index + 1,
			last: index + 1,
			count: 0,
			errors: 0,
		};
		win.first = Math.min(win.first, index + 1);
		win.last = Math.max(win.last, index + 1);
		win.count++;
		if (/^(ERROR|EXCEPTION)\b/.test(match?.[2]?.toUpperCase() ?? "")) {
			win.errors++;
		}
		windows.set(key, win);
	});
	return [...windows.entries()]
		.sort(([left], [right]) => left - right)
		.map(([key, win]) => {
			const lines =
				win.first === win.last ? `${win.first}` : `${win.first}-${win.last}`;
			const errors = win.errors > 0 ? `, ${win.errors} errors` : "";
			return {
				at: key * WINDOW,
				text: `${file} lines ${lines} (${win.count} lines${errors}) in ${clock(key * WINDOW)}-${clock((key + 1) * WINDOW)}`,
			};
		});
}

interface EventTarget {
	component?: string;
	selector?: string;
	text?: string;
}

export function target(item: EventTarget): string {
	const parts = [
		item.component ? `<${item.component}>` : "",
		item.text ? `"${item.text}"` : "",
		item.selector ? `(${item.selector})` : "",
	].filter(Boolean);
	return parts.join(" ") || "an unnamed element";
}

/** The `events.jsonl` lines the timeline mentions; the rest of the pointer samples stay in the file. */
interface TimelineEvent extends EventTarget {
	at: number;
	type: string;
	url?: string;
	still?: string;
	structure?: string;
	trigger?: string;
	sourceAt?: number;
	shape?: "arrow" | "box";
	area?: number[];
	elements?: EventTarget[];
	label?: string;
	by?: "agent" | "person";
}

/** Structured entries for the clicks, typing, routes, highlights, remarks, snapshots and pauses in `events.jsonl`. */
export function eventTimelineEntries(
	text: string,
	startedAt: number,
): TimelineEntry[] {
	const out: TimelineEntry[] = [];
	let lastPause = "";
	for (const line of text.split("\n")) {
		if (!line.trim()) {
			continue;
		}
		let event: TimelineEvent;
		try {
			event = JSON.parse(line) as TimelineEvent;
		} catch {
			continue;
		}
		if (event.at < startedAt) {
			continue;
		}
		const at = (event.at - startedAt) / 1000;
		const still = event.still ? ` -> ${event.still}` : "";
		switch (event.type) {
			case "snapshot":
				out.push({
					at,
					kind: "snapshot",
					text: `page structure (${event.trigger ?? "capture"}) -> ${event.structure}${still}${event.sourceAt === undefined ? "" : `; triggered at ${clock((event.sourceAt - startedAt) / 1000)}`}`,
					error: false,
				});
				break;
			case "click":
				out.push({
					at,
					kind: "pointer",
					text: `click on ${target(event)}${still}`,
					error: false,
				});
				break;
			case "mark":
				out.push({
					at,
					kind: "remark",
					by: event.by === "person" ? "person" : "agent",
					text: `${event.label ?? ""}${still}`,
					error: false,
				});
				break;
			case "type":
				out.push({
					at,
					kind: "pointer",
					text: `typed in ${target(event)}`,
					error: false,
				});
				break;
			case "route":
				out.push({
					at,
					kind: "route",
					text: event.url ?? "",
					error: false,
				});
				break;
			case "highlight": {
				const [left, top, width, height] = event.area ?? [];
				const over = (event.elements ?? []).map(target).join(", ");
				const verb =
					event.shape === "arrow"
						? "pointed arrow"
						: event.shape === "box"
							? "boxed"
							: "highlighted";
				const prep = event.shape === "arrow" ? "at" : "over";
				out.push({
					at,
					kind: "pointer",
					text: `${verb} ${width}x${height} at ${left},${top}${over ? ` ${prep} ${over}` : ""}${still}`,
					error: false,
				});
				break;
			}
			case "paused": {
				const what = target(event);
				if (what !== lastPause) {
					out.push({
						at,
						kind: "pointer",
						text: `paused over ${what}`,
						error: false,
					});
				}
				lastPause = what;
				break;
			}
		}
	}
	return out;
}

/** Pointers for the clicks, typing, routes, highlights and pauses in the text of an `events.jsonl`. */
export function eventPointers(text: string, startedAt: number): Pointer[] {
	return eventTimelineEntries(text, startedAt).map((entry) => {
		switch (entry.kind) {
			case "snapshot":
				return { at: entry.at, label: "see", text: entry.text };
			case "remark":
				return {
					at: entry.at,
					label: entry.by === "person" ? "typed remark:" : "remark:",
					text: entry.text,
				};
			case "route":
				return {
					at: entry.at,
					label: "pointer",
					text: `route changed to ${entry.text}`,
				};
			default:
				return { at: entry.at, label: "pointer", text: entry.text };
		}
	});
}

const TIMELINE_LINE = /^- (\d+):(\d+(?:\.\d+)?) (.*)$/;
const LOG_LINE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s+(\w+)\s+(.*)$/;

/** Parses structured entries from `timeline.md`, preserving narration, remarks, typed remarks, routes, pointers, and snapshots. */
export function parseTimelineEntries(text: string): TimelineEntry[] {
	const out: TimelineEntry[] = [];
	for (const line of text.split("\n")) {
		const match = TIMELINE_LINE.exec(line);
		if (match === null) {
			continue;
		}
		const at = Number(match[1]) * 60 + Number(match[2]);
		const rest = match[3] ?? "";
		if (rest.startsWith("narration: ")) {
			out.push({
				at,
				kind: "said",
				text: rest.slice("narration: ".length),
				error: false,
			});
		} else if (rest.startsWith("typed remark: ")) {
			out.push({
				at,
				kind: "remark",
				by: "person",
				text: rest.slice("typed remark: ".length),
				error: false,
			});
		} else if (rest.startsWith("remark: ")) {
			out.push({
				at,
				kind: "remark",
				by: "agent",
				text: rest.slice("remark: ".length),
				error: false,
			});
		} else if (rest.startsWith("pointer route changed to ")) {
			out.push({
				at,
				kind: "route",
				text: rest.slice("pointer route changed to ".length),
				error: false,
			});
		} else if (rest.startsWith("pointer ")) {
			out.push({
				at,
				kind: "pointer",
				text: rest.slice("pointer ".length),
				error: false,
			});
		} else if (rest.startsWith("see page structure ")) {
			out.push({
				at,
				kind: "snapshot",
				text: rest.slice("see ".length),
				error: false,
			});
		}
	}
	return out;
}

/** The lines of a log file as structured timeline entries; `startedAt` is wall-clock ms of video time zero. */
export function logTimelineEntries(
	file: string,
	text: string,
	startedAt: number,
): TimelineEntry[] {
	const kind: TimelineEntryKind = file.includes("console")
		? "console"
		: file.includes("network")
			? "network"
			: "server";
	const out: TimelineEntry[] = [];
	for (const line of text.split("\n")) {
		const match = LOG_LINE.exec(line);
		if (match === null) {
			continue;
		}
		const at = (Date.parse(match[1] ?? "") - startedAt) / 1000;
		if (Number.isNaN(at) || at < 0) {
			continue;
		}
		out.push({
			at,
			kind,
			text: match[3] ?? "",
			source: file,
			error: /^(ERROR|EXCEPTION|FATAL)\b/i.test(match[2] ?? ""),
		});
	}
	return out;
}

/** Every timeline entry in video time, a stable sort so same-instant rows keep their order. */
export function mergeTimelineEntries(
	...lists: TimelineEntry[][]
): TimelineEntry[] {
	return lists.flat().sort((left, right) => left.at - right.at);
}

export interface TimelineOptions {
	micOff?: boolean;
	noMic?: boolean;
	noKey?: boolean;
}

/** Renders `timeline.md`: the narration and pointers to the logs, merged in video time. */
export function renderTimeline(
	transcript: Transcript,
	pointers: Pointer[] = [],
	opts: TimelineOptions = {},
): string {
	const { micOff = false, noMic = false, noKey = false } = opts;
	const lines = [
		"# Timeline",
		"",
		"Video time, mm:ss.s from the start of the recording.",
		"",
	];
	const entries = [
		...transcript.utterances.map((line) => ({
			at: line.start,
			text: `narration: ${line.text}`,
		})),
		...pointers.map((pointer) => ({
			at: pointer.at,
			text: `${pointer.label ?? "see"} ${pointer.text}`,
		})),
	].sort((left, right) => left.at - right.at);
	for (const entry of entries) {
		lines.push(`- ${clock(entry.at)} ${entry.text}`);
	}
	if (noMic) {
		lines.push(
			"_Recorded with --no-mic: no audio, so the remarks above narrate it._",
		);
	} else if (micOff) {
		lines.push(
			"_The mic was off: no audio was recorded, so there is no narration._",
		);
	} else if (noKey) {
		lines.push(
			"_No transcript: OPENAI_API_KEY is not set. Audio is saved in the recording; set the key and run `rec transcribe <dir>` to add narration._",
		);
	} else if (transcript.utterances.length === 0) {
		lines.push("_No speech was heard._");
	}
	return `${lines.join("\n")}\n`;
}

/** The prompt that primes whisper with the project's names as a plain glossary, without instructional text whisper might echo. */
export function namesPrompt(names: string[]): string {
	const seen = new Set<string>();
	const clean: string[] = [];
	for (const raw of names) {
		const name = raw.trim();
		if (!name) {
			continue;
		}
		const key = name.toLowerCase();
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		clean.push(name);
	}
	return clean.join(", ");
}

const MAX_REPEAT_PHRASE = 15;
const MIN_PREFIX_MATCH_LENGTH = 4;

function normalizeToken(raw: string): string {
	return raw.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function tokenize(text: string): string[] {
	return text.split(/\s+/).map(normalizeToken).filter(Boolean);
}

function matchesPromptToken(token: string, promptTokens: string[]): boolean {
	return promptTokens.some(
		(promptToken) =>
			token === promptToken ||
			(promptToken.length >= MIN_PREFIX_MATCH_LENGTH &&
				token.startsWith(promptToken)) ||
			(token.length >= MIN_PREFIX_MATCH_LENGTH &&
				promptToken.startsWith(token)),
	);
}

function sliceEquals(
	tokens: string[],
	left: number,
	right: number,
	length: number,
): boolean {
	for (let offset = 0; offset < length; offset++) {
		if (tokens[left + offset] !== tokens[right + offset]) {
			return false;
		}
	}
	return true;
}

/**
 * Reports whether a prompted whisper chunk looks like a prompt-echo or
 * repetition-loop hallucination, so the caller can retry that chunk without a prompt.
 */
export function isPromptHallucination(words: Word[], prompt: string): boolean {
	const promptTokens = tokenize(prompt);
	if (promptTokens.length === 0 || words.length === 0) {
		return false;
	}
	const tokens = words.map((item) => normalizeToken(item.word)).filter(Boolean);
	if (tokens.length === 0) {
		return false;
	}
	if (promptTokens.length >= 2 && tokens.length >= promptTokens.length) {
		if (promptTokens.every((token, index) => tokens[index] === token)) {
			return true;
		}
		let exactHits = 0;
		for (let i = 0; i <= tokens.length - promptTokens.length; i++) {
			if (promptTokens.every((token, offset) => tokens[i + offset] === token)) {
				exactHits++;
				if (exactHits >= 2) {
					return true;
				}
				i += promptTokens.length - 1;
			}
		}
	}
	if (
		tokens.length <= promptTokens.length + 2 &&
		tokens.every((token) => matchesPromptToken(token, promptTokens))
	) {
		return true;
	}
	// Single prompt-matching token repeated 4+ times consecutively (e.g. "mono mono mono mono").
	let run = 1;
	for (let i = 1; i < tokens.length; i++) {
		if (tokens[i] === tokens[i - 1]) {
			run++;
			if (run >= 4 && matchesPromptToken(tokens[i] as string, promptTokens)) {
				return true;
			}
		} else {
			run = 1;
		}
	}
	// Multi-word consecutive repetition loop (3+ repeats of any 2..15-word phrase, or 2+ repeats of a 3+-word prompt-matching phrase).
	const maxLen = Math.min(MAX_REPEAT_PHRASE, Math.floor(tokens.length / 2));
	for (let len = 2; len <= maxLen; len++) {
		for (let i = 0; i <= tokens.length - len * 2; i++) {
			if (!sliceEquals(tokens, i, i + len, len)) {
				continue;
			}
			if (
				i + len * 3 <= tokens.length &&
				sliceEquals(tokens, i, i + len * 2, len)
			) {
				return true;
			}
			if (len >= 3) {
				for (let offset = 0; offset < len; offset++) {
					if (matchesPromptToken(tokens[i + offset] as string, promptTokens)) {
						return true;
					}
				}
			}
		}
	}
	return false;
}
