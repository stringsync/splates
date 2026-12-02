import { extname } from "node:path";
import { color, type Logger } from "core/log";
import type { Fs, Ps } from "core/system";
import { SystemTimer, SystemWallClock } from "core/time";
import { ConversationLog } from "../conversations";
import { EXIT, fail, type Reason } from "../exit";
import { SERVER_WAIT_MS, type WorktreeService } from "../tasks";
import { type ServerOf, serverOf } from "../workers";
import {
	type Artifact,
	Artifacts,
	type ArtifactVersion,
	applyArtifact,
	artifactLimits,
} from "./artifacts";
import { externalHtmlRefs } from "./html";
import { viewerOf } from "./viewers";

const wallClock = new SystemWallClock();

/** What `fetch` is used for here, so a test can stand in for it. */
type Send = (url: string, init: RequestInit) => Promise<Response>;

interface ArtifactDeps {
	service: WorktreeService;
	log: Logger;
	fs: Fs;
	ps: Ps;
	send?: Send;
	/** The wait between a worker's upload attempts; a test sets it to 0. */
	retryMs?: number;
}

/** How many times a worker tries an upload or removal before it fails. */
const WORKER_ATTEMPTS = 3;

/**
 * Keeps `file` as the next version of the artifact of that name in the
 * conversation `id`, through the `splates server` serving this repository when
 * the agent has one in its env, so the page hears of it, else straight into
 * the conversation's log. On a worker (`SPLATES_WORKER` set) that log is the
 * worker's own disk, so an upload the server never took is retried, then fails.
 */
export async function addArtifact(
	deps: ArtifactDeps,
	id: string,
	file: { name: string; bytes: Uint8Array },
): Promise<ArtifactVersion> {
	const mimeType = mimeTypeOf(file.name);
	const server = await serverOf(deps);
	const url = server?.url;
	const worker = deps.ps.env("SPLATES_WORKER") !== undefined;
	let added: ArtifactVersion | null = null;
	for (let attempt = 1; server !== null && added === null; attempt++) {
		added = await serverAdd(server, id, { ...file, mimeType });
		if (added === null && worker && attempt < WORKER_ATTEMPTS) {
			await Bun.sleep(deps.retryMs ?? 1000);
		} else if (added === null) {
			break;
		}
	}
	if (added === null && worker) {
		fail(
			"timeout",
			`could not upload ${file.name} to the splates server at ${url ?? "(none: SPLATES_DEV is unset)"}; a worker keeps no artifacts on its own disk, so run it again once the server is reachable`,
			{ name: file.name },
		);
	}
	if (added === null) {
		const store = await open(deps, id);
		added = await store.add({ ...file, mimeType });
	}
	deps.log.info(
		`${color.green("added")} ${file.name} as version ${added.version}, ${megabytes(added.bytes)}`,
	);
	if (viewerOf(mimeType) === "page") {
		const external = externalHtmlRefs(file.bytes);
		if (external.length > 0) {
			const sample = external.slice(0, 3).join(", ");
			const more = external.length > 3 ? ` (+${external.length - 3} more)` : "";
			deps.log.error(
				`${color.yellow("warning:")} ${file.name} references external assets (${sample}${more}) that the sandboxed artifact frame blocks. Inline scripts, styles, and images so the artifact works self-contained.`,
			);
		}
	}
	return added;
}

/** Marks the artifact `name` of conversation `id` removed; answers the version that was current. */
export async function removeArtifact(
	deps: ArtifactDeps,
	id: string,
	name: string,
): Promise<number> {
	const held = (await read(deps, id)).find((each) => each.name === name);
	const server = await serverOf(deps);
	if (server === null || !(await serverRemove(server, id, name))) {
		await (await open(deps, id)).remove(name);
	}
	deps.log.info(`${color.green("removed")} ${name}: its versions are kept`);
	return held?.current ?? 0;
}

/** Prints what the conversation `id` holds, or, given a `name`, that artifact's versions. */
export async function listArtifacts(
	deps: ArtifactDeps,
	id: string,
	name?: string,
): Promise<void> {
	const held = await read(deps, id);
	if (name !== undefined) {
		const artifact = held.find((each) => each.name === name);
		if (artifact === undefined) {
			fail("not_found", `this conversation holds no artifact '${name}'`, {
				name,
			});
		}
		deps.log.info(
			[
				`${artifact.name}${artifact.removedAt === null ? "" : " (removed)"}`,
				...artifact.versions.map(
					(each) =>
						`  v${each.version}${each.version === artifact.current ? " (current)" : ""}  ${each.mimeType}  ${megabytes(each.bytes)}  ${each.addedAt}${each.gone === null ? "" : `  gone: ${each.gone.why}`}`,
				),
			].join("\n"),
		);
		return;
	}
	const listed = held.filter((each) => each.removedAt === null);
	deps.log.info(
		[
			`this conversation holds ${listed.length} artifact${listed.length === 1 ? "" : "s"}`,
			...listed.map((each) => {
				const current = each.versions.find(
					(version) => version.version === each.current,
				);
				return `  ${each.name}  v${each.current} of ${each.versions.length}  ${current?.mimeType ?? ""}  ${megabytes(current?.bytes ?? 0)}`;
			}),
		].join("\n"),
	);
}

/** What the log of conversation `id` says its artifacts are. */
async function read(deps: ArtifactDeps, id: string): Promise<Artifact[]> {
	const replayed = await logOf(deps, id).replay();
	return replayed?.state.artifacts ?? [];
}

function logOf({ service }: ArtifactDeps, id: string): ConversationLog {
	return new ConversationLog(service.conversationLog(id), new SystemTimer());
}

/** The store over conversation `id`'s log, for a process that is not `splates server`. */
async function open(deps: ArtifactDeps, id: string): Promise<Artifacts> {
	const log = logOf(deps, id);
	const held = (await log.replay())?.state.artifacts ?? [];
	return new Artifacts(deps.service.storage.within("conversations"), id, {
		now: () => new Date(wallClock.now()).toISOString(),
		limits: artifactLimits(deps.service.config),
		held: () => held,
		record: async (change) => {
			log.write({ kind: "artifact", change });
			await log.flush();
			applyArtifact(held, change);
		},
	});
}

/** The server's answer to an add, or null when none could be reached. */
async function serverAdd(
	{ url, send }: ServerOf,
	id: string,
	file: { name: string; bytes: Uint8Array; mimeType: string },
): Promise<ArtifactVersion | null> {
	const form = new FormData();
	form.set("name", file.name);
	form.set("mimeType", file.mimeType);
	form.set(
		"file",
		new File([file.bytes as Uint8Array<ArrayBuffer>], file.name),
	);
	const response = await send(`${url}/api/conversations/${id}/artifacts`, {
		method: "POST",
		headers: { origin: url },
		body: form,
		signal: AbortSignal.timeout(SERVER_WAIT_MS),
	}).catch(() => null);
	return response === null
		? null
		: ((await answer(response)) as ArtifactVersion);
}

/** Whether the server removed it; false when none could be reached. */
async function serverRemove(
	{ url, send }: ServerOf,
	id: string,
	name: string,
): Promise<boolean> {
	const response = await send(
		`${url}/api/conversations/${id}/artifacts/${encodeURIComponent(name)}`,
		{
			method: "DELETE",
			headers: { origin: url },
			signal: AbortSignal.timeout(SERVER_WAIT_MS),
		},
	).catch(() => null);
	if (response === null) {
		return false;
	}
	await answer(response);
	return true;
}

/** The body of a good response, else the refusal the server gave, as this process would. */
async function answer(response: Response): Promise<unknown> {
	if (response.ok) {
		return response.json();
	}
	const refused = (await response.json().catch(() => ({}))) as {
		reason?: string;
		message?: string;
	};
	const reason = refused.reason as Reason;
	fail(
		reason in EXIT ? reason : "not_found",
		refused.message ?? `splates server refused it: ${response.status}`,
	);
}

/** The media types an agent's outputs most often are, by extension. */
const MIME_TYPES: Record<string, string> = {
	".html": "text/html",
	".htm": "text/html",
	".md": "text/markdown",
	".txt": "text/plain",
	".css": "text/css",
	".csv": "text/csv",
	".js": "text/javascript",
	".json": "application/json",
	".pdf": "application/pdf",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mov": "video/quicktime",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
};

/** The media type `name`'s extension says, else plain bytes. */
export function mimeTypeOf(name: string): string {
	return MIME_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
}

function megabytes(bytes: number): string {
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
