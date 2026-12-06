import type { Fs } from "core/system";
import type { CommandLog } from "./command-logs";
import type { Moment } from "./moment-types";
import { parseMomentsFile } from "./moments-files";
import type { Manifest, Processing } from "./session-folder";
import { SessionNames, sessionName } from "./session-names";
import {
	SESSION_STORE_LIMIT,
	SESSION_STORE_POLICY,
	type SessionStoreOptions,
} from "./session-store";
import { MOMENTS_JSONL } from "./signal-detector";
import {
	eventTimelineEntries,
	logTimelineEntries,
	mergeTimelineEntries,
	parseTimelineEntries,
	type TimelineEntry,
	type Transcript,
} from "./timeline";

/** Reads and manages the sessions in rec's store; nothing here touches a recording in progress. */
export class SessionLibrary {
	private readonly limit: number;

	constructor(
		private readonly fs: Fs,
		readonly root: string,
		private readonly home: string,
		opts: SessionStoreOptions = {},
	) {
		this.limit = opts.limit ?? SESSION_STORE_LIMIT;
	}

	private async entries(): Promise<Entry[]> {
		const out: Entry[] = [];
		for (const folder of await this.fs
			.readdir(this.root)
			.catch(() => [] as string[])) {
			try {
				const manifest = JSON.parse(
					await this.fs.read(`${this.root}/${folder}/manifest.json`),
				) as Manifest;
				if (Number.isFinite(manifest.startedAt)) {
					out.push({ folder, manifest });
				}
			} catch {
				// A recording in progress or a stray folder is not a session yet.
			}
		}
		return out.sort(
			(left, right) => right.manifest.startedAt - left.manifest.startedAt,
		);
	}

	private async find(name: string): Promise<Entry> {
		const entries = await this.entries();
		const found =
			entries.find((entry) => entry.manifest.name === name) ??
			entries.find((entry) => entry.folder === name);
		if (!found) {
			throw new Error(`No session named ${name}: see \`rec sessions list\``);
		}
		return found;
	}

	private async bytes(path: string): Promise<number> {
		if (await this.fs.isSymlink(path)) {
			return 0;
		}
		const stat = await this.fs.stat(path);
		if (!stat.isDirectory()) {
			return stat.size;
		}
		let size = 0;
		for (const entry of await this.fs.readdir(path)) {
			size += await this.bytes(`${path}/${entry}`);
		}
		return size;
	}

	private async moments(dir: string): Promise<Moment[]> {
		const text = await this.fs.read(`${dir}/${MOMENTS_JSONL}`).catch(() => "");
		return parseMomentsFile(text).moments.sort(
			(left, right) => left.rank - right.rank,
		);
	}

	private async transcript(dir: string): Promise<Transcript | undefined> {
		try {
			return JSON.parse(await this.fs.read(`${dir}/transcript.json`));
		} catch {
			return undefined;
		}
	}

	private async summarize(entry: Entry): Promise<SessionSummary> {
		const dir = `${this.root}/${entry.folder}`;
		const moments = await this.moments(dir);
		const first = (await this.transcript(dir))?.utterances[0]?.text;
		const topSaid = moments.find((moment) => moment.said)?.said ?? first;
		return {
			name: entry.manifest.name ?? entry.folder,
			folder: dir,
			startedAt: entry.manifest.startedAt,
			length: Math.max(
				0,
				(entry.manifest.stoppedAt - entry.manifest.startedAt) / 1000,
			),
			size: await this.bytes(dir),
			moments: moments.length,
			...(topSaid ? { topSaid } : {}),
			...(entry.manifest.processing
				? { processing: entry.manifest.processing }
				: {}),
		};
	}

	/** Sessions newest first, with the store's total size, limit, and retention policy. */
	async list(): Promise<{
		sessions: SessionSummary[];
		totalSize: number;
		limit: number;
		policy: string;
	}> {
		const sessions = await Promise.all(
			(await this.entries()).map((entry) => this.summarize(entry)),
		);
		return {
			sessions,
			totalSize: sessions.reduce((sum, session) => sum + session.size, 0),
			limit: this.limit,
			policy: SESSION_STORE_POLICY,
		};
	}

	private async video(
		dir: string,
		manifest: Manifest,
	): Promise<SessionVideo | undefined> {
		const candidates = [
			...new Set(
				[manifest.files.recording, "recording.webm", "recording.mp4"].filter(
					(file): file is string => Boolean(file),
				),
			),
		];
		for (const file of candidates) {
			const path = `${dir}/${file}`;
			if (await this.fs.exists(path)) {
				return {
					path,
					mimeType:
						manifest.video?.mimeType ??
						(file.endsWith(".mp4") ? "video/mp4" : "video/webm"),
					...(manifest.video?.width === undefined
						? {}
						: { width: manifest.video.width }),
					...(manifest.video?.height === undefined
						? {}
						: { height: manifest.video.height }),
				};
			}
		}
		return undefined;
	}

	async show(name: string): Promise<SessionDetail> {
		const entry = await this.find(name);
		const dir = `${this.root}/${entry.folder}`;
		const files = entry.manifest.files;
		const stills = (
			await this.fs
				.readdir(`${dir}/${files.frames ?? "frames"}`)
				.catch(() => [] as string[])
		)
			.sort()
			.map((still) => `${dir}/${files.frames ?? "frames"}/${still}`);
		const logs = Object.entries(files)
			.filter(
				([key, file]) =>
					key !== "frames" &&
					(file.startsWith("logs/") ||
						file.endsWith(".log") ||
						key === "console" ||
						key === "network"),
			)
			.map(([, file]) => `${dir}/${file}`);
		const timelinePath = files.timeline
			? `${dir}/${files.timeline}`
			: undefined;
		const [
			summary,
			momentList,
			transcript,
			eventsText,
			timelineText,
			video,
			logEntryLists,
		] = await Promise.all([
			this.summarize(entry),
			this.moments(dir),
			this.transcript(dir),
			this.fs
				.read(`${dir}/${files.events ?? "events.jsonl"}`)
				.catch(() => undefined),
			timelinePath
				? this.fs.read(timelinePath).catch(() => undefined)
				: Promise.resolve(undefined),
			this.video(dir, entry.manifest),
			Promise.all(
				logs.map(async (path) =>
					logTimelineEntries(
						path.split("/").pop() ?? path,
						await this.fs.read(path).catch(() => ""),
						entry.manifest.startedAt,
					),
				),
			),
		]);
		const saidEntries: TimelineEntry[] = (transcript?.utterances ?? []).map(
			(line) => ({
				at: line.start,
				kind: "said",
				text: line.text,
				error: false,
			}),
		);
		const eventEntries =
			eventsText !== undefined
				? eventTimelineEntries(eventsText, entry.manifest.startedAt)
				: timelineText !== undefined
					? parseTimelineEntries(timelineText).filter(
							(item) => transcript === undefined || item.kind !== "said",
						)
					: [];
		const entries = mergeTimelineEntries(
			saidEntries,
			eventEntries,
			...logEntryLists,
		);
		const commandLogs = entry.manifest.commandLogs;
		return {
			...summary,
			momentList,
			...(timelinePath ? { timeline: timelinePath } : {}),
			...(timelineText !== undefined ? { timelineText } : {}),
			entries,
			stills,
			logs,
			...(commandLogs && commandLogs.length > 0 ? { commandLogs } : {}),
			...(video ? { video } : {}),
		};
	}

	/** The sessions a new `rec record` should finish: saved, but with no transcript and moments yet. Oldest first. */
	async unprocessed(): Promise<{ dir: string; name: string }[]> {
		const out: { dir: string; name: string }[] = [];
		for (const entry of (await this.entries()).reverse()) {
			const dir = `${this.root}/${entry.folder}`;
			const { processing, files } = entry.manifest;
			const cutOff =
				processing === undefined &&
				files.timeline === undefined &&
				(await this.fs.exists(`${dir}/.audio`)); // cut off by a rec from before the pending mark
			if (processing?.status === "pending" || cutOff) {
				out.push({ dir, name: entry.manifest.name ?? entry.folder });
			}
		}
		return out;
	}

	/** The session's folder, for an agent to read. */
	async path(name: string): Promise<string> {
		return `${this.root}/${(await this.find(name)).folder}`;
	}

	/** Gives a session a new display name; the folder stays. */
	async rename(from: string, to: string): Promise<void> {
		sessionName.parse(to);
		const entry = await this.find(from);
		const used = await new SessionNames(this.fs).available(
			this.home,
			this.home.replace(/\/\.rec$/, ""),
		);
		if (used.has(to)) {
			throw new Error(`Session name ${to} is already in use; choose another`);
		}
		entry.manifest.name = to;
		await this.fs.write(
			`${this.root}/${entry.folder}/manifest.json`,
			`${JSON.stringify(entry.manifest, null, 2)}\n`,
		);
	}

	/** Deletes a saved session and its folder; a recording still in progress cannot be deleted. */
	async delete(name: string): Promise<void> {
		const entry = await this.find(name);
		await this.fs.rm(`${this.root}/${entry.folder}`, { recursive: true });
	}

	/** Sessions whose name or spoken lines hold the query, ignoring case. */
	async search(query: string): Promise<SessionMatch[]> {
		const needle = query.trim().toLowerCase();
		const out: SessionMatch[] = [];
		if (needle === "") {
			return out;
		}
		for (const entry of await this.entries()) {
			const name = entry.manifest.name ?? entry.folder;
			if (
				name.toLowerCase().includes(needle) ||
				entry.folder.toLowerCase().includes(needle)
			) {
				out.push({ name, in: "name", snippet: name });
				continue;
			}
			const dir = `${this.root}/${entry.folder}`;
			const said = (await this.transcript(dir))?.utterances.find((line) =>
				line.text.toLowerCase().includes(needle),
			);
			if (said) {
				out.push({ name, in: "said", snippet: said.text });
			}
		}
		return out;
	}
}

/** What `rec sessions list` says of one session. */
export interface SessionSummary {
	name: string;
	folder: string;
	startedAt: number;
	/** Seconds of recording. */
	length: number;
	/** Bytes on disk. */
	size: number;
	moments: number;
	/** What was said at the top-ranked moment, else the first thing said. */
	topSaid?: string;
	/** Present while the transcript and moments are still to come, or failed. */
	processing?: Processing;
}

/** The recording video file and its metadata, when present on disk. */
export interface SessionVideo {
	path: string;
	mimeType: string;
	width?: number;
	height?: number;
}

/** `rec sessions show`: the summary with what an agent or integration reads. */
export interface SessionDetail extends SessionSummary {
	momentList: Moment[];
	/** The timeline file path, when the session has one. */
	timeline?: string;
	/** The timeline file's contents, when the session has one. */
	timelineText?: string;
	/** Structured timeline entries (narration, remarks, routes, pointers, snapshots, and logs) in video time. */
	entries: TimelineEntry[];
	stills: string[];
	logs: string[];
	/** Each `--logs` command source as recorded in the manifest, when the session had any. */
	commandLogs?: CommandLog[];
	/** The recording file and its dimensions/MIME type, when present on disk. */
	video?: SessionVideo;
}

export interface SessionMatch {
	name: string;
	/** Where the query was found: the name or a spoken line. */
	in: "name" | "said";
	snippet: string;
}

interface Entry {
	folder: string;
	manifest: Manifest;
}
