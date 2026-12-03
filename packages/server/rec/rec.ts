import { randomBytes, timingSafeEqual } from "node:crypto";
import { messageOf } from "core/error";
import { type Child, NodeFs, type Ps } from "core/system";
import { Duration, SystemWallClock, sleep } from "core/time";
import { z } from "zod";
import type { RecLogSource } from "../config";
import type { AgentPick } from "../models";
import { isLocal } from "../server/host-gate";
import type { Handler } from "../server/shared";
import { body } from "../server/shared";
import type {
	RecAutoSend,
	RecOpen,
	RecSessionDetail,
	RecSessionMatch,
	RecSessions,
	RecSource,
	RecState,
	RecStatus,
} from "./browser";
import { REC_STORE_POLICY, recPrompt } from "./browser";
import {
	commandLogs,
	logsArgs,
	NO_PROJECT_LOGS,
	type ProjectLogs,
	RecLogSources,
} from "./rec-log-sources";
import { logEntries, mergeEntries, timelineFileEntries } from "./timeline";

const nodeFs = new NodeFs();

const wallClock = new SystemWallClock();

/**
 * A process recording, however it was started: `rec record`, bare `rec --url`
 * (recording is rec's fallback command), or `bin/rec`, which runs the package's
 * `index.ts`. Other subcommands, such as `rec sessions list`, do not match.
 */
const RECORDING_COMMAND =
	/(^|[ /])rec(\/packages\/rec\/index\.ts)?( record)?( --.*)?$/;

/**
 * Lets the Rec page see whether rec is there and running, and open a session.
 * Ask `state()` for the page, call `open()` with the choices to start Chrome.
 */
export class Rec {
	readonly #ps: Ps;
	/** The rec this server started, while it runs. */
	#child: Child | null = null;

	readonly #pollMs: number;
	readonly #graceMs: number;
	readonly #dispatchConversation: RecDispatchConversation | null;
	#autoSendEnabled = false;
	#autoSendAgent: AgentPick | null = null;
	#autoSendProject = "";
	#autoSendToken: string | null = null;
	readonly #cancelledClips = new Set<string>();
	readonly #dispatchedClips = new Set<string>();

	constructor(ps: Ps, opts: RecOptions = {}) {
		this.#ps = ps;
		this.#pollMs = opts.pollMs ?? 3000;
		this.#graceMs = opts.graceMs ?? 5000;
		this.#logs = new RecLogSources(opts.logSources ?? NO_PROJECT_LOGS);
		this.#localOrigin = opts.localOrigin ?? (() => null);
		this.#dispatchConversation = opts.dispatchConversation ?? null;
	}

	readonly #localOrigin: () => string | null;

	readonly #logs: RecLogSources;

	/** Runs `rec <args>`, and what it printed; null when it is missing or fails. */
	async #run(args: string[]): Promise<string | null> {
		try {
			const done = await this.#ps.spawnCapture(["rec", ...args], {
				timeoutMs: 10_000,
			});
			return done.exitCode === 0 ? done.stdout : null;
		} catch {
			return null;
		}
	}

	/** An unused session name. */
	async suggestName(): Promise<string | null> {
		const out = await this.#run(["suggest-name"]);
		return out === null ? null : out.trim() || null;
	}

	async state(): Promise<RecState> {
		const [status, sources] = await Promise.all([
			this.#run(["status", "--json"]),
			this.#run(["sources", "--json"]),
		]);
		const host = this.#ps.hostname;
		if (status === null) {
			return {
				available: false,
				host,
				status: { running: false },
				sources: [],
				autoSend: this.autoSendState(),
			};
		}
		const parsed = STATUS.safeParse(JSON.parse(status));
		const listed =
			sources === null ? null : SOURCES.safeParse(JSON.parse(sources));
		return {
			available: true,
			host,
			project: composeProject(this.#ps.cwd()),
			status: parsed.success
				? (parsed.data satisfies RecStatus)
				: { running: false },
			sources: listed?.success
				? listed.data.containers.map(
						(box): RecSource => ({
							kind: "docker",
							name: box.name,
							...(box.project ? { project: box.project } : {}),
						}),
					)
				: [],
			...(listed?.success && listed.data.error
				? { sourcesError: listed.data.error }
				: {}),
			autoSend: this.autoSendState(),
		};
	}

	/** Current server-synced auto-send state. */
	autoSendState(): RecAutoSend {
		return {
			enabled: this.#autoSendEnabled,
			agent: this.#autoSendAgent,
			cancelled: [...this.#cancelledClips],
			dispatched: [...this.#dispatchedClips],
		};
	}

	/**
	 * Starts rec, which keeps running until the person finishes in Chrome,
	 * fetching each of `logs` at Stop, the declared sources `what.logs` names,
	 * run in `cwd`, the project's root.
	 */
	open(what: RecOpen, logs: RecLogSource[] = [], cwd?: string): void {
		if (what.autoSend !== undefined) {
			this.#autoSendEnabled = what.autoSend.enabled;
			this.#autoSendAgent = what.autoSend.agent;
		}
		this.#cancelledClips.clear();
		const argv = ["rec", "record", "--name", what.name, "--url", what.url];
		if (what.randomNames === true) {
			argv.push("--random-names");
		}
		if (what.docker.length > 0) {
			argv.push(`--docker=${what.docker.join(",")}`);
		}
		for (const path of what.tails) {
			argv.push("--tail", path);
		}
		argv.push(...logsArgs(logs));
		const origin = this.#localOrigin();
		if (origin !== null) {
			const token = randomBytes(32).toString("base64url");
			this.#autoSendToken = token;
			argv.push(
				"--on-processed-url",
				`${origin}/api/rec/processed`,
				"--on-processed-token",
				token,
			);
		}
		const child = this.#ps.start(argv, cwd === undefined ? {} : { cwd });
		// Unread output would fill the pipe and stop it.
		for (const stream of [child.stdout, child.stderr]) {
			void stream.pipeTo(new WritableStream()).catch(() => {});
		}
		this.#child = child;
		child.exited.then(
			() => {
				if (this.#child === child) {
					this.#child = null;
				}
			},
			() => {},
		);
	}

	/**
	 * Ends the running rec, the way out when Chrome never shows or answers, and
	 * waits for it to finish pending sessions. False when no rec runs.
	 */
	async interrupt(): Promise<boolean> {
		const child = this.#child;
		if (child === null) {
			// Started elsewhere (a terminal, or before this server restarted).
			return this.#interruptStranger();
		}
		child.kill("SIGINT");
		let exited = false;
		void child.exited.then(
			() => {
				exited = true;
			},
			() => {
				exited = true;
			},
		);
		let idleSince = wallClock.now();
		while (!exited) {
			await Promise.race([
				child.exited.catch(() => {}),
				sleep(Duration.ms(this.#pollMs)),
			]);
			if (exited) {
				break;
			}
			const status = await this.#status();
			if (status === null) {
				break;
			}
			if ((status.processing ?? []).length > 0) {
				idleSince = wallClock.now();
			} else if (wallClock.now() - idleSince >= this.#graceMs) {
				break;
			}
		}
		if (!exited) {
			child.kill("SIGKILL");
		}
		return true;
	}

	/** What `rec status --json` says; null when rec does not answer. */
	async #status(): Promise<RecStatus | null> {
		const out = await this.#run(["status", "--json"]);
		if (out === null) {
			return null;
		}
		try {
			const parsed = STATUS.safeParse(JSON.parse(out));
			return parsed.success ? parsed.data : null;
		} catch {
			return null;
		}
	}

	/** Interrupts `rec record` processes this server has no handle on. */
	async #interruptStranger(): Promise<boolean> {
		const found = (await this.#ps.processes()).filter(
			(each) =>
				each.pid !== this.#ps.pid && RECORDING_COMMAND.test(each.command),
		);
		for (const each of found) {
			await this.#ps.spawn(["kill", "-INT", String(each.pid)]);
		}
		return found.length > 0;
	}

	/** Every saved session, newest first. */
	async sessions(): Promise<RecSessions | null> {
		const out = await this.#run(["sessions", "list", "--json"]);
		if (out === null) {
			return null;
		}
		const listed = JSON.parse(out) as Omit<RecSessions, "policy">;
		return { ...listed, policy: REC_STORE_POLICY };
	}

	/** One session with its moments and files; null when rec has no such session. */
	async session(name: string): Promise<RecSessionDetail | null> {
		const out = await this.#run(["sessions", "show", name]);
		if (out === null) {
			return null;
		}
		const shown = JSON.parse(out) as {
			folder: string;
			momentList: RecSessionDetail["momentList"];
			timeline?: string;
			stills: string[];
			logs: string[];
		} & Omit<
			RecSessionDetail,
			"momentList" | "stills" | "logs" | "video" | "entries"
		>;
		const base = (path: string) => path.split("/").pop() ?? path;
		const video = await this.#video(shown.folder);
		const logged = await commandLogs(shown.folder);
		const timeline =
			shown.timeline === undefined
				? undefined
				: await nodeFs.read(shown.timeline).catch(() => undefined);
		const logLists = await Promise.all(
			shown.logs.map(async (path) =>
				logEntries(
					base(path),
					await nodeFs.read(path).catch(() => ""),
					shown.startedAt,
				),
			),
		);
		return {
			...shown,
			timeline,
			entries: mergeEntries(timelineFileEntries(timeline ?? ""), ...logLists),
			stills: shown.stills.map(base),
			logs: shown.logs.map(base),
			video: video !== null,
			...(logged.length > 0 ? { commandLogs: logged } : {}),
		};
	}

	async #video(folder: string): Promise<string | null> {
		for (const file of ["recording.webm", "recording.mp4"]) {
			if (await nodeFs.exists(`${folder}/${file}`)) {
				return `${folder}/${file}`;
			}
		}
		return null;
	}

	/** A file of a session served in the part asked for, so a video can seek. */
	async #serve(
		request: Request,
		path: string,
		type: string,
	): Promise<Response> {
		const file = Bun.file(path);
		if (!(await file.exists())) {
			return new Response("not found", { status: 404 });
		}
		const size = file.size;
		const range = /^bytes=(\d*)-(\d*)$/.exec(
			request.headers.get("range") ?? "",
		);
		const headers = {
			"content-type": type,
			"accept-ranges": "bytes",
			"x-content-type-options": "nosniff",
			"content-security-policy": "default-src 'none'",
		};
		if (range === null || (range[1] === "" && range[2] === "")) {
			return new Response(file, { headers });
		}
		const first = range[1]
			? Number(range[1])
			: Math.max(size - Number(range[2]), 0);
		const last =
			range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
		if (first > last) {
			return new Response(null, {
				status: 416,
				headers: { "content-range": `bytes */${size}` },
			});
		}
		return new Response(file.slice(first, last + 1), {
			status: 206,
			headers: {
				...headers,
				"content-range": `bytes ${first}-${last}/${size}`,
			},
		});
	}

	/** The session name a request's path holds: `/api/rec/sessions/<name>/...`. */
	#named(request: Request): string {
		const name = decodeURIComponent(
			new URL(request.url).pathname.split("/")[4] ?? "",
		);
		// A leading dash would read as an option of the rec command.
		return name.startsWith("-") ? "" : name;
	}

	readonly list: Handler = async () => {
		const listed = await this.sessions();
		return listed === null
			? new Response("rec is not available", { status: 503 })
			: Response.json(listed);
	};

	readonly search: Handler = async (request) => {
		const query = new URL(request.url).searchParams.get("q") ?? "";
		const out = await this.#run(["sessions", "search", "--json", query]);
		return out === null
			? new Response("rec is not available", { status: 503 })
			: Response.json(JSON.parse(out) as RecSessionMatch[]);
	};

	readonly detail: Handler = async (request) => {
		const found = await this.session(this.#named(request));
		return found === null
			? new Response("no such session", { status: 404 })
			: Response.json(found);
	};

	readonly video: Handler = async (request) => {
		const found = await this.session(this.#named(request));
		const path = found === null ? null : await this.#video(found.folder);
		return path === null
			? new Response("no recording", { status: 404 })
			: this.#serve(
					request,
					path,
					path.endsWith(".mp4") ? "video/mp4" : "video/webm",
				);
	};

	/** A still or a log of a session, only by a name rec listed for it. */
	readonly file: Handler = async (request) => {
		const parts = new URL(request.url).pathname.split("/");
		const kind = parts[5];
		const file = decodeURIComponent(parts[6] ?? "");
		const found = await this.session(this.#named(request));
		if (found === null) {
			return new Response("no such session", { status: 404 });
		}
		if (kind === "still" && found.stills.includes(file)) {
			return this.#serve(
				request,
				`${found.folder}/frames/${file}`,
				"image/jpeg",
			);
		}
		if (kind === "log" && found.logs.includes(file)) {
			return this.#serve(
				request,
				`${found.folder}/logs/${file}`,
				"text/plain; charset=utf-8",
			);
		}
		return new Response("not found", { status: 404 });
	};

	readonly rename: Handler = async (request) => {
		const parsed = z
			.object({ to: z.string().min(1) })
			.safeParse(await body(request));
		if (!parsed.success) {
			return new Response("a new name is needed", { status: 400 });
		}
		const done = await this.#run([
			"sessions",
			"rename",
			this.#named(request),
			parsed.data.to,
		]);
		return done === null
			? new Response("rec could not rename it", { status: 409 })
			: new Response(null, { status: 204 });
	};

	readonly remove: Handler = async (request) => {
		const done = await this.#run(["sessions", "delete", this.#named(request)]);
		return done === null
			? new Response("rec could not delete it", { status: 404 })
			: new Response(null, { status: 204 });
	};

	readonly openFolder: Handler = async (request) => {
		const out = await this.#run(["sessions", "path", this.#named(request)]);
		if (out === null) {
			return new Response("no such session", { status: 404 });
		}
		await this.#ps
			.spawnCapture(["open", out.trim()], { timeoutMs: 10_000 })
			.catch(() => {});
		return new Response(null, { status: 204 });
	};

	readonly read: Handler = async (request) =>
		Response.json({
			...(await this.state()),
			...(await this.#logs.offered(request)),
			here: isLocal(request.headers.get("host") ?? ""),
		});

	readonly name: Handler = async () => {
		const name = await this.suggestName();
		return name === null
			? new Response("rec is not available", { status: 503 })
			: Response.json({ name });
	};

	readonly start: Handler = async (request) => {
		const parsed = OPEN.safeParse(await body(request));
		if (!parsed.success) {
			return new Response("name, url, docker and tails are needed", {
				status: 400,
			});
		}
		const what = parsed.data;
		const picked = await this.#logs.picked(request, what.logs ?? []);
		if ("refused" in picked) {
			return new Response(picked.refused, { status: 400 });
		}
		if ((await this.state()).status.running) {
			return new Response("rec is already running", { status: 409 });
		}
		if ((await this.suggestName()) === null) {
			return new Response("rec is not available", { status: 503 });
		}
		const project = new URL(request.url).searchParams.get("project") ?? "";
		this.#autoSendProject = project;
		this.open(
			{ ...what, url: onThisMachine(what.url, request, this.#localOrigin()) },
			picked.logs,
			picked.root,
		);
		return new Response(null, { status: 204 });
	};

	readonly setAutoSend: Handler = async (request) => {
		const parsed = AUTO_SEND_UPDATE.safeParse(await body(request));
		if (!parsed.success) {
			return new Response("enabled or agent is needed", { status: 400 });
		}
		if (parsed.data.enabled !== undefined) {
			this.#autoSendEnabled = parsed.data.enabled;
		}
		if (parsed.data.agent !== undefined) {
			this.#autoSendAgent = parsed.data.agent;
		}
		const project = new URL(request.url).searchParams.get("project");
		if (project !== null) {
			this.#autoSendProject = project;
		}
		return Response.json(this.autoSendState());
	};

	readonly cancelAutoSend: Handler = async (request) => {
		const parsed = z
			.object({ name: z.string().min(1) })
			.safeParse(await body(request));
		if (!parsed.success) {
			return new Response("a session name is needed", { status: 400 });
		}
		this.#cancelledClips.add(parsed.data.name);
		return Response.json(this.autoSendState());
	};

	/**
	 * Local-only callback invoked by `rec record` (`--on-processed-url`) once a
	 * clip finishes processing. Verified with a per-run bearer token.
	 */
	readonly processed: Handler = async (request) => {
		if (!this.#validToken(request.headers.get("authorization"))) {
			return new Response("unauthorized", { status: 401 });
		}
		const parsed = PROCESSED_BODY.safeParse(await body(request));
		if (!parsed.success) {
			return new Response("a session name is needed", { status: 400 });
		}
		const { name } = parsed.data;
		if (
			!this.#autoSendEnabled ||
			this.#cancelledClips.has(name) ||
			this.#dispatchedClips.has(name) ||
			this.#dispatchConversation === null
		) {
			return Response.json({ dispatched: false });
		}
		this.#dispatchedClips.add(name);
		try {
			await this.#dispatchConversation(
				this.#autoSendProject,
				this.#autoSendAgent,
				recPrompt(name),
			);
			return Response.json({ dispatched: true });
		} catch (error) {
			this.#dispatchedClips.delete(name);
			return Response.json(
				{
					dispatched: false,
					message: messageOf(error),
				},
				{ status: 500 },
			);
		}
	};

	#validToken(header: string | null): boolean {
		const expected = this.#autoSendToken;
		if (expected === null || header === null || !header.startsWith("Bearer ")) {
			return false;
		}
		const given = Buffer.from(header.slice("Bearer ".length));
		const actual = Buffer.from(expected);
		return given.length === actual.length && timingSafeEqual(given, actual);
	}

	readonly stop: Handler = async () =>
		(await this.interrupt())
			? new Response(null, { status: 204 })
			: Response.json(
					{ reason: "no_rec", message: "no running rec was found to close" },
					{ status: 409 },
				);
}

/** The name Compose gives a project that lives in `cwd`. */
function composeProject(cwd: string): string {
	return (cwd.split("/").pop() ?? "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
}

/** Starts an agent conversation for a processed rec clip in `projectSlug`. */
type RecDispatchConversation = (
	projectSlug: string,
	agent: AgentPick | null,
	prompt: string,
) => Promise<void>;

/** How a Rec is set up: how Stop waits for rec, and where the page's log sources come from. */
interface RecOptions {
	/** How often Stop asks rec what it still processes. */
	pollMs?: number;
	/** How long rec may process nothing after Stop before it is killed as stuck. */
	graceMs?: number;
	/** The asking page's project, whose `rec.logs` the page offers; none when absent. */
	logSources?: ProjectLogs;
	/** This server's own address, `http://localhost:<port>`, or null before it listens. */
	localOrigin?: () => string | null;
	/** Starts a conversation for a processed clip when auto-send is armed. */
	dispatchConversation?: RecDispatchConversation;
}

/**
 * The URL to hand rec for `url`, asked for by `request`: on `local`, this
 * server's own address, when it names this server through a tunnel; as given
 * otherwise.
 */
export function onThisMachine(
	url: string,
	request: Request,
	local: string | null,
): string {
	// The tunnel's sign-in refuses rec's one-off Chrome, so it opens this server
	// on its own machine, where no sign-in is asked.
	const host = request.headers.get("host") ?? "";
	if (local === null || host === "" || isLocal(host)) {
		return url;
	}
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return url;
	}
	if (parsed.host !== host) {
		return url;
	}
	const origin = new URL(local);
	parsed.protocol = origin.protocol;
	parsed.host = origin.host;
	return parsed.href;
}

const STATUS = z.object({
	running: z.boolean(),
	name: z.string().optional(),
	recording: z.boolean().optional(),
	startedAt: z.number().optional(),
	mic: z.enum(["on", "off"]).optional(),
	laser: z.boolean().optional(),
	processing: z.array(z.string()).optional(),
	lastOutcome: z
		.discriminatedUnion("status", [
			z.object({ status: z.literal("saved"), name: z.string() }),
			z.object({ status: z.literal("failed"), reason: z.string() }),
		])
		.optional(),
});

const SOURCES = z.object({
	containers: z.array(
		z.object({ name: z.string(), project: z.string().optional() }),
	),
	error: z.string().optional(),
});

const AGENT_PICK = z.object({
	agent: z.string().min(1),
	model: z.string().min(1).optional(),
	effort: z.string().min(1).optional(),
});

const AUTO_SEND_UPDATE = z.object({
	enabled: z.boolean().optional(),
	agent: AGENT_PICK.nullable().optional(),
});

const PROCESSED_BODY = z.object({
	name: z.string().min(1),
	dir: z.string().optional(),
});

const OPEN = z.object({
	name: z.string().min(1),
	randomNames: z.boolean().optional(),
	url: z.string().min(1),
	docker: z.array(z.string()),
	tails: z.array(z.string()),
	logs: z.array(z.string()).optional(),
	autoSend: z
		.object({
			enabled: z.boolean(),
			agent: AGENT_PICK.nullable(),
		})
		.optional(),
});
