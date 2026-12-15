import type { Database } from "bun:sqlite";
import { basename } from "node:path";
import { SystemWallClock } from "core/time";
import type {
	DecisionHit,
	DecisionKind,
	DecisionOutcome,
	DecisionRecord,
	DecisionSearchOptions,
	DecisionSource,
} from "./types";

const wallClock = new SystemWallClock();

/**
 * Queries `decisions_fts` with BM25 relevance, gentle recency decay, and
 * optional same-project boosting. Runs strict AND first, then widens to OR
 * when strict matching yields fewer than `limit` hits.
 */
export function searchDecisions(
	db: Database,
	query: string,
	opts: DecisionSearchOptions = {},
): DecisionHit[] {
	const limit = Math.max(1, opts.limit ?? DEFAULT_LIMIT);
	const tokens = tokenizeQuery(query);
	if (tokens.length === 0) {
		return [];
	}
	const nowMs = opts.nowMs ?? wallClock.now();
	const candidateCap = Math.max(limit * 6, 48);
	const rows = new Map<string, SearchRow>();

	const fetchMatches = (matchExpr: string): void => {
		const sql = opts.kind
			? `SELECT d.id, d.at, d.at_ms, d.project, d.task, d.kind, d.source,
			          d.outcome, d.question, d.agent_pick, d.user_answer, d.visual_refs,
			          bm25(decisions_fts, 3.0, 1.0, 2.0, 1.5) AS rank
			     FROM decisions_fts
			     JOIN decisions d ON d.rowid = decisions_fts.rowid
			    WHERE decisions_fts MATCH ? AND d.kind = ?
			    ORDER BY rank
			    LIMIT ?`
			: `SELECT d.id, d.at, d.at_ms, d.project, d.task, d.kind, d.source,
			          d.outcome, d.question, d.agent_pick, d.user_answer, d.visual_refs,
			          bm25(decisions_fts, 3.0, 1.0, 2.0, 1.5) AS rank
			     FROM decisions_fts
			     JOIN decisions d ON d.rowid = decisions_fts.rowid
			    WHERE decisions_fts MATCH ?
			    ORDER BY rank
			    LIMIT ?`;
		const found = (
			opts.kind
				? db.query(sql).all(matchExpr, opts.kind, candidateCap)
				: db.query(sql).all(matchExpr, candidateCap)
		) as SearchRow[];
		for (const row of found) {
			const existing = rows.get(row.id);
			if (existing === undefined || row.rank < existing.rank) {
				rows.set(row.id, row);
			}
		}
	};

	fetchMatches(buildFtsMatch(tokens, "and"));
	if (rows.size < limit && tokens.length > 1) {
		fetchMatches(buildFtsMatch(tokens, "or"));
	}

	const targetProject =
		opts.all === true ||
		opts.project === undefined ||
		opts.project.trim() === ""
			? null
			: normalizeProject(opts.project);

	const hits: DecisionHit[] = [];
	for (const row of rows.values()) {
		const bm25 = Math.max(0.01, -row.rank);
		const ageDays = Math.max(0, (nowMs - row.at_ms) / MS_PER_DAY);
		const recencyBoost = 1 + 0.5 * Math.exp(-ageDays / RECENCY_HALF_LIFE_DAYS);
		const projectBoost =
			targetProject !== null && sameProject(row.project, targetProject)
				? SAME_PROJECT_BOOST
				: 1;
		const outcomeBoost = CORRECTION_OUTCOMES.has(row.outcome) ? 1.1 : 1;
		const score = bm25 * recencyBoost * projectBoost * outcomeBoost;
		hits.push({
			decision: rowToRecord(row),
			score,
			bm25,
			recencyBoost,
			projectBoost,
		});
	}

	hits.sort(
		(left, right) =>
			right.score - left.score || right.decision.atMs - left.decision.atMs,
	);
	return hits.slice(0, limit);
}

const DEFAULT_LIMIT = 8;
/** Recency decay half-life in days: recent calls lift above older ones without hiding strong matches. */
const RECENCY_HALF_LIFE_DAYS = 60;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SAME_PROJECT_BOOST = 1.35;
/** Overrides and amendments carry stronger personal preference signal than default rubber-stamps. */
const CORRECTION_OUTCOMES = new Set<DecisionOutcome>([
	"overturned",
	"amended",
	"revised",
]);

const STOP_WORDS = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"by",
	"can",
	"do",
	"does",
	"for",
	"from",
	"how",
	"i",
	"if",
	"in",
	"is",
	"it",
	"of",
	"on",
	"or",
	"should",
	"that",
	"the",
	"this",
	"to",
	"we",
	"what",
	"when",
	"where",
	"which",
	"with",
	"would",
]);

interface SearchRow {
	id: string;
	at: string;
	at_ms: number;
	project: string;
	task: string | null;
	kind: DecisionKind;
	source: DecisionSource;
	outcome: DecisionOutcome;
	question: string;
	agent_pick: string | null;
	user_answer: string;
	visual_refs: string;
	rank: number;
}

function tokenizeQuery(raw: string): string[] {
	const words = (raw.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
		(word) => word.length >= 2,
	);
	const unique: string[] = [];
	for (const word of words) {
		if (!unique.includes(word)) {
			unique.push(word);
		}
	}
	const filtered = unique.filter((word) => !STOP_WORDS.has(word));
	return filtered.length > 0 ? filtered : unique;
}

function buildFtsMatch(tokens: readonly string[], mode: "and" | "or"): string {
	const quoted = tokens.map((token) => `"${token.replaceAll('"', '""')}"`);
	return mode === "and" ? quoted.join(" ") : quoted.join(" OR ");
}

function rowToRecord(row: SearchRow): DecisionRecord {
	let visualRefs: string[] = [];
	try {
		const parsed = JSON.parse(row.visual_refs) as unknown;
		if (Array.isArray(parsed)) {
			visualRefs = parsed.filter(
				(each): each is string => typeof each === "string",
			);
		}
	} catch {
		visualRefs = [];
	}
	return {
		id: row.id,
		at: row.at,
		atMs: row.at_ms,
		project: row.project,
		task: row.task,
		kind: row.kind,
		source: row.source,
		outcome: row.outcome,
		question: row.question,
		agentPick: row.agent_pick,
		userAnswer: row.user_answer,
		visualRefs,
	};
}

function normalizeProject(value: string): string {
	return value.replace(/\/+$/, "").toLowerCase();
}

function sameProject(stored: string, target: string): boolean {
	const left = normalizeProject(stored);
	if (left === target) {
		return true;
	}
	return basename(left) === basename(target);
}
