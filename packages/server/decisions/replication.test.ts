import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { splatesHome } from "../config";
import { FORMAT, ProjectHome } from "../records";
import { Replicator, restoreFromReplica } from "../replica";
import { FakeReplica } from "../replica/testing";
import { Testing } from "../testing";
import {
	backfillDecisions,
	DecisionsStore,
	importProjectDecisions,
	ReplicatedDecisionsLog,
} from "./index";
import type { DecisionRecord } from "./types";

describe("ReplicatedDecisionsLog and R2 restore roundtrip", () => {
	it("deduplicates concurrent and repeated appends to decisions.jsonl", async () => {
		await using env = await Testing.open();
		const log = new ReplicatedDecisionsLog(env.storage);
		const first = makeDecision("dup-1", env.root, "Keep icon monochrome");
		const second = makeDecision("dup-2", env.root, "Use full-width rows");

		const [countA, countB] = await Promise.all([
			log.append([first]),
			log.append([first, second]),
		]);
		expect(countA + countB).toBe(2);
		expect(await log.append([first, second])).toBe(0);

		const stored = await log.readAll();
		expect(stored.map((item) => item.id)).toEqual(["dup-1", "dup-2"]);
	});

	it("replicates mirrored history and recreates decisions.db completely after a fresh restore", async () => {
		await using source = await Testing.open();
		const sourceHome = splatesHome(source.ps);
		const trustPath = `${sourceHome}/trust-decisions.jsonl`;
		const trustContent = `${JSON.stringify({
			id: "old-trust-1",
			at: "2026-11-28T10:00:00.000Z",
			project: source.root,
			kind: "visual",
			source: "question",
			outcome: "overturned",
			subject: "How much green should the banner get?",
			picked: "Green background and border",
			instead: "Green icon only, neutral background",
			task: "archive-banner",
		})}\n`;
		await source.fs.write(trustPath, trustContent);

		const localStore = await DecisionsStore.openDefault(source.fs, source.ps);
		const replicatedLog = new ReplicatedDecisionsLog(source.storage);
		const mirrored = replicatedLog.mirror(localStore, new MemoryLogger());
		try {
			mirrored.record([
				makeDecision(
					"live-1",
					source.root,
					"Put media chips inline inside composer without top tray",
				),
			]);
			await mirrored.flush?.();

			// Existing trust-decisions.jsonl must be mirrored into state.db without modifying the file.
			const seeded = await backfillDecisions({
				store: localStore,
				home: sourceHome,
				fs: source.fs,
				ps: source.ps,
			});
			expect(seeded.trustDecisions).toBe(1);
			expect(seeded.mirrored).toBe(1);
			expect(await source.fs.read(trustPath)).toBe(trustContent);

			const again = await backfillDecisions({
				store: localStore,
				home: sourceHome,
				fs: source.fs,
				ps: source.ps,
			});
			expect(again.mirrored).toBe(0);
		} finally {
			localStore.dispose();
		}

		const replica = new FakeReplica();
		const replicator = new Replicator({
			storage: source.storage,
			replica,
			timer: new FakeTimer(),
			clock: new FakeWallClock(),
			log: new MemoryLogger(),
			host: "source-mac",
		});
		await replicator.start();
		replicator.dispose();

		await using target = await Testing.open();
		const freshRoot = `${target.root}-restored`;
		const freshTarget = new ProjectHome(freshRoot, {
			fs: target.fs,
			ps: target.ps,
			log: target.log,
			projects: target.projects,
		});
		await restoreFromReplica(replica, {
			target: freshTarget,
			fs: target.fs,
			format: FORMAT,
			force: true,
		});

		const restoredStore = await DecisionsStore.openDefault(
			target.fs,
			target.ps,
		);
		try {
			const count = await importProjectDecisions(
				await freshTarget.open(),
				freshRoot,
				restoredStore,
			);
			expect(count).toBe(2);

			const trustHit = restoredStore.search("green banner neutral", {
				project: freshRoot,
			});
			expect(trustHit[0]?.decision.id).toBe("trust:old-trust-1");
			expect(trustHit[0]?.decision.project).toBe(freshRoot);

			const liveHit = restoredStore.search("composer top tray", {
				project: freshRoot,
			});
			expect(liveHit[0]?.decision.id).toBe("live-1");
		} finally {
			restoredStore.dispose();
			freshTarget.dispose();
		}
	});
});

function makeDecision(
	id: string,
	project: string,
	userAnswer: string,
): DecisionRecord {
	const at = "2026-12-14T12:00:00.000Z";
	return {
		id,
		at,
		atMs: Date.parse(at),
		project,
		task: "replicate-decisions",
		kind: "question",
		source: "conversation",
		outcome: "overturned",
		question: `Question for ${id}`,
		agentPick: "Default option",
		userAnswer,
		visualRefs: [],
	};
}
