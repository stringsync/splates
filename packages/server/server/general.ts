import type { Resource } from "core/disposable";
import type { Fs } from "core/system";
import { ownsConversationAttached } from "../artifacts";
import type { ExhaustedPlans } from "../autopick";
import { movedPath } from "../config";
import { ConversationRoutes, type Conversations } from "../conversations";
import { fail } from "../exit";
import { continuedReference, needs } from "../plans";
import { Everywhere, GENERAL, GENERAL_NAME } from "../projects";
import type { Snapshot } from "../tasks";
import {
	type EventSink,
	eventStream,
	fileResponse,
	MEDIA_TYPES,
	refuse,
} from "./http";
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
	readonly startAutopick: Handler;
	readonly snapshot: Handler;
	readonly events: Handler;
	readonly file: Handler;
	readonly continueConversation: Handler;
	private readonly listeners = new Set<EventSink>();
	private readonly stopQuotaHandoff: (() => void) | null;

	constructor(
		readonly conversations: Conversations,
		readonly root: string,
		readonly scratchRoot: string,
		private readonly opts: GeneralSettings,
	) {
		this.talks = new ConversationRoutes(
			null,
			conversations,
			Everywhere.onlyHere(this.root, conversations),
			scratchRoot,
		);
		Object.assign(this, this.talks);
		this.startAutopick = this.talks.startConversation;
		this.snapshot = async () => Response.json(await this.current());
		this.events = async () => eventStream(this.listeners);
		this.file = async (request) => {
			const params = new URL(request.url).searchParams;
			const path = movedPath(params.get("path") ?? "");
			const type = MEDIA_TYPES[path.split(".").at(-1)?.toLowerCase() ?? ""];
			const bytes = ownsConversationAttached(this.conversations.dir, path)
				? await this.opts.fs.readBytes(path).catch(() => null)
				: null;
			if (bytes === null) {
				return refuse(404, "not_found", `nothing here shows ${path}`);
			}
			return fileResponse(request, bytes, type, {});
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
