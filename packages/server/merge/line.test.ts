import { beforeEach, describe, expect, it } from "bun:test";
import { MergeLine } from "./merge-line";
import type { Stack } from "./testing";

const silent = { info: () => {}, error: () => {} };
const stays = async () => {};

describe("MergeLine", () => {
	let line: MergeLine;
	beforeEach(() => {
		line = new MergeLine(silent);
	});

	it("stacks the merges waiting on the base, oldest first, each on the one before", async () => {
		const asked: string[] = [];
		const stack =
			(task: string): Stack =>
			async (onto) => {
				asked.push(`${task}@${onto}`);
				return `${task}-head`;
			};
		using _beta = line.join("beta", "main", stack("beta"), stays);
		using _gamma = line.join("gamma", "main", stack("gamma"), stays);
		using _other = line.join("other", "next", stack("other"), stays);

		const members = await line.form("alpha", "main", "tip");

		expect(asked).toEqual(["beta@tip", "gamma@beta-head"]);
		expect(members).toEqual([
			{ task: "beta", onto: "tip", head: "beta-head" },
			{ task: "gamma", onto: "beta-head", head: "gamma-head" },
		]);
	});

	it("stacks no more than the cap, its leader counted", async () => {
		line = new MergeLine(silent, 2);
		using _beta = line.join("beta", "main", async () => "b", stays);
		using _gamma = line.join("gamma", "main", async () => "g", stays);

		const members = await line.form("alpha", "main", "tip");

		expect(members.map((each) => each.task)).toEqual(["beta"]);
	});

	it("leaves a merge that conflicted with the stack out of that leader's batches", async () => {
		let asked = 0;
		using _beta = line.join(
			"beta",
			"main",
			async () => {
				asked++;
				return null;
			},
			stays,
		);

		expect(await line.form("alpha", "main", "tip")).toEqual([]);
		expect(await line.form("alpha", "main", "tip")).toEqual([]);
		expect(asked).toBe(1);
		expect(await line.form("delta", "main", "tip")).toEqual([]);
		expect(asked).toBe(2);
	});

	it("settles a member it tells, and sends one it dissolves back to waiting", async () => {
		let dissolved = 0;
		using beta = line.join(
			"beta",
			"main",
			async () => "b",
			async () => {
				dissolved++;
			},
		);
		const members = await line.form("alpha", "main", "tip");
		expect(beta.stacked()).toBe(true);

		await line.dissolve(members);
		expect(dissolved).toBe(1);
		expect(beta.stacked()).toBe(false);

		const again = await line.form("alpha", "main", "tip");
		line.tell(
			{ task: "beta", onto: "tip", head: "b" },
			{ kind: "landed", onto: "tip", head: "b", batch: ["alpha", "beta"] },
		);
		expect(again).toHaveLength(1);
		expect(await beta.settled).toEqual({
			kind: "landed",
			onto: "tip",
			head: "b",
			batch: ["alpha", "beta"],
		});
	});

	it("names each batch gating, leader first, until it is done", () => {
		const gating = line.gating("alpha", [
			{ task: "beta", onto: "tip", head: "b" },
		]);
		using _alone = line.gating("delta", []);

		expect(line.groups()).toEqual([["alpha", "beta"]]);
		gating[Symbol.dispose]();
		expect(line.groups()).toEqual([]);
	});

	it("takes a merge out of the line once its offer is disposed of", async () => {
		const beta = line.join("beta", "main", async () => "b", stays);
		expect(line.has("beta")).toBe(true);

		beta[Symbol.dispose]();

		expect(line.has("beta")).toBe(false);
		expect(await line.form("alpha", "main", "tip")).toEqual([]);
	});

	it("groups batches by worker and coalesces local handoff workers with local", async () => {
		using _local = line.join("beta", "main", async () => "b", stays, "local");
		using _handoff = line.join(
			"gamma",
			"main",
			async () => "g",
			stays,
			"local-v2",
		);
		using _other = line.join(
			"delta",
			"main",
			async () => "d",
			stays,
			"worker-2",
		);
		using _other2 = line.join(
			"epsilon",
			"main",
			async () => "e",
			stays,
			"worker-2",
		);

		const localMembers = await line.form("alpha", "main", "tip", "local");
		expect(localMembers.map((each) => each.task)).toEqual(["beta", "gamma"]);

		const otherMembers = await line.form("zeta", "main", "tip", "worker-2");
		expect(otherMembers.map((each) => each.task)).toEqual(["delta", "epsilon"]);
	});

	it("marks solo-dissolved followers so they are not re-batched until they rejoin", async () => {
		using beta = line.join("beta", "main", async () => "b", stays);
		using gamma = line.join("gamma", "main", async () => "g", stays);
		using _delta = line.join("delta", "main", async () => "d", stays);

		const members = await line.form("alpha", "main", "tip");
		expect(members.map((each) => each.task)).toEqual([
			"beta",
			"gamma",
			"delta",
		]);
		expect(beta.solo()).toBe(false);

		await line.dissolve(members.slice(0, 2), { solo: true });
		await line.dissolve(members.slice(2));

		expect(beta.solo()).toBe(true);
		expect(gamma.solo()).toBe(true);
		// A later leader skips solo-marked waiters but still batches normal ones.
		const next = await line.form("epsilon", "main", "tip");
		expect(next.map((each) => each.task)).toEqual(["delta"]);

		// Rejoining fresh clears the solo mark.
		line.leave("beta");
		using freshBeta = line.join("beta", "main", async () => "b2", stays);
		expect(freshBeta.solo()).toBe(false);
		const afterRejoin = await line.form("zeta", "main", "tip");
		expect(afterRejoin.map((each) => each.task)).toEqual(["beta"]);
	});
});
