import type {
	WorkflowDetail,
	WorkflowNote,
	WorkflowRun,
	WorkflowVersion,
	WorkflowVersionDiff,
} from "@splates/server/workflows/browser";
import { Disposer, type Resource } from "core/disposable";
import { messageOf } from "core/error";
import { Dispatcher, type Eventful } from "core/events";
import { WORKFLOW_BUS } from "./workflow-bus";
import { DEFAULT_WORKFLOWS_API, type WorkflowsApi } from "./workflows-format";

const VERSIONS_PAGE_SIZE = 6;
const NOTES_PAGE_SIZE = 5;
const RUNS_PAGE_SIZE = 10;

type ChangedEvents = { changed: undefined };

/** Reactive state and paginated fetches for a single versioned workflow detail page. */
export class WorkflowDetailModel implements Eventful<ChangedEvents> {
	readonly #dispatcher = new Dispatcher<ChangedEvents>();
	readonly events = this.#dispatcher.events;
	readonly #name: string;
	readonly #api: WorkflowsApi;

	detail: WorkflowDetail | null = null;
	loading = true;
	error: string | null = null;
	versions: WorkflowVersion[] = [];
	versionsCursor: string | null = null;
	loadingMoreVersions = false;
	focusedVersion: number | null = null;
	showDiff = false;
	diff: WorkflowVersionDiff | null = null;
	notes: WorkflowNote[] = [];
	notesCursor: string | null = null;
	loadingMoreNotes = false;
	runs: WorkflowRun[] = [];
	runsTotal = 0;
	runsCursor: string | null = null;
	loadingMoreRuns = false;
	runCountsByVersion: Record<number, number> = {};
	#sliceGeneration = 0;

	constructor(name: string, api: WorkflowsApi = DEFAULT_WORKFLOWS_API) {
		this.#name = name;
		this.#api = api;
	}

	/** Loads workflow detail + versions and subscribes to live workflow SSE updates. */
	attach(): Resource {
		const disposer = new Disposer();
		void this.reload(true);
		disposer.defer(
			WORKFLOW_BUS.events.on("changed", (event) => {
				if (event.kind === "sync" || event.workflow === this.#name) {
					void this.reload(false);
				}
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

	/** Reloads workflow summary, version list, and the currently focused version slices. */
	async reload(showLoading = true): Promise<void> {
		if (showLoading) {
			this.loading = true;
		}
		this.error = null;
		this.#notify();
		try {
			const [fetchedDetail, versionPage] = await Promise.all([
				this.#api.getWorkflow(this.#name),
				this.#api.listWorkflowVersions(this.#name, {
					limit: VERSIONS_PAGE_SIZE,
				}),
			]);
			this.detail = fetchedDetail;
			this.versions = versionPage.items;
			this.versionsCursor = versionPage.nextCursor;
			const nextFocused =
				this.focusedVersion !== null &&
				versionPage.items.some((item) => item.version === this.focusedVersion)
					? this.focusedVersion
					: (fetchedDetail.latestVersion?.version ??
						versionPage.items[0]?.version ??
						null);
			this.focusedVersion = nextFocused;
			this.loading = false;
			this.#notify();
			if (nextFocused !== null) {
				await this.loadVersionSlices(nextFocused);
			}
		} catch (err) {
			this.error = messageOf(err);
			this.loading = false;
			this.#notify();
		}
	}

	/** Switches the focused version tab and loads its diff, notes, and runs. */
	focusVersion(version: number): void {
		if (this.focusedVersion === version) {
			return;
		}
		this.focusedVersion = version;
		this.showDiff = false;
		this.#notify();
		void this.loadVersionSlices(version);
	}

	/** Toggles the expanded step diff view for the focused version. */
	toggleDiff(): void {
		this.showDiff = !this.showDiff;
		this.#notify();
	}

	/** Fetches notes, runs, and previous-version diff for `version`. */
	async loadVersionSlices(version: number): Promise<void> {
		const generation = ++this.#sliceGeneration;
		const [notesPage, runsPage, versionDiff] = await Promise.all([
			this.#api.listWorkflowNotes(this.#name, {
				version,
				limit: NOTES_PAGE_SIZE,
			}),
			this.#api.listWorkflowRuns(this.#name, {
				version,
				limit: RUNS_PAGE_SIZE,
			}),
			version > 1
				? this.#api
						.diffWorkflowVersions(this.#name, version - 1, version)
						.catch(() => null)
				: Promise.resolve(null),
		]);
		if (generation !== this.#sliceGeneration) {
			return;
		}
		this.notes = notesPage.items;
		this.notesCursor = notesPage.nextCursor;
		this.runs = runsPage.items;
		this.runsTotal = runsPage.total;
		this.runsCursor = runsPage.nextCursor;
		this.runCountsByVersion = {
			...this.runCountsByVersion,
			[version]: runsPage.total,
		};
		this.diff = versionDiff;
		this.#notify();
	}

	/** Appends the next page of older versions to the version switcher. */
	async loadMoreVersions(): Promise<void> {
		if (this.versionsCursor === null || this.loadingMoreVersions) {
			return;
		}
		this.loadingMoreVersions = true;
		this.#notify();
		try {
			const next = await this.#api.listWorkflowVersions(this.#name, {
				cursor: this.versionsCursor,
				limit: VERSIONS_PAGE_SIZE,
			});
			const seen = new Set(this.versions.map((item) => item.version));
			this.versions = [
				...this.versions,
				...next.items.filter((item) => !seen.has(item.version)),
			];
			this.versionsCursor = next.nextCursor;
		} finally {
			this.loadingMoreVersions = false;
			this.#notify();
		}
	}

	/** Appends the next page of notes for the focused version. */
	async loadMoreNotes(): Promise<void> {
		if (
			this.notesCursor === null ||
			this.focusedVersion === null ||
			this.loadingMoreNotes
		) {
			return;
		}
		this.loadingMoreNotes = true;
		this.#notify();
		try {
			const next = await this.#api.listWorkflowNotes(this.#name, {
				version: this.focusedVersion,
				cursor: this.notesCursor,
				limit: NOTES_PAGE_SIZE,
			});
			const seen = new Set(this.notes.map((item) => item.id));
			this.notes = [
				...this.notes,
				...next.items.filter((item) => !seen.has(item.id)),
			];
			this.notesCursor = next.nextCursor;
		} finally {
			this.loadingMoreNotes = false;
			this.#notify();
		}
	}

	/** Appends the next page of runs for the focused version. */
	async loadMoreRuns(): Promise<void> {
		if (
			this.runsCursor === null ||
			this.focusedVersion === null ||
			this.loadingMoreRuns
		) {
			return;
		}
		this.loadingMoreRuns = true;
		this.#notify();
		try {
			const next = await this.#api.listWorkflowRuns(this.#name, {
				version: this.focusedVersion,
				cursor: this.runsCursor,
				limit: RUNS_PAGE_SIZE,
			});
			const seen = new Set(this.runs.map((item) => item.id));
			this.runs = [
				...this.runs,
				...next.items.filter((item) => !seen.has(item.id)),
			];
			this.runsCursor = next.nextCursor;
		} finally {
			this.loadingMoreRuns = false;
			this.#notify();
		}
	}

	/** Creates a note on the focused version and prepends it to the list. */
	async addNote(body: string): Promise<void> {
		if (this.focusedVersion === null) {
			return;
		}
		const created = await this.#api.addWorkflowNote(this.#name, {
			body,
			version: this.focusedVersion,
		});
		this.notes = [created, ...this.notes];
		this.#notify();
	}

	#notify(): void {
		this.#dispatcher.dispatch("changed");
	}
}
