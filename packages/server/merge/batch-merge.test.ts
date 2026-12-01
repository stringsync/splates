import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import { join } from "node:path";
import { FakePs } from "core/system/testing";
import type { Facts } from "../records";
import type { TicketedLock } from "../server/ticketed-lock";
import { add } from "../tasks";
import { Shell } from "../terminal";
import type { Testing } from "../testing";
import { openBatch } from "./batch-merge-fixture";
import { merge } from "./merge";

setDefaultTimeout(60_000);

describe("merge batches", () => {
	let deps: Testing;
	let alpha: string;
	let beta: string;
	let premerge: TicketedLock;
	let offered: (task: string) => Promise<void>;
	beforeEach(async () => {
		({ deps, alpha, beta, premerge, offered } = await openBatch());
	});
	afterEach(async () => {
		await deps.disposeAsync();
	});

	it("waits again once a batch it stacked on splits, telling that premerge from its own", async () => {
		await deps.commit(alpha, "mode.txt", "bad", "break mode");
		await deps.commit(beta, "beta.txt", "beta\n", "add beta");
		await deps.finish(alpha);
		await deps.finish(beta);
		const betaPs = new FakePs();
		let stepsAtGate: { step: string; dissolved?: true }[] = [];
		betaPs.simulate(async () => {
			const record = await deps.service.find("beta");
			stepsAtGate = (record.mergeSteps?.steps ?? []).map(
				({ step, dissolved }) => ({
					step,
					...(dissolved ? { dissolved } : {}),
				}),
			);
			return 0;
		});
		const betaFacts: Partial<Facts["merge"]> = {};
		await premerge.acquire();

		const first = merge({ ...deps, premerge }, alpha);
		await offered("alpha");
		const second = merge(
			{ ...deps, premerge, shell: new Shell({ ps: betaPs }) },
			beta,
			betaFacts,
		);
		await offered("beta");
		// Queued behind the held lock, so its wait shows before the batch's.
		for (let i = 0; i < 500; i++) {
			if ((await deps.service.find("beta")).mergePlace !== null) {
				break;
			}
			await Bun.sleep(10);
		}
		void first.catch(() => {});
		await premerge.release();
		await expect(first).toBail("tests_failed");
		await second;

		expect(betaPs.getCalls()).toHaveLength(1);
		expect(stepsAtGate).toEqual([
			{ step: "rebase" },
			{ step: "wait" },
			{ step: "test", dissolved: true },
			{ step: "wait" },
			{ step: "test" },
		]);
		expect(betaFacts.batch).toBeUndefined();
		expect(betaFacts.commit).toEqual(expect.any(String));
	});

	it("holds every member of a batch free when the base fails the tests alone", async () => {
		await deps.commit(deps.root, "mode.txt", "bad", "break trunk");
		await deps.commit(alpha, "alpha.txt", "alpha\n", "add alpha");
		await deps.commit(beta, "beta.txt", "beta\n", "add beta");
		await deps.finish(alpha);
		await deps.finish(beta);
		const before = await deps.git.head(deps.root);
		const alphaFacts: Partial<Facts["merge"]> = {};
		const betaFacts: Partial<Facts["merge"]> = {};
		await premerge.acquire();

		const first = merge({ ...deps, premerge }, alpha, alphaFacts);
		await offered("alpha");
		const second = merge({ ...deps, premerge }, beta, betaFacts);
		await offered("beta");
		void first.catch(() => {});
		void second.catch(() => {});
		await premerge.release();
		await expect(first).toBail("tests_failed");
		await expect(second).toBail("tests_failed", {
			message: "gated in one batch with alpha",
		});

		expect(alphaFacts).toMatchObject({
			failureAttribution: "trunk",
			attemptsLeft: deps.config.mergeRetryCount,
			batch: ["alpha", "beta"],
		});
		expect(betaFacts).toMatchObject({
			failureAttribution: "trunk",
			attemptsLeft: deps.config.mergeRetryCount,
			batch: ["alpha", "beta"],
		});
		expect(await deps.git.head(deps.root)).toBe(before);
		expect((await deps.service.find("alpha")).mergeAttempts).toBe(0);
		expect((await deps.service.find("beta")).mergeAttempts).toBe(0);
	});

	it("falls back to solo after a batch gate timeout and does not re-batch dissolved followers", async () => {
		await add(deps, "gamma");
		const gamma = (await deps.service.find("gamma")).path;
		const runsLog = join(deps.splatesHome, "gate-runs.log");
		deps.config.preMerge = `echo "$SPLATES_TASK" >> "${runsLog}"; if [ -f slow.txt ]; then sleep 10; fi`;
		await deps.commit(alpha, "alpha.txt", "alpha\n", "add alpha");
		await deps.commit(beta, "beta.txt", "beta\n", "add beta");
		await deps.commit(gamma, "slow.txt", "slow\n", "add slow");
		await deps.finish(alpha);
		await deps.finish(beta);
		await deps.finish(gamma);
		const alphaFacts: Partial<Facts["merge"]> = {};
		const betaFacts: Partial<Facts["merge"]> = {};
		const gammaFacts: Partial<Facts["merge"]> = {};
		await premerge.acquire();

		const first = merge(
			{ ...deps, premerge, gateTimeoutMs: 150 },
			alpha,
			alphaFacts,
		);
		await offered("alpha");
		const second = merge(
			{ ...deps, premerge, gateTimeoutMs: 150 },
			beta,
			betaFacts,
		);
		await offered("beta");
		const third = merge(
			{ ...deps, premerge, gateTimeoutMs: 150 },
			gamma,
			gammaFacts,
		);
		await offered("gamma");
		void third.catch(() => {});
		await premerge.release();
		await first;
		await second;
		await expect(third).toBail("timeout");

		// alpha ran twice (timed-out batch, then solo); beta and gamma each ran once solo without re-batching.
		expect((await deps.fs.read(runsLog)).trim().split("\n")).toEqual([
			"alpha",
			"alpha",
			"beta",
			"gamma",
		]);
		expect(alphaFacts.batch).toBeUndefined();
		expect(betaFacts.batch).toBeUndefined();
		expect(alphaFacts.commit).toEqual(expect.any(String));
		expect(betaFacts.commit).toEqual(expect.any(String));
		expect(await deps.fs.exists(join(deps.root, "alpha.txt"))).toBe(true);
		expect(await deps.fs.exists(join(deps.root, "beta.txt"))).toBe(true);
		expect(await deps.fs.exists(join(deps.root, "slow.txt"))).toBe(false);
	});
});
