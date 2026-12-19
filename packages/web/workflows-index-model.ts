import type {
	WorkflowRun,
	WorkflowSummary,
} from "@splates/server/workflows/browser";
import { Disposer, type Resource } from "core/disposable";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { WORKFLOW_BUS } from "./workflow-bus";
import { DEFAULT_WORKFLOWS_API, type WorkflowsApi } from "./workflows-format";

export type WorkflowsTab = "all" | "live" | "one-offs";

const WORKFLOWS_PAGE_SIZE = 20;
const ONE_OFFS_PAGE_SIZE = 10;

type ChangedEvents = { changed: undefined };

/** Reactive state and paginated fetches for the Workflows index page. */
export class WorkflowsIndexModel implements Eventful<ChangedEvents> {
	readonly #dispatcher = new Dispatcher<ChangedEvents>();
	readonly events = this.#dispatcher.events;
	readonly #api: WorkflowsApi;

	tab: WorkflowsTab = "all";
	loading = true;
	error: string | null = null;
	templates: WorkflowSummary[] = [];
	templatesTotal = 0;
	templatesCursor: string | null = null;
	loadingMoreTemplates = false;
	liveRuns: WorkflowRun[] = [];
	liveTotal = 0;
	liveCursor: string | null = null;
	loadingMoreLive = false;
	oneOffs: WorkflowRun[] = [];
	oneOffsTotal = 0;
	oneOffsCursor: string | null = null;
	loadingMoreOneOffs = false;
	#generation = 0;

	constructor(api: WorkflowsApi = DEFAULT_WORKFLOWS_API) {
		this.#api = api;
	}

	/** Loads the current tab and subscribes to live workflow SSE updates. */
	attach(): Resource {
		const disposer = new Disposer();
		void this.reload();
		disposer.defer(
			WORKFLOW_BUS.events.on("changed", () => {
				void this.reload(false);
			}),
		);
		disposer.defer(
			WORKFLOW_BUS.events.on("open", (again) => {
				if (again) {
					void this.reload(false);
				}
			}),
		);
		return disposer;
	}

	/** Switches the active filter tab and reloads its first page. */
	setTab(next: WorkflowsTab): void {
		if (this.tab === next) {
			return;
		}
		this.tab = next;
		void this.reload(true);
	}

	/** Fetches the first page for the current tab. */
	async reload(showLoading = true): Promise<void> {
		const generation = ++this.#generation;
		const activeTab = this.tab;
		if (showLoading) {
			this.loading = true;
		}
		this.error = null;
		this.#notify();
		try {
			if (activeTab === "one-offs") {
				const [oneOffPage, allPage, livePage] = await Promise.all([
					this.#api.listWorkflows({
						tab: "one-offs",
						limit: ONE_OFFS_PAGE_SIZE,
					}),
					this.#api.listWorkflows({ tab: "all", limit: WORKFLOWS_PAGE_SIZE }),
					this.#api.listWorkflows({ tab: "live", limit: 1 }),
				]);
				if (generation !== this.#generation) {
					return;
				}
				if (oneOffPage.tab === "one-offs") {
					this.oneOffs = oneOffPage.items;
					this.oneOffsTotal = oneOffPage.total;
					this.oneOffsCursor = oneOffPage.nextCursor;
				}
				if (allPage.tab === "all") {
					this.templates = allPage.items;
					this.templatesTotal = allPage.total;
					this.templatesCursor = allPage.nextCursor;
				}
				this.liveTotal = livePage.total;
			} else if (activeTab === "live") {
				const [livePage, allPage, oneOffPage] = await Promise.all([
					this.#api.listWorkflows({ tab: "live", limit: WORKFLOWS_PAGE_SIZE }),
					this.#api.listWorkflows({ tab: "all", limit: WORKFLOWS_PAGE_SIZE }),
					this.#api.listWorkflows({ tab: "one-offs", limit: 1 }),
				]);
				if (generation !== this.#generation) {
					return;
				}
				if (livePage.tab === "live") {
					this.liveRuns = livePage.items;
					this.liveTotal = livePage.total;
					this.liveCursor = livePage.nextCursor;
				}
				if (allPage.tab === "all") {
					this.templates = allPage.items;
					this.templatesTotal = allPage.total;
					this.templatesCursor = allPage.nextCursor;
				}
				this.oneOffsTotal = oneOffPage.total;
			} else {
				const [allPage, livePage, oneOffPage] = await Promise.all([
					this.#api.listWorkflows({ tab: "all", limit: WORKFLOWS_PAGE_SIZE }),
					this.#api.listWorkflows({ tab: "live", limit: 1 }),
					this.#api.listWorkflows({
						tab: "one-offs",
						limit: ONE_OFFS_PAGE_SIZE,
					}),
				]);
				if (generation !== this.#generation) {
					return;
				}
				if (allPage.tab === "all") {
					this.templates = allPage.items;
					this.templatesTotal = allPage.total;
					this.templatesCursor = allPage.nextCursor;
				}
				this.liveTotal = livePage.total;
				if (oneOffPage.tab === "one-offs") {
					this.oneOffs = oneOffPage.items;
					this.oneOffsTotal = oneOffPage.total;
					this.oneOffsCursor = oneOffPage.nextCursor;
				}
			}
		} catch (err) {
			if (generation !== this.#generation) {
				return;
			}
			this.error = messageOf(err);
		} finally {
			if (generation === this.#generation) {
				this.loading = false;
				this.#notify();
			}
		}
	}

	/** Appends the next paginated slice of workflow templates. */
	async loadMoreTemplates(): Promise<void> {
		if (this.templatesCursor === null || this.loadingMoreTemplates) {
			return;
		}
		this.loadingMoreTemplates = true;
		this.#notify();
		try {
			const next = await this.#api.listWorkflows({
				tab: "all",
				cursor: this.templatesCursor,
				limit: WORKFLOWS_PAGE_SIZE,
			});
			if (next.tab === "all") {
				const seen = new Set(this.templates.map((item) => item.name));
				this.templates = [
					...this.templates,
					...next.items.filter((item) => !seen.has(item.name)),
				];
				this.templatesCursor = next.nextCursor;
			}
		} finally {
			this.loadingMoreTemplates = false;
			this.#notify();
		}
	}

	/** Appends the next paginated slice of live workflow runs. */
	async loadMoreLiveRuns(): Promise<void> {
		if (this.liveCursor === null || this.loadingMoreLive) {
			return;
		}
		this.loadingMoreLive = true;
		this.#notify();
		try {
			const next = await this.#api.listWorkflows({
				tab: "live",
				cursor: this.liveCursor,
				limit: WORKFLOWS_PAGE_SIZE,
			});
			if (next.tab === "live") {
				const seen = new Set(this.liveRuns.map((item) => item.id));
				this.liveRuns = [
					...this.liveRuns,
					...next.items.filter((item) => !seen.has(item.id)),
				];
				this.liveCursor = next.nextCursor;
			}
		} finally {
			this.loadingMoreLive = false;
			this.#notify();
		}
	}

	/** Appends the next paginated slice of one-off runs. */
	async loadMoreOneOffs(): Promise<void> {
		if (this.oneOffsCursor === null || this.loadingMoreOneOffs) {
			return;
		}
		this.loadingMoreOneOffs = true;
		this.#notify();
		try {
			const next = await this.#api.listWorkflows({
				tab: "one-offs",
				cursor: this.oneOffsCursor,
				limit: ONE_OFFS_PAGE_SIZE,
			});
			if (next.tab === "one-offs") {
				const seen = new Set(this.oneOffs.map((item) => item.id));
				this.oneOffs = [
					...this.oneOffs,
					...next.items.filter((item) => !seen.has(item.id)),
				];
				this.oneOffsCursor = next.nextCursor;
			}
		} finally {
			this.loadingMoreOneOffs = false;
			this.#notify();
		}
	}

	#notify(): void {
		this.#dispatcher.dispatch("changed");
	}
}
