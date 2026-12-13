import { basename, dirname } from "node:path";
import type { Resource } from "core/disposable";
import type { Fs, Ps } from "core/system";
import { ownsConversationAttached } from "../artifacts";
import type { ExhaustedPlans } from "../autopick";
import { ConversationRoutes, type Conversations } from "../conversations";
import { fail } from "../exit";
import { continuedReference, needs } from "../plans";
import { Everywhere, GENERAL, GENERAL_NAME } from "../projects";
import type { Snapshot } from "../tasks";
import { LocalMediaStore, UploadRoutes } from "../uploads";
import {
	type EventSink,
	eventStream,
	fileStreamResponse,
	isLocal,
	MEDIA_TYPES,
	refuse,
	revealCommand,
} from "./host-gate";
import type { Handler, ProjectHeard, Served } from "./project";
import { QuotaHandoffWatch } from "./quota-handoff-watch";
import type { Behind, Release, Stuck } from "./release";
import { body } from "./shared";

/** What the server needs to construct General before its release feed exists. */
export interface GeneralOptions {
	conversations: Conversations;
	root: string;
	scratchRoot: string;
}

/** The release and slot metadata General's static snapshot shares with projects. */
interface GeneralSettings {
	fs: Fs;
	ps?: Ps;
	release: () => Release | null;
	behind: () => Behind | null;
	stuck?: () => Stuck | null;
	unbuilt: boolean;
	slot: Snapshot["slot"];
	/** The registered project `slug` names, served, as a request's `?project=` reaches it. */
	projectNamed: (slug: string) => Promise<Served>;
	/** Shared exhausted-plan tracker for automatic quota handoff; absent disables auto-handoff here. */
	exhaustedPlans?: ExhaustedPlans;
	/** User splates home directory (`~/.splates`), for Autopick rules and roster. */
	splatesHome?: string;
	log?: { error(message: string): void };
}

/** The shared conversation handlers exposed on a General, assigned from `talks`. */
export interface General
	extends Omit<Pick<ConversationRoutes, keyof ConversationRoutes>, "listen"> {}

/** The machine's projectless conversations, shown as one global destination. */
export class General {
	readonly talks: ConversationRoutes;
	readonly startUpload: Handler;
	readonly uploadChunk: Handler;
	readonly completeUpload: Handler;
	readonly cancelUpload: Handler;
	readonly startAutopick: Handler;
	readonly snapshot: Handler;
	readonly events: Handler;
	readonly file: Handler;
	readonly revealFile: Handler;
	readonly continueConversation: Handler;
	private readonly listeners = new Set<EventSink>();
	private readonly stopQuotaHandoff: (() => void) | null;

	constructor(
		readonly conversations: Conversations,
		readonly root: string,
		readonly scratchRoot: string,
		private readonly opts: GeneralSettings,
	) {
		const media = new LocalMediaStore(opts.fs, `${root}/media`);
		conversations.setMedia(media);
		void media.prune().catch(() => {});
		const uploadRoutes = new UploadRoutes(media);
		this.startUpload = uploadRoutes.startUpload;
		this.uploadChunk = uploadRoutes.uploadChunk;
		this.completeUpload = uploadRoutes.completeUpload;
		this.cancelUpload = uploadRoutes.cancelUpload;
		this.talks = new ConversationRoutes(
			null,
			conversations,
			Everywhere.onlyHere(this.root, conversations),
			scratchRoot,
			undefined,
			media,
		);
		Object.assign(this, this.talks);
		this.startAutopick = this.talks.startConversation;
		this.snapshot = async (request) =>
			Response.json({
				...(await this.current()),
				local: isLocal(request.headers.get("host") ?? ""),
				platform: this.opts.ps?.platform ?? process.platform,
			});
		this.events = async () => eventStream(this.listeners);
		this.file = async (request) => {
			const params = new URL(request.url).searchParams;
			const path = params.get("path") ?? "";
			const type = MEDIA_TYPES[path.split(".").at(-1)?.toLowerCase() ?? ""];
			const allowed =
				ownsConversationAttached(this.conversations.dir, path) ||
				media.owns(path);
			const stat = allowed
				? await this.opts.fs.stat(path).catch(() => null)
				: null;
			if (stat === null || stat.isDirectory()) {
				return refuse(404, "not_found", `nothing here shows ${path}`);
			}
			return fileStreamResponse(
				request,
				path,
				stat.size,
				this.opts.fs,
				type,
				{},
			);
		};
		this.revealFile = async (request) => {
			if (!isLocal(request.headers.get("host") ?? "")) {
				return refuse(
					403,
					"forbidden",
					"revealing files is only available on this machine",
				);
			}
			const { path } = await body(request);
			const target = typeof path === "string" ? path : "";
			const allowed =
				ownsConversationAttached(this.conversations.dir, target) ||
				media.owns(target);
			if (!allowed || !(await this.opts.fs.exists(target).catch(() => false))) {
				return refuse(404, "not_found", `nothing here shows ${target}`);
			}
			const ps = this.opts.ps;
			const platform = ps?.platform ?? process.platform;
			const argv = revealCommand(platform, target, dirname(target));
			if (argv === null || ps === undefined) {
				return refuse(
					501,
					"unsupported",
					`revealing files is not supported on ${platform}`,
				);
			}
			const { exitCode } = await ps
				.spawnCapture(argv)
				.catch(() => ({ exitCode: null }));
			if (exitCode !== 0) {
				return refuse(
					503,
					"reveal_failed",
					`\`${argv[0]}\` could not reveal ${basename(target)}`,
				);
			}
			return new Response(null, { status: 204 });
		};
		this.continueConversation = (request) => this.continueIn(request);
		this.stopQuotaHandoff =
			this.opts.exhaustedPlans !== undefined &&
			this.opts.splatesHome !== undefined
				? QuotaHandoffWatch.beginForGeneral(
						conversations,
						this.opts.exhaustedPlans,
						{
							fs: this.opts.fs,
							home: this.opts.splatesHome,
							log: this.opts.log ?? { error: () => {} },
						},
					)
				: null;
	}

	/**
	 * Carries the General conversation the path names on in the project the
	 * body names, for work that changes its repository: a new conversation in
	 * that project's main tree, on the same agent and settings, told to read
	 * what was said here. The General one stays as it is.
	 */
	private async continueIn(request: Request): Promise<Response> {
		const id = new URL(request.url).pathname.split("/")[3] ?? "";
		const from = await this.conversations.find(id);
		const { project: slug } = await body(request);
		if (typeof slug !== "string" || slug === "" || slug === GENERAL) {
			fail("usage", "name the project to continue in", { project: slug });
		}
		const project = await this.opts.projectNamed(slug);
		if (project.conversations === null) {
			fail("not_found", `conversations are off in '${slug}'`, {
				project: slug,
			});
		}
		const transcript = await from.keepTranscript();
		const { agent, settings } = from.state;
		const offered = new Set(
			((await project.conversations.settings())[agent] ?? []).map(
				({ id }) => id,
			),
		);
		const started = await project.conversations.start(agent, {
			task: null,
			cwd: project.root,
			settings: Object.fromEntries(
				settings
					.filter((each) => offered.has(each.id))
					.map((each) => [each.id, each.current]),
			),
			assigned: true,
		});
		void started.prompt(continuedReference(transcript)).catch(() => {});
		return Response.json({ project: slug, id: started.id });
	}

	current(): Promise<Snapshot> {
		return Promise.resolve({
			project: GENERAL,
			repo: GENERAL_NAME,
			path: this.root,
			root: this.root,
			worktreeRoot: this.scratchRoot,
			taskStalenessMs: 0,
			todos: [],
			lanes: [],
			laneNames: [],
			tasks: [],
			creds: [],
			trunk: "scratch",
			release: this.opts.release(),
			behind: this.opts.behind(),
			stuck: this.opts.stuck?.() ?? null,
			unbuilt: this.opts.unbuilt,
			slot: this.opts.slot,
		});
	}

	async waiting(): Promise<number> {
		return (await this.needing()).rows.filter(
			({ need }) => need.kind === "waiting",
		).length;
	}

	async needing() {
		return {
			rows: needs({
				tasks: [],
				conversations: (await this.conversations.list()).map(
					({ state }) => state,
				),
			}),
			lanes: [],
		};
	}

	listen(heard: ProjectHeard): Resource {
		return { dispose: this.talks.listen(heard) };
	}

	disposeAsync(): Promise<void> {
		this.stopQuotaHandoff?.();
		return this.talks.disposeAsync();
	}
}
