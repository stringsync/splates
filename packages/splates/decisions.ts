import { basename, dirname } from "node:path";
import { splatesHome } from "@splates/server/config";
import {
	backfillDecisions,
	type DecisionHit,
	type DecisionKind,
	DecisionsStore,
} from "@splates/server/decisions";
import { fail } from "@splates/server/exit";
import type { SplatesDeps } from "@splates/server/server";
import { cli } from "core/cmd";
import type { Ps } from "core/system";
import { z } from "zod";

const KINDS = new Set<DecisionKind>(["question", "plan", "task-decision"]);

/** `splates decisions`, which the root cli mounts. */
export const splatesDecisions = cli<SplatesDeps>("decisions").description(
	"search permanent past user decisions for prior art before asking a question, or backfill existing history",
);

splatesDecisions
	.command("search")
	.description(
		"search past user decisions ranked by SQLite FTS5 BM25 relevance, recency, and current project; automatically backfills once if the index is empty",
	)
	.arg("query", z.string(), {
		description: "keywords or the question being weighed",
	})
	.option("limit", z.coerce.number().int().positive(), {
		default: 8,
		description: "maximum number of precedents to return",
	})
	.option("project", z.string(), {
		default: "",
		description:
			"project root or slug to boost (defaults to the current repository)",
	})
	.option("all", z.boolean(), {
		default: false,
		description: "search all projects equally without a same-project boost",
	})
	.option("kind", z.string(), {
		default: "",
		description: "filter to one kind: question, plan, or task-decision",
	})
	.option("json", z.boolean(), {
		default: false,
		description: "emit raw JSON results for scripting",
	})
	.action(async (opts, ctx) => {
		const kind = parseKind(opts.kind);
		const store = await DecisionsStore.openDefault(ctx.fs, ctx.ps);
		try {
			if (store.count() === 0) {
				await backfillDecisions({
					store,
					home: splatesHome(ctx.ps),
					fs: ctx.fs,
					ps: ctx.ps,
					log: ctx.log,
				});
			}
			const project =
				opts.all || opts.project !== ""
					? opts.project
					: ((await currentRepoRoot(ctx.ps)) ?? "");
			const hits = store.search(opts.query, {
				limit: opts.limit,
				project: project === "" ? undefined : project,
				all: opts.all,
				kind,
			});
			if (opts.json) {
				ctx.log.info(JSON.stringify(hits, null, 2));
				return;
			}
			if (hits.length === 0) {
				ctx.log.info("No matching prior decisions found.");
				return;
			}
			ctx.log.info(formatHits(hits));
		} finally {
			store.dispose();
		}
	});

splatesDecisions
	.command("backfill")
	.description(
		"idempotently index existing decisions from trust-decisions.jsonl (read-only, never deleted), finished tasks, and retained conversations",
	)
	.option("json", z.boolean(), {
		default: false,
		description: "emit counts as JSON",
	})
	.action(async (opts, ctx) => {
		const store = await DecisionsStore.openDefault(ctx.fs, ctx.ps);
		try {
			const summary = await backfillDecisions({
				store,
				home: splatesHome(ctx.ps),
				fs: ctx.fs,
				ps: ctx.ps,
				log: ctx.log,
			});
			if (opts.json) {
				ctx.log.info(JSON.stringify(summary, null, 2));
				return;
			}
			ctx.log.info(
				`Indexed ${summary.totalIndexed} decisions (replicated: ${summary.replicated}, mirrored: ${summary.mirrored}, trust-decisions: ${summary.trustDecisions}, finished tasks: ${summary.finishedTasks}, conversations: ${summary.conversations}).`,
			);
		} finally {
			store.dispose();
		}
	});

function parseKind(raw: string): DecisionKind | undefined {
	if (raw.trim() === "") {
		return undefined;
	}
	if (!KINDS.has(raw as DecisionKind)) {
		fail(
			"usage",
			`unknown --kind '${raw}'; expected question, plan, or task-decision`,
			{ kind: raw },
		);
	}
	return raw as DecisionKind;
}

async function currentRepoRoot(ps: Ps): Promise<string | null> {
	const { exitCode, stdout } = await ps
		.spawnCapture([
			"git",
			"-C",
			ps.cwd(),
			"rev-parse",
			"--path-format=absolute",
			"--git-common-dir",
		])
		.catch(() => ({ exitCode: 1, stdout: "", stderr: "" }));
	if (exitCode !== 0 || stdout.trim() === "") {
		return null;
	}
	return dirname(stdout.trim());
}

function formatHits(hits: readonly DecisionHit[]): string {
	return hits
		.map((hit, index) => {
			const item = hit.decision;
			const date = item.at ? item.at.slice(0, 10) : "unknown-date";
			const proj = basename(item.project.replace(/\/+$/, "")) || item.project;
			const header = [
				`${index + 1}. [${date}] (${proj} · ${item.outcome} · ${item.kind})`,
				item.task !== null ? `task: ${item.task}` : null,
			]
				.filter((part) => part !== null)
				.join(" ");
			const lines = [header, `   Q: ${compact(item.question, 220)}`];
			if (
				item.agentPick !== null &&
				item.agentPick !== "" &&
				item.outcome !== "kept" &&
				item.outcome !== "approved"
			) {
				lines.push(`   Agent pick: ${compact(item.agentPick, 180)}`);
			}
			lines.push(`   Decision: ${compact(item.userAnswer, 260)}`);
			if (item.visualRefs.length > 0) {
				lines.push(`   Visuals: ${item.visualRefs.join(", ")}`);
			}
			return lines.join("\n");
		})
		.join("\n\n");
}

function compact(text: string, max: number): string {
	const single = text.replace(/\s+/g, " ").trim();
	return single.length <= max ? single : `${single.slice(0, max - 1)}…`;
}
