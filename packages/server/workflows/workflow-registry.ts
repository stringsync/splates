import type { IdProvider } from "core/id";
import type { WallClock } from "core/time";
import { fail } from "../exit";
import type { Collection, Document, Storage } from "../storage";
import { diffWorkflowVersions, isValidWorkflowName, paginate } from "./parse";
import type {
	Page,
	PageOptions,
	WorkflowNote,
	WorkflowTemplate,
	WorkflowVersion,
	WorkflowVersionDiff,
} from "./types";
import type { WorkflowLoader } from "./workflow-loader";

/**
 * Manages persisted workflow template metadata, auto-version snapshots
 * (`v1..vN`), step diffs, and workflow/version notes inside project storage.
 */
export class WorkflowRegistry {
	private readonly indexDoc: Document<WorkflowIndexFile>;
	private readonly notesCollection: Collection;

	constructor(
		private readonly rootStorage: Storage,
		private readonly deps: WorkflowRegistryDeps,
	) {
		this.indexDoc = rootStorage.document<WorkflowIndexFile>("index.json");
		this.notesCollection = rootStorage.collection("notes");
	}

	/** Reads the workflow metadata index map. */
	async readIndex(): Promise<WorkflowIndexFile> {
		return (await this.indexDoc.read()) ?? { definitions: {} };
	}

	/** Reads a single recorded version snapshot, or null when missing. */
	async readVersion(
		name: string,
		version: number,
	): Promise<WorkflowVersion | null> {
		const raw = await this.versionsCollection(name)
			.read(`v${version}.json`)
			.catch(() => null);
		if (raw === null) {
			return null;
		}
		try {
			return JSON.parse(raw) as WorkflowVersion;
		} catch {
			return null;
		}
	}

	/** Reads a recorded version (`version` defaults to the latest). */
	async getVersion(
		workflow: string,
		version?: number,
	): Promise<WorkflowVersion | null> {
		if (!isValidWorkflowName(workflow)) {
			return null;
		}
		if (version !== undefined) {
			return this.readVersion(workflow, version);
		}
		const index = await this.readIndex();
		const record = index.definitions[workflow];
		if (record === undefined || record.latestVersion < 1) {
			return null;
		}
		return this.readVersion(workflow, record.latestVersion);
	}

	/** Lists recorded versions of `workflow` newest-first with cursor/limit pagination. */
	async listVersions(
		workflow: string,
		opts: PageOptions = {},
	): Promise<Page<WorkflowVersion>> {
		if (!isValidWorkflowName(workflow)) {
			return paginate([], opts);
		}
		const col = this.versionsCollection(workflow);
		const versions = await readJsonEntries<WorkflowVersion>(col, (file) =>
			/^v\d+\.json$/.test(file),
		);
		versions.sort((left, right) => right.version - left.version);
		return paginate(versions, opts);
	}

	/** Computes a step-level diff between two recorded versions of `workflow`. */
	async diffVersions(
		workflow: string,
		fromVersion: number,
		toVersion: number,
	): Promise<WorkflowVersionDiff> {
		const from = await this.getVersion(workflow, fromVersion);
		if (from === null) {
			fail(
				"not_found",
				`workflow '${workflow}' has no version v${fromVersion}`,
				{
					workflow,
					version: fromVersion,
				},
			);
		}
		const to = await this.getVersion(workflow, toVersion);
		if (to === null) {
			fail("not_found", `workflow '${workflow}' has no version v${toVersion}`, {
				workflow,
				version: toVersion,
			});
		}
		return diffWorkflowVersions(from, to);
	}

	/** Loads `name` from disk and snapshots `v(N+1)` if its content hash changed. */
	async syncWorkflow(
		name: string,
		summary?: string,
	): Promise<WorkflowVersion | null> {
		const template = await this.deps.loader.load(name);
		if (template === null) {
			return null;
		}
		return this.syncTemplate(template, summary);
	}

	/** Snapshots `template` as `v(N+1)` whenever its content hash differs from the newest recorded version. */
	async syncTemplate(
		template: WorkflowTemplate,
		summary?: string,
	): Promise<WorkflowVersion> {
		const index = await this.readIndex();
		const existing = index.definitions[template.name];
		if (existing !== undefined && existing.latestHash === template.hash) {
			const recorded = await this.readVersion(
				template.name,
				existing.latestVersion,
			);
			if (recorded !== null) {
				return recorded;
			}
		}

		const nextVersion = (existing?.latestVersion ?? 0) + 1;
		const now = new Date(this.deps.clock.now()).toISOString();
		const commit = await this.deps.headCommit().catch(() => null);
		const snapshot: WorkflowVersion = {
			workflow: template.name,
			version: nextVersion,
			hash: template.hash,
			description: template.description,
			paths: template.paths,
			group: template.group,
			steps: template.steps,
			scripts: template.scripts,
			assets: template.assets,
			commit,
			summary: summary?.trim() || null,
			createdAt: now,
		};
		await this.versionsCollection(template.name).write(
			`v${nextVersion}.json`,
			JSON.stringify(snapshot, null, "\t"),
		);
		index.definitions[template.name] = {
			name: template.name,
			description: template.description,
			paths: template.paths,
			group: template.group,
			latestVersion: nextVersion,
			latestHash: template.hash,
			updatedAt: now,
		};
		await this.indexDoc.write(index);
		return snapshot;
	}

	/** Records a note attached to `workflow` as a whole (`version: null`) or to a specific version. */
	async addNote(input: RegistryNoteInput): Promise<WorkflowNote> {
		const body = input.body.trim();
		if (body === "") {
			fail("usage", "workflow note cannot be empty");
		}
		if (!isValidWorkflowName(input.workflow)) {
			fail("usage", `invalid workflow name '${input.workflow}'`, {
				workflow: input.workflow,
			});
		}
		await this.syncWorkflow(input.workflow);
		const index = await this.readIndex();
		if (index.definitions[input.workflow] === undefined) {
			fail("not_found", `unknown workflow '${input.workflow}'`, {
				workflow: input.workflow,
			});
		}
		const version = input.version ?? null;
		if (
			version !== null &&
			(await this.readVersion(input.workflow, version)) === null
		) {
			fail(
				"not_found",
				`workflow '${input.workflow}' has no version v${version}`,
				{ workflow: input.workflow, version },
			);
		}
		const note: WorkflowNote = {
			id: this.deps.ids.next(),
			workflow: input.workflow,
			version,
			body,
			author: input.author ?? null,
			runId: input.runId ?? null,
			createdAt: new Date(this.deps.clock.now()).toISOString(),
		};
		await this.notesCollection.write(
			`${note.id}.json`,
			JSON.stringify(note, null, "\t"),
		);
		return note;
	}

	/** Reads every stored note across all workflows. */
	readAllNotes(): Promise<WorkflowNote[]> {
		return readJsonEntries<WorkflowNote>(this.notesCollection, (file) =>
			file.endsWith(".json"),
		);
	}

	/** Lists notes for `workflow` newest-first, optionally filtered by version, with pagination. */
	async listNotes(
		workflow: string,
		opts: RegistryListNotesOptions = {},
	): Promise<Page<WorkflowNote>> {
		const all = (await this.readAllNotes())
			.filter((note) => {
				if (note.workflow !== workflow) {
					return false;
				}
				if (opts.version !== undefined && note.version !== opts.version) {
					return false;
				}
				return true;
			})
			.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
		return paginate(all, opts);
	}

	private versionsCollection(name: string): Collection {
		return this.rootStorage.collection(`versions/${name}`);
	}
}

/** Reads and parses every JSON entry in `collection` whose filename passes `match`. */
export async function readJsonEntries<T>(
	collection: Collection,
	match: (name: string) => boolean,
): Promise<T[]> {
	const names = await collection.list();
	const items: T[] = [];
	for (const file of names) {
		if (!match(file)) {
			continue;
		}
		const raw = await collection.read(file).catch(() => null);
		if (raw !== null) {
			try {
				items.push(JSON.parse(raw) as T);
			} catch {
				// Ignore corrupted entries rather than failing the listing.
			}
		}
	}
	return items;
}

interface WorkflowRegistryDeps {
	loader: WorkflowLoader;
	clock: WallClock;
	ids: IdProvider;
	headCommit: () => Promise<string | null>;
}

interface RegistryNoteInput {
	workflow: string;
	version?: number | null;
	body: string;
	author?: string | null;
	runId?: string | null;
}

interface RegistryListNotesOptions extends PageOptions {
	version?: number | null;
}

interface WorkflowIndexRecord {
	name: string;
	description: string;
	paths: string[];
	group: string | null;
	latestVersion: number;
	latestHash: string;
	updatedAt: string;
}

interface WorkflowIndexFile {
	definitions: Record<string, WorkflowIndexRecord>;
}
