import type { Resource } from "core/disposable";
import type { Logger } from "core/log";
import type { Fs } from "core/system";
import { SystemTimer } from "core/time";
import { Exit, type Reason } from "../exit";
import type { Access, Identity } from "../tunnel";
import { BUILD_HEADER } from "./build";
import { PULSE, PULSE_EVENT } from "./pulse";

/**
 * Which requests `splates server` answers at all: those to a host it may be
 * reached by, and writes only from its own page. Given `access`, a host
 * `hosts` lets in answers only to a request Cloudflare Access verified, and
 * such a request may use conversations and terminals too; without it,
 * those answer only to this machine's own names, so a tunnel still reaches
 * no further than the queued tasks.
 */
export class HostGate {
	private readonly allowed: Set<string>;

	constructor(
		hosts: string[],
		private readonly log: Logger,
		readonly access: Access | null = null,
		private readonly build: string | null = null,
	) {
		this.allowed = new Set([...LOCAL_HOSTS, ...hosts]);
	}

	// Every route that reads or writes the repo goes through here. The Host
	// check is what DNS rebinding runs into; the Origin check is what a form on
	// another site posting to this one runs into. A handler that upgrades the
	// connection answers nothing, and that passes through too.
	readonly guarded =
		<Answered extends Response | undefined>(
			handle: (request: Request) => Promise<Answered>,
		) =>
		async (request: Request): Promise<Answered | Response> => {
			const host = request.headers.get("host") ?? "";
			if (!this.allowed.has(hostname(host))) {
				return refuse(
					403,
					"forbidden",
					`host '${host}' is not allowed: pass it to --allow-hosts`,
				);
			}
			const origin = request.headers.get("origin");
			if (
				request.method !== "GET" &&
				(origin === null || new URL(origin).host !== host)
			) {
				return refuse(403, "forbidden", "cross-origin writes are refused");
			}
			if (this.access !== null && !isLocal(host)) {
				const verified = await this.access.verify(request);
				if (verified.refused !== undefined) {
					return refuse(403, "forbidden", verified.refused);
				}
			}
			try {
				const response = await handle(request);
				return response === undefined
					? response
					: this.tag(await compressedJson(request, response));
			} catch (error) {
				if (error instanceof Exit) {
					return this.tag(
						refuse(STATUS[error.reason] ?? 400, error.reason, error.message),
					);
				}
				this.log.error(String(error));
				return this.tag(refuse(500, "error", String(error)));
			}
		};

	/**
	 * Who Cloudflare Access says `request` comes from, or null when it comes
	 * to this machine's own names or no Access stands in front.
	 */
	readonly identity = async (request: Request): Promise<Identity | null> =>
		this.access === null || isLocal(request.headers.get("host") ?? "")
			? null
			: ((await this.access.verify(request)).identity ?? null);

	// Refused, rather than missing, for any name but this machine's own and
	// no verified Access token: a tunnel's visitor learns the feature exists,
	// and nothing more.
	readonly local =
		<Answered extends Response | undefined>(
			handle: (request: Request) => Promise<Answered>,
		) =>
		async (request: Request): Promise<Answered | Response> => {
			if (isLocal(request.headers.get("host") ?? "")) {
				return handle(request);
			}
			if (this.access === null) {
				return refuse(
					403,
					"forbidden",
					"conversations and terminals run commands on this machine: open the page on it, or put Cloudflare Access in front with --access-team and --access-aud",
				);
			}
			const verified = await this.access.verify(request);
			return verified.refused === undefined
				? handle(request)
				: refuse(403, "forbidden", verified.refused);
		};

	/** Stamps the current page build id onto `response`, when one is set. */
	private tag(response: Response): Response {
		if (this.build !== null) {
			response.headers.set(BUILD_HEADER, this.build);
		}
		return response;
	}
}

/** Packs finite JSON responses, leaving event streams and file responses alone. */
async function compressedJson(
	request: Request,
	response: Response,
): Promise<Response> {
	if (
		!response.headers.get("content-type")?.startsWith("application/json") ||
		response.headers.has("content-encoding") ||
		response.body === null
	) {
		return response;
	}
	response.headers.append("vary", "Accept-Encoding");
	const accepts = (request.headers.get("accept-encoding") ?? "")
		.split(",")
		.map((part) => {
			const [name, ...parameters] = part.trim().split(";");
			const quality = parameters.find((parameter) =>
				parameter.trim().startsWith("q="),
			);
			return {
				name: name?.trim().toLowerCase(),
				quality: quality === undefined ? 1 : Number(quality.trim().slice(2)),
			};
		});
	const gzip =
		accepts.find(({ name }) => name === "gzip") ??
		accepts.find(({ name }) => name === "*");
	if (gzip === undefined || !(gzip.quality > 0)) {
		return response;
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	const packed = bytes.length >= 1024 ? Bun.gzipSync(bytes) : bytes;
	const headers = new Headers(response.headers);
	headers.delete("content-length");
	if (packed !== bytes) {
		headers.set("content-encoding", "gzip");
	}
	return new Response(packed, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

/** Whether `host`, a request's Host header, names this machine rather than a tunnel to it. */
export function isLocal(host: string): boolean {
	return LOCAL_HOSTS.includes(hostname(host));
}

/** The one address the server binds: this machine, and nothing else. */
export const LOOPBACK = "127.0.0.1";

/** Names this machine answers to, which a page opened on it always may use. */
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Direct single-request cap (95 MB): sits just under Cloudflare's 100 MB proxy
 * limit so small and medium files send in one request; larger files stream in
 * 16 MB chunks through `/api/uploads`.
 */
export const MAX_BODY_BYTES = 95 * 1024 * 1024;

/**
 * The images and recordings a queued or started task may hold, by extension, and how
 * each is served; `web/media.tsx` shows the same ones inline.
 */
export const MEDIA_TYPES: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	svg: "image/svg+xml",
	mp4: "video/mp4",
	m4v: "video/mp4",
	webm: "video/webm",
	mov: "video/quicktime",
	mkv: "video/x-matroska",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	m4a: "audio/mp4",
	ogg: "audio/ogg",
};

/**
 * OS command to reveal a local file in Finder, Explorer, or the Linux file
 * manager, or null when the platform has no known reveal command.
 */
export function revealCommand(
	platform: NodeJS.Platform,
	filePath: string,
	parentDir: string,
): string[] | null {
	if (platform === "darwin") {
		return ["open", "-R", filePath];
	}
	if (platform === "win32") {
		return ["explorer", `/select,${filePath}`];
	}
	if (platform === "linux") {
		return ["xdg-open", parentDir];
	}
	return null;
}

/** How a refusal from the core reads over HTTP. */
const STATUS: Partial<Record<Reason, number>> = {
	usage: 400,
	not_found: 404,
	not_granted: 403,
	too_large: 413,
	conflict: 409,
	lease_held: 409,
	exists: 409,
	cycle: 409,
	outdated: 409,
	migration_failed: 409,
};

/** An open server-sent event stream, as the server writes to it. */
export type EventSink = ReadableStreamDefaultController<Uint8Array>;

/** What a stream's owner does as pages join and leave it. */
export interface StreamWatcher {
	/** Called once a page's stream has joined the set. */
	opened(): void;
	/** Called once a page's stream has left the set. */
	closed(): void;
}

const encoder = new TextEncoder();

/**
 * A server-sent event stream, in `listeners` while its page holds it open,
 * pulsing so the page can tell it went quiet, and telling `watcher` as it
 * joins and leaves.
 */
export function eventStream(
	listeners: Set<EventSink>,
	watcher?: StreamWatcher,
): Response {
	let self: EventSink | null = null;
	let pulse: Resource | null = null;
	return new Response(
		new ReadableStream<Uint8Array>({
			start: (stream) => {
				self = stream;
				pulse = pulsing(stream);
				listeners.add(stream);
				watcher?.opened();
				// A comment, ignored by EventSource. Without a first chunk the
				// response headers never reach the client and the page hangs
				// waiting to connect.
				stream.enqueue(encoder.encode(": connected\n\n"));
			},
			cancel: () => {
				pulse?.dispose();
				if (self) {
					listeners.delete(self);
				}
				watcher?.closed();
			},
		}),
		{
			headers: {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
			},
		},
	);
}

/** The JSON a write sends, as an object. */
export async function body(request: Request): Promise<Record<string, unknown>> {
	const read = (await request.json().catch(() => ({}))) as unknown;
	return typeof read === "object" && read !== null
		? (read as Record<string, unknown>)
		: {};
}

/** The files a form carries under `file`, as bytes, each with its type. */
export async function uploads(
	form: FormData,
): Promise<{ name: string; mimeType: string; bytes: Uint8Array }[]> {
	const files: { name: string; mimeType: string; bytes: Uint8Array }[] = [];
	for (const file of form.getAll("file")) {
		if (file instanceof File) {
			files.push({
				name: file.name || "pasted",
				mimeType: file.type,
				bytes: new Uint8Array(await file.arrayBuffer()),
			});
		}
	}
	return files;
}

/**
 * `bytes`, served as `type`, or to download when it is not an image or a
 * recording, in the part `request` asks for: Safari plays a video only from a
 * server that hands out its parts.
 */
export function fileResponse(
	request: Request,
	bytes: Uint8Array,
	type: string | undefined,
	headers: Record<string, string>,
): Response {
	const { partial, first, last } = byteRange(request, bytes.length);
	const sent = partial ? bytes.subarray(first, last + 1) : bytes;
	return new Response(new Blob([sent as Uint8Array<ArrayBuffer>]), {
		status: partial ? 206 : 200,
		headers: fileHeaders(bytes.length, first, last, partial, type, headers),
	});
}

/**
 * Streams a file on disk at `path` directly by HTTP Range (`Bun.file().slice`)
 * so scrubbing large videos never loads the whole file into RAM. Falls back to
 * `fs.readBytes` when `path` only exists in an in-memory test `Fs`.
 */
export async function fileStreamResponse(
	request: Request,
	path: string,
	size: number,
	fs: Pick<Fs, "readBytes">,
	type: string | undefined,
	headers: Record<string, string>,
): Promise<Response> {
	const bunFile = Bun.file(path);
	if (!(await bunFile.exists())) {
		return fileResponse(request, await fs.readBytes(path), type, headers);
	}
	const { partial, first, last } = byteRange(request, size);
	const body = partial ? bunFile.slice(first, last + 1) : bunFile;
	return new Response(body, {
		status: partial ? 206 : 200,
		headers: fileHeaders(size, first, last, partial, type, headers),
	});
}

function byteRange(
	request: Request,
	length: number,
): { partial: boolean; first: number; last: number } {
	const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
	const start = range?.[1] ? Number(range[1]) : null;
	const end = range?.[2] ? Number(range[2]) : null;
	const first = start ?? (end === null ? 0 : Math.max(length - end, 0));
	const last =
		start !== null && end !== null ? Math.min(end, length - 1) : length - 1;
	return { partial: range !== null && first <= last, first, last };
}

function fileHeaders(
	length: number,
	first: number,
	last: number,
	partial: boolean,
	type: string | undefined,
	headers: Record<string, string>,
): Record<string, string> {
	return {
		...headers,
		"content-type": type ?? "application/octet-stream",
		"accept-ranges": "bytes",
		...(partial ? { "content-range": `bytes ${first}-${last}/${length}` } : {}),
		...(type === undefined ? { "content-disposition": "attachment" } : {}),
		// An svg opened on its own could otherwise run a script.
		"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
		"x-content-type-options": "nosniff",
	};
}

/** The host a Host header names, without its port. */
export function hostname(host: string): string {
	return host.startsWith("[")
		? host.slice(0, host.indexOf("]") + 1)
		: (host.split(":")[0] ?? "");
}

/** `text` as JSON, or null when it is not. */
export function json(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

export function refuse(
	status: number,
	reason: string,
	message: string,
): Response {
	return Response.json({ reason, message }, { status });
}

/**
 * Says to `stream`'s page, every pulse, that it is still there, so a page
 * whose stream went quiet, as across a sleep, opens it again.
 */
function pulsing(stream: EventSink): Resource {
	return new SystemTimer().setInterval(() => {
		try {
			stream.enqueue(PULSE_EVENT);
		} catch {
			// Closed on the way: its `cancel` stops this.
		}
	}, PULSE);
}
