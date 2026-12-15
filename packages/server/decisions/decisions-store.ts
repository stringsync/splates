import { Database } from "bun:sqlite";
import { Disposer, type Resource } from "core/disposable";
import type { Fs, Ps } from "core/system";
import { splatesHome } from "../config";
import { searchDecisions } from "./search";
import type {
	DecisionHit,
	DecisionRecord,
	DecisionRecorder,
	DecisionSearchOptions,
} from "./types";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS decisions (
	id TEXT PRIMARY KEY,
	at TEXT NOT NULL,
	at_ms INTEGER NOT NULL,
	project TEXT NOT NULL,
	task TEXT,
	kind TEXT NOT NULL,
	source TEXT NOT NULL,
	outcome TEXT NOT NULL,
	question TEXT NOT NULL,
	agent_pick TEXT,
	user_answer TEXT NOT NULL,
	visual_refs TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS decisions_at_ms ON decisions (at_ms DESC);
CREATE INDEX IF NOT EXISTS decisions_project ON decisions (project);
CREATE VIRTUAL TABLE IF NOT EXISTS decisions_fts USING fts5(
	question,
	agent_pick,
	user_answer,
	task,
	content='decisions',
	content_rowid='rowid',
	tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS decisions_ai AFTER INSERT ON decisions BEGIN
	INSERT INTO decisions_fts(rowid, question, agent_pick, user_answer, task)
	VALUES (new.rowid, new.question, coalesce(new.agent_pick, ''), new.user_answer, coalesce(new.task, ''));
END;
CREATE TRIGGER IF NOT EXISTS decisions_ad AFTER DELETE ON decisions BEGIN
	INSERT INTO decisions_fts(decisions_fts, rowid, question, agent_pick, user_answer, task)
	VALUES ('delete', old.rowid, old.question, coalesce(old.agent_pick, ''), old.user_answer, coalesce(old.task, ''));
END;
CREATE TRIGGER IF NOT EXISTS decisions_au AFTER UPDATE ON decisions BEGIN
	INSERT INTO decisions_fts(decisions_fts, rowid, question, agent_pick, user_answer, task)
	VALUES ('delete', old.rowid, old.question, coalesce(old.agent_pick, ''), old.user_answer, coalesce(old.task, ''));
	INSERT INTO decisions_fts(rowid, question, agent_pick, user_answer, task)
	VALUES (new.rowid, new.question, coalesce(new.agent_pick, ''), new.user_answer, coalesce(new.task, ''));
END;
`;

/**
 * Permanent local SQLite + FTS5 index of user decisions across splates projects.
 * Rows are append-only / upserted by deterministic id and never pruned or rotated.
 */
export class DecisionsStore implements Resource, DecisionRecorder {
	private readonly db: Database;
	private readonly open = new Disposer();

	constructor(readonly path: string) {
		this.db = new Database(path, { create: true });
		this.open.adopt(this.db, (db) => db.close());
		if (path !== ":memory:") {
			this.db.exec("PRAGMA journal_mode = WAL");
		}
		this.db.exec("PRAGMA synchronous = NORMAL");
		this.db.exec("PRAGMA busy_timeout = 5000");
		this.db.exec(SCHEMA);
	}

	/** Opens the machine-level permanent decisions database under `<splates home>/decisions.db`. */
	static async openDefault(fs: Fs, ps: Ps): Promise<DecisionsStore> {
		const home = splatesHome(ps);
		await fs.mkdir(home, { recursive: true });
		return new DecisionsStore(`${home}/decisions.db`);
	}

	/** Upserts `decisions` in one transaction, returning how many rows were written. */
	record(decisions: readonly DecisionRecord[]): number {
		if (decisions.length === 0) {
			return 0;
		}
		const upsert = this.db.query(`
			INSERT INTO decisions (
				id, at, at_ms, project, task, kind, source, outcome,
				question, agent_pick, user_answer, visual_refs
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				at = excluded.at,
				at_ms = excluded.at_ms,
				project = excluded.project,
				task = excluded.task,
				kind = excluded.kind,
				source = excluded.source,
				outcome = excluded.outcome,
				question = excluded.question,
				agent_pick = excluded.agent_pick,
				user_answer = excluded.user_answer,
				visual_refs = excluded.visual_refs
		`);
		const run = this.db.transaction((items: readonly DecisionRecord[]) => {
			let written = 0;
			for (const item of items) {
				if (item.question.trim() === "" && item.userAnswer.trim() === "") {
					continue;
				}
				upsert.run(
					item.id,
					item.at,
					item.atMs,
					item.project,
					item.task,
					item.kind,
					item.source,
					item.outcome,
					item.question,
					item.agentPick,
					item.userAnswer,
					JSON.stringify(item.visualRefs),
				);
				written += 1;
			}
			return written;
		});
		return run(decisions);
	}

	/** Total number of stored decisions across all sources. */
	count(): number {
		const row = this.db.query("SELECT count(*) AS n FROM decisions").get() as {
			n: number;
		};
		return row.n;
	}

	/** Searches stored decisions by FTS5 BM25 relevance, recency, and project boost. */
	search(query: string, opts?: DecisionSearchOptions): DecisionHit[] {
		return searchDecisions(this.db, query, opts);
	}

	dispose(): void {
		this.open.dispose();
	}
}
