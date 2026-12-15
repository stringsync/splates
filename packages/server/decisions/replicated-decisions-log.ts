import type { Logger } from "core/log";
import type { Log, Storage } from "../storage";
import type {
	DecisionKind,
	DecisionOutcome,
	DecisionRecord,
	DecisionRecorder,
	DecisionSource,
} from "./types";

const DECISIONS_LOG_KEY = "decisions.jsonl";

const VALID_KINDS = new Set<DecisionKind>([
	"question",
	"plan",
	"task-decision",
]);
const VALID_SOURCES = new Set<DecisionSource>([
	"conversation",
	"finished",
	"trust-decisions",
]);
const VALID_OUTCOMES = new Set<DecisionOutcome>([
	"kept",
	"overturned",
	"amended",
	"approved",
	"review",
	"revised",
	"recorded",
]);

/**
 * Unpruned append-only `decisions.jsonl` log kept inside a project's
 * replicated `Storage` (`state.db`). Because `replicated("decisions.jsonl")`
 * is true, `Replicator` ships each new batch of lines as an incremental chunk
 * to R2 and `restoreFromReplica` restores the complete history.
 */
export class ReplicatedDecisionsLog {
	private readonly log: Log<DecisionRecord>;
	private known: Set<string> | null = null;
	private pending: Promise<void> = Promise.resolve();

	constructor(storage: Storage) {
		this.log = storage.log<DecisionRecord>(DECISIONS_LOG_KEY);
	}

	/**
	 * Appends only records whose `id` is not already present in `decisions.jsonl`.
	 * Serialized so concurrent writes never duplicate an entry.
	 */
	append(records: readonly DecisionRecord[]): Promise<number> {
		if (records.length === 0) {
			return Promise.resolve(0);
		}
		let appended = 0;
		const run = this.pending.then(async () => {
			if (this.known === null) {
				const existing = await this.readAll();
				this.known = new Set(existing.map((item) => item.id));
			}
			const fresh: DecisionRecord[] = [];
			for (const item of records) {
				if (
					item.id.trim() === "" ||
					(item.question.trim() === "" && item.userAnswer.trim() === "") ||
					this.known.has(item.id)
				) {
					continue;
				}
				this.known.add(item.id);
				fresh.push(item);
			}
			if (fresh.length > 0) {
				await this.log.append(...fresh);
				appended = fresh.length;
			}
		});
		this.pending = run.catch(() => {});
		return run.then(() => appended);
	}

	/** Reads every valid `DecisionRecord` stored in this project's replicated log. */
	async readAll(): Promise<DecisionRecord[]> {
		const entries = await this.log.replay();
		const records: DecisionRecord[] = [];
		for (const raw of entries) {
			const parsed = normalizeDecisionRecord(raw);
			if (parsed !== null) {
				records.push(parsed);
			}
		}
		return records;
	}

	/** Waits for any queued appends to finish writing to storage. */
	flush(): Promise<void> {
		return this.pending;
	}

	/**
	 * Wraps `local` so every recorded batch also appends idempotently to this
	 * project's replicated log without blocking synchronous callers.
	 */
	mirror(local: DecisionRecorder, logger?: Logger): DecisionRecorder {
		return {
			record: (items) => {
				const written = local.record(items);
				if (items.length > 0) {
					void this.append(items).catch((error: unknown) => {
						logger?.error(
							`could not mirror decisions to project log: ${String(error)}`,
						);
					});
				}
				return written;
			},
			flush: async () => {
				await local.flush?.();
				await this.flush();
			},
		};
	}
}

/**
 * Parses one JSON line from a project's `decisions.jsonl` log into a validated
 * `DecisionRecord`, or null for malformed lines.
 */
export function parseReplicatedDecisionLine(
	line: string,
): DecisionRecord | null {
	const trimmed = line.trim();
	if (trimmed === "") {
		return null;
	}
	try {
		return normalizeDecisionRecord(JSON.parse(trimmed));
	} catch {
		return null;
	}
}

function normalizeDecisionRecord(value: unknown): DecisionRecord | null {
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const raw = value as Record<string, unknown>;
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	const question = typeof raw.question === "string" ? raw.question : "";
	const userAnswer = typeof raw.userAnswer === "string" ? raw.userAnswer : "";
	if (id === "" || (question.trim() === "" && userAnswer.trim() === "")) {
		return null;
	}
	const at = typeof raw.at === "string" ? raw.at : "";
	const atMs =
		typeof raw.atMs === "number" && Number.isFinite(raw.atMs)
			? raw.atMs
			: parseMs(at);
	const project =
		typeof raw.project === "string" && raw.project.trim() !== ""
			? raw.project.trim()
			: "unknown";
	const task =
		typeof raw.task === "string" && raw.task.trim() !== ""
			? raw.task.trim()
			: null;
	const kind =
		typeof raw.kind === "string" && VALID_KINDS.has(raw.kind as DecisionKind)
			? (raw.kind as DecisionKind)
			: "question";
	const source =
		typeof raw.source === "string" &&
		VALID_SOURCES.has(raw.source as DecisionSource)
			? (raw.source as DecisionSource)
			: "conversation";
	const outcome =
		typeof raw.outcome === "string" &&
		VALID_OUTCOMES.has(raw.outcome as DecisionOutcome)
			? (raw.outcome as DecisionOutcome)
			: "recorded";
	const agentPick =
		typeof raw.agentPick === "string" && raw.agentPick.trim() !== ""
			? raw.agentPick
			: null;
	const visualRefs = Array.isArray(raw.visualRefs)
		? raw.visualRefs.filter((each): each is string => typeof each === "string")
		: [];
	return {
		id,
		at,
		atMs,
		project,
		task,
		kind,
		source,
		outcome,
		question,
		agentPick,
		userAnswer,
		visualRefs,
	};
}

function parseMs(at: string): number {
	const ms = Date.parse(at);
	return Number.isFinite(ms) ? ms : 0;
}
