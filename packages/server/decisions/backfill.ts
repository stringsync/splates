import { Database } from "bun:sqlite";
import { basename } from "node:path";
import type { Logger } from "core/log";
import type { Fs, Ps } from "core/system";
import { SqliteStorage, type Storage } from "../storage";
import type { DecisionsStore } from "./decisions-store";
import {
	extractConversationLogDecisions,
	extractFinishedTaskDecisions,
	parseTrustDecisionLine,
} from "./extract";
import {
	parseReplicatedDecisionLine,
	ReplicatedDecisionsLog,
} from "./replicated-decisions-log";
import type { BackfillSummary, DecisionRecord } from "./types";

interface BackfillOptions {
	store: DecisionsStore;
	/** Splates home directory (e.g. `~/.splates` or `SPLATES_HOME`). */
	home: string;
	fs: Fs;
	/** Process access needed when mirroring missing history into project `state.db` logs. */
	ps?: Ps;
	log?: Logger;
}

/**
 * Re-indexes every decision from one project's replicated `decisions.jsonl`
 * log into the local FTS5 `DecisionsStore`, rewriting the project root to
 * `project` so restores onto a different checkout path still match locally.
 */
export async function importProjectDecisions(
	storage: Storage,
	project: string,
	store: DecisionsStore,
): Promise<number> {
	const records = await new ReplicatedDecisionsLog(storage).readAll();
	if (records.length === 0) {
		return 0;
	}
	const localized = records.map((record) => ({ ...record, project }));
	return store.record(localized);
}

/**
 * Idempotently backfills existing user decisions into `store` from:
 * 1. `<home>/trust-decisions.jsonl` (strictly read-only; never modified or deleted),
 * 2. Every project's `state.db` replicated `decisions.jsonl` log, `finished/*.md`
 *    `Decision:` bullets, archived finished files, and retained `conversations/*.jsonl`.
 * When `ps` is provided, also mirrors any missing per-project decisions into that
 * project's replicated `decisions.jsonl` log so R2 holds complete history.
 */
export async function backfillDecisions(
	opts: BackfillOptions,
): Promise<BackfillSummary> {
	let trustDecisions = 0;
	let finishedTasks = 0;
	let conversations = 0;
	let replicated = 0;
	let mirrored = 0;

	const trustRecords: DecisionRecord[] = [];
	const trustPath = `${opts.home}/trust-decisions.jsonl`;
	if (await opts.fs.exists(trustPath)) {
		const raw = await opts.fs.read(trustPath).catch(() => "");
		for (const line of raw.split("\n")) {
			const record = parseTrustDecisionLine(line);
			if (record !== null) {
				trustRecords.push(record);
			}
		}
		trustDecisions = opts.store.record(trustRecords);
	}

	const projectNames = await readProjectIdMap(opts.fs, opts.home);
	const projectsDir = `${opts.home}/projects`;
	if (await opts.fs.exists(projectsDir)) {
		const entries = await opts.fs.readdir(projectsDir).catch(() => []);
		for (const id of entries) {
			const dir = `${projectsDir}/${id}`;
			const registeredRoot = projectNames.get(id);
			const project = registeredRoot ?? id;
			const dbPath = `${dir}/state.db`;
			const projectRecords: DecisionRecord[] = [];
			let existingReplicatedIds = new Set<string>();
			let supportsMirror = false;

			if (await opts.fs.exists(dbPath)) {
				const fromDb = backfillProjectDb(
					dbPath,
					project,
					registeredRoot !== undefined,
					opts.store,
					opts.log,
				);
				finishedTasks += fromDb.finishedTasks;
				conversations += fromDb.conversations;
				replicated += fromDb.replicated;
				existingReplicatedIds = fromDb.replicatedIds;
				supportsMirror = fromDb.hasChangesTable;
				projectRecords.push(...fromDb.derivedRecords);
			}

			const archiveDir = `${dir}/archive/finished`;
			if (await opts.fs.exists(archiveDir)) {
				const files = await opts.fs.readdir(archiveDir).catch(() => []);
				const archivedBatch: DecisionRecord[] = [];
				for (const file of files) {
					if (!file.endsWith(".md")) {
						continue;
					}
					const text = await opts.fs
						.read(`${archiveDir}/${file}`)
						.catch(() => null);
					if (text === null) {
						continue;
					}
					archivedBatch.push(
						...extractFromFinishedMarkdown(project, file, text),
					);
				}
				finishedTasks += opts.store.record(archivedBatch);
				projectRecords.push(...archivedBatch);
			}

			if (registeredRoot !== undefined) {
				for (const record of trustRecords) {
					if (matchesProject(record.project, registeredRoot)) {
						projectRecords.push(record);
					}
				}
			}

			// Open state.db read-write only when missing IDs actually need mirroring so
			// repeated runs stay read-only and never trigger unnecessary replica churn.
			if (
				opts.ps !== undefined &&
				supportsMirror &&
				projectRecords.length > 0
			) {
				const missing = projectRecords.filter(
					(record) => !existingReplicatedIds.has(record.id),
				);
				if (missing.length > 0) {
					mirrored += await mirrorMissingToProjectDb(
						dbPath,
						missing,
						opts.fs,
						opts.ps,
						opts.log,
					);
				}
			}
		}
	}

	return {
		trustDecisions,
		finishedTasks,
		conversations,
		replicated,
		mirrored,
		totalIndexed: opts.store.count(),
	};
}

interface ProjectDbScan {
	finishedTasks: number;
	conversations: number;
	replicated: number;
	replicatedIds: Set<string>;
	derivedRecords: DecisionRecord[];
	hasChangesTable: boolean;
}

function backfillProjectDb(
	dbPath: string,
	project: string,
	hasRegisteredRoot: boolean,
	store: DecisionsStore,
	log?: Logger,
): ProjectDbScan {
	let finishedTasks = 0;
	let conversations = 0;
	let replicated = 0;
	const replicatedIds = new Set<string>();
	const derivedRecords: DecisionRecord[] = [];
	let hasChangesTable = false;
	let db: Database | null = null;
	try {
		// Open strictly read-only so backfill never locks or mutates live project databases.
		db = new Database(dbPath, { readonly: true });

		const changesTable = db
			.query(
				"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'changes'",
			)
			.get() as { name: string } | null;
		hasChangesTable = changesTable !== null;

		const replicatedRows = db
			.query(
				"SELECT line FROM entries WHERE log = 'decisions.jsonl' AND segment IS NULL ORDER BY id ASC",
			)
			.all() as { line: string }[];
		const replicatedBatch: DecisionRecord[] = [];
		for (const row of replicatedRows) {
			const record = parseReplicatedDecisionLine(row.line);
			if (record !== null) {
				replicatedIds.add(record.id);
				replicatedBatch.push(
					hasRegisteredRoot ? { ...record, project } : record,
				);
			}
		}
		replicated = store.record(replicatedBatch);

		const finishedRows = db
			.query(
				"SELECT key, CAST(data AS TEXT) AS text FROM kv WHERE key LIKE 'finished/%.md'",
			)
			.all() as { key: string; text: string }[];
		const finishedBatch: DecisionRecord[] = [];
		for (const row of finishedRows) {
			finishedBatch.push(
				...extractFromFinishedMarkdown(project, basename(row.key), row.text),
			);
		}
		finishedTasks = store.record(finishedBatch);
		derivedRecords.push(...finishedBatch);

		const convLogs = db
			.query(
				"SELECT DISTINCT log FROM entries WHERE log LIKE 'conversations/%.jsonl'",
			)
			.all() as { log: string }[];
		const convBatch: DecisionRecord[] = [];
		const selectLines = db.query(
			"SELECT line FROM entries WHERE log = ? ORDER BY id ASC",
		);
		for (const { log: logName } of convLogs) {
			const rows = selectLines.all(logName) as { line: string }[];
			const conversationId = basename(logName, ".jsonl");
			convBatch.push(
				...extractConversationLogDecisions({
					project,
					conversationId,
					lines: rows.map((row) => row.line),
				}),
			);
		}
		conversations = store.record(convBatch);
		derivedRecords.push(...convBatch);
	} catch (error) {
		log?.error(`decisions backfill skipped ${dbPath}: ${String(error)}`);
	} finally {
		db?.close();
	}
	return {
		finishedTasks,
		conversations,
		replicated,
		replicatedIds,
		derivedRecords,
		hasChangesTable,
	};
}

async function mirrorMissingToProjectDb(
	dbPath: string,
	missing: readonly DecisionRecord[],
	fs: Fs,
	ps: Ps,
	log?: Logger,
): Promise<number> {
	let storage: SqliteStorage | null = null;
	try {
		storage = SqliteStorage.open(dbPath, { fs, ps, log });
		return await new ReplicatedDecisionsLog(storage).append(missing);
	} catch (error) {
		log?.error(`could not mirror decisions into ${dbPath}: ${String(error)}`);
		return 0;
	} finally {
		storage?.dispose();
	}
}

function matchesProject(
	storedProject: string,
	registeredRoot: string,
): boolean {
	const left = storedProject.replace(/\/+$/, "").toLowerCase();
	const right = registeredRoot.replace(/\/+$/, "").toLowerCase();
	return left === right || basename(left) === basename(right);
}

function extractFromFinishedMarkdown(
	project: string,
	fileName: string,
	raw: string,
): DecisionRecord[] {
	const key = fileName.replace(/\.md$/, "");
	const meta = parseFrontmatter(raw);
	const task = meta.slug ?? meta.task ?? null;
	const endedAt = meta.endedAt ?? timestampFromKey(key);
	return extractFinishedTaskDecisions({
		project,
		key,
		task,
		endedAt,
		planText: meta.body,
	});
}

function parseFrontmatter(raw: string): {
	slug: string | null;
	task: string | null;
	endedAt: string | null;
	body: string;
} {
	const normalized = raw.replace(/\r\n/g, "\n");
	if (!normalized.startsWith("---\n")) {
		return { slug: null, task: null, endedAt: null, body: normalized };
	}
	const end = normalized.indexOf("\n---\n", 4);
	if (end === -1) {
		return { slug: null, task: null, endedAt: null, body: normalized };
	}
	const header = normalized.slice(4, end);
	const body = normalized.slice(end + 5);
	const field = (name: string): string | null => {
		const match = new RegExp(`^${name}:[ \\t]*(.+)$`, "m").exec(header);
		if (match?.[1] === undefined) {
			return null;
		}
		return match[1].trim().replace(/^["']|["']$/g, "");
	};
	return {
		slug: field("slug"),
		task: field("task") ?? field("name"),
		endedAt: field("endedAt"),
		body,
	};
}

function timestampFromKey(key: string): string {
	const suffix = key.split("-").at(-1);
	const ms = suffix !== undefined ? Number(suffix) : Number.NaN;
	return Number.isFinite(ms) && ms > 1_000_000_000_000
		? new Date(ms).toISOString()
		: "";
}

async function readProjectIdMap(
	fs: Fs,
	home: string,
): Promise<Map<string, string>> {
	const map = new Map<string, string>();
	const registryPath = `${home}/projects.json`;
	if (!(await fs.exists(registryPath))) {
		return map;
	}
	try {
		const parsed = JSON.parse(await fs.read(registryPath)) as {
			ids?: Record<string, string>;
		};
		for (const [root, id] of Object.entries(parsed.ids ?? {})) {
			if (typeof id === "string" && id !== "") {
				map.set(id, root);
			}
		}
	} catch {
		return map;
	}
	return map;
}
