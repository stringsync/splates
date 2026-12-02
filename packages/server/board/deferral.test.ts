import { describe, expect, it } from "bun:test";
import { Testing } from "../testing";
import { openBlockers } from "./blocker-gate";
import { cleared, deferralBlockers, deferralProblem } from "./deferral";
import { encodeTask, parseTaskFile } from "./task-file";

describe("deferral", () => {
	it("follows each blocker it named, keeping those that cleared", async () => {
		await using deps = await Testing.open();
		const merges = await deps.tasks.add("Build the upload client", null);
		const waits = await deps.tasks.add("Sign the uploads", null);
		const deferred = await deps.tasks.add("Retry on 413", null);
		await deferred.defer(
			{
				why: "The fix needs the new client.",
				blockedBy: [merges.id, waits.id],
				destination: "queue",
			},
			{ task: "alpha", conversation: "talk" },
		);
		expect((await deps.tasks.find(deferred.id)).state.deferred).toMatchObject({
			why: "The fix needs the new client.",
			destination: "queue",
		});
		expect(
			(await deps.tasks.find(deferred.id)).state.deferred,
		).not.toHaveProperty("questions");
		expect(
			(await deps.tasks.find(deferred.id)).state.deferred,
		).not.toHaveProperty("outside");

		await (await deps.tasks.find(merges.id)).remove("abc123");
		const blockers = () =>
			deps.tasks.all().then(async (all) =>
				deferralBlockers(
					(await deps.tasks.find(deferred.id)).state,
					all.map(({ state }) => state),
				),
			);

		expect(await blockers()).toEqual([
			{
				kind: "task",
				id: merges.id,
				subject: "Build the upload client",
				status: "merged",
			},
			{
				kind: "task",
				id: waits.id,
				subject: "Sign the uploads",
				status: "available",
			},
		]);

		await (await deps.tasks.find(waits.id)).take("beta");

		expect((await blockers()).map(({ status }) => status)).toEqual([
			"merged",
			"working",
		]);
		expect((await blockers()).map(cleared)).toEqual([true, false]);

		await (await deps.tasks.find(waits.id)).remove("def456");
		expect((await blockers()).map(cleared)).toEqual([true, true]);
	});

	it("tolerates and strips legacy questions, outside, and notify fields when reading old task files", () => {
		const raw = encodeTask({
			id: 7,
			subject: "Retry on 413",
			text: "",
			position: 1,
			from: null,
			createdAt: "2026-10-01T00:00:00.000Z",
			takenBy: null,
			files: [],
			blockedBy: [2],
			lane: 0,
			stage: "queued",
			deferred: {
				why: "Old deferral.",
				at: "2026-10-01T00:00:00.000Z",
				task: "alpha",
				tasks: [{ id: 2, subject: "Build client" }],
				questions: [{ text: "Keep the retry for old clients?" }],
				outside: [{ what: "an upstream release" }],
				notify: true,
			},
		});
		const parsed = parseTaskFile(raw);
		expect(parsed).not.toBeNull();
		expect(parsed?.state.deferred).toEqual({
			why: "Old deferral.",
			at: "2026-10-01T00:00:00.000Z",
			task: "alpha",
			tasks: [{ id: 2, subject: "Build client" }],
		});
	});

	it("names nothing for a task never deferred", async () => {
		await using deps = await Testing.open();
		const task = await deps.tasks.add("Retry on 413", null);

		expect(deferralBlockers(task.state, [task.state])).toEqual([]);
	});

	it("asks for a why and a destination or blocker, and is content with either", () => {
		expect(deferralProblem({})).toContain("--why");
		expect(deferralProblem({ why: "x" })).toContain("--queue");
		expect(deferralProblem({ why: "x" })).toContain("--board");
		expect(deferralProblem({ why: "x", blockedBy: [1] })).toBeNull();
		expect(deferralProblem({ why: "x", destination: "queue" })).toBeNull();
		expect(deferralProblem({ why: "x", destination: "board" })).toBeNull();
		expect(
			deferralProblem({ destination: "board" }, { requireWhy: false }),
		).toBeNull();
	});

	it("names the blockers a taken task still waits on, none once they ended", async () => {
		await using deps = await Testing.open();
		const blocker = await deps.tasks.add("Build the client", null);
		const held = await deps.tasks.add("Retry on 413", null);
		await held.take("alpha");
		expect(await openBlockers(deps.tasks, "alpha")).toEqual([]);
		await held.update({ blockedBy: [blocker.id] });
		expect(await openBlockers(deps.tasks, "alpha")).toEqual([
			`#${blocker.id} Build the client`,
		]);
		await (await deps.tasks.find(blocker.id)).remove("abc123");
		expect(await openBlockers(deps.tasks, "alpha")).toEqual([]);
	});
});
