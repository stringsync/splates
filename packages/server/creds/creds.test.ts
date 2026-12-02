import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Testing } from "../testing";
import { FILE } from "./requests";

const WHY = "To deploy staging builds.";
const HOW = "Open the dashboard, create a token, and paste it here.";

describe("ephemeral creds", () => {
	let deps: Testing;

	beforeEach(async () => {
		deps = await Testing.open();
	});

	afterEach(() => deps.disposeAsync());

	it("parses legacy creds.json files backward-compatibly", () => {
		const legacy = {
			requests: [
				{
					name: "API_TOKEN",
					scope: "project",
					instructions: "Paste it.",
					task: null,
					status: "saved",
					requestedAt: "2026-01-01T00:00:00.000Z",
				},
			],
			savedBy: { "project:API_TOKEN": "setup" },
		};
		const parsed = FILE.parse(legacy);
		expect(parsed.requests[0]?.policy).toEqual({ kind: "keep" });
		expect(parsed.policies).toEqual({});
		expect(parsed.cleared).toEqual({});
		expect(parsed.windows).toEqual([]);
	});

	it("opens a live window on save and rolls it when overwritten", async () => {
		const t1 = new Date("2026-12-01T10:00:00.000Z");
		const t2 = new Date("2026-12-01T11:00:00.000Z");
		await deps.creds.save("API_TOKEN", "first-secret", {
			scope: "project",
			now: t1,
		});
		await deps.creds.save("API_TOKEN", "second-secret", {
			scope: "project",
			now: t2,
		});

		const kept = await deps.creds.kept();
		expect(kept).toEqual([
			{
				name: "API_TOKEN",
				scope: "project",
				provider: "system",
				savedBy: null,
				policy: { kind: "keep" },
				aliveSince: t2.toISOString(),
				historyCount: 2,
			},
		]);
		const history = await deps.creds.history("API_TOKEN");
		expect(history).toHaveLength(2);
		expect(history[0]).toMatchObject({
			savedAt: t2.toISOString(),
			clearedAt: null,
			clearReason: null,
		});
		expect(history[1]).toMatchObject({
			savedAt: t1.toISOString(),
			clearedAt: t2.toISOString(),
			clearReason: "replaced",
		});
		const raw = await deps.readRecord("creds.json");
		expect(raw).not.toContain("first-secret");
		expect(raw).not.toContain("second-secret");
	});

	it("reaps expired TTL creds from the secret store and preserves recipe in Cleared", async () => {
		const savedAt = new Date("2026-12-01T10:00:00.000Z");
		await deps.creds.request("TEMP_TOKEN", {
			scope: "project",
			purpose: WHY,
			instructions: HOW,
			task: "deploy-staging",
			policy: { kind: "ttl", ttlMs: 3_600_000, expiresAt: null },
		});
		await deps.creds.save("TEMP_TOKEN", "ttl-secret", { now: savedAt });

		// Not expired yet at +30m
		const early = await deps.creds.reapExpired(new Set(["deploy-staging"]), {
			now: new Date("2026-12-01T10:30:00.000Z"),
		});
		expect(early).toEqual([]);
		expect(await deps.projectStore.get("TEMP_TOKEN")).toBe("ttl-secret");

		// Expired at +61m
		const expiredAt = new Date("2026-12-01T11:01:00.000Z");
		const reaped = await deps.creds.reapExpired(new Set(["deploy-staging"]), {
			now: expiredAt,
		});
		expect(reaped).toEqual([
			{
				name: "TEMP_TOKEN",
				scope: "project",
				provider: "system",
				reason: "ttl",
			},
		]);
		expect(await deps.projectStore.get("TEMP_TOKEN")).toBeUndefined();
		expect(await deps.creds.kept()).toEqual([]);

		const cleared = await deps.creds.cleared();
		expect(cleared).toHaveLength(1);
		expect(cleared[0]).toMatchObject({
			name: "TEMP_TOKEN",
			scope: "project",
			provider: "system",
			historyCount: 1,
			recipe: { purpose: WHY, instructions: HOW, task: "deploy-staging" },
			lastWindow: {
				savedAt: savedAt.toISOString(),
				clearedAt: expiredAt.toISOString(),
				clearReason: "ttl",
			},
		});
		expect(await deps.readRecord("creds.json")).not.toContain("ttl-secret");
	});

	it("reaps task-scoped creds on task merge, task remove, and startup sweep", async () => {
		await deps.creds.save("MERGED_CRED", "s1", {
			scope: "project",
			policy: { kind: "task", task: "task-a" },
		});
		await deps.creds.save("REMOVED_CRED", "s2", {
			scope: "project",
			policy: { kind: "task", task: "task-b" },
		});
		await deps.creds.save("ORPHAN_CRED", "s3", {
			scope: "device",
			policy: { kind: "task", task: "task-c" },
		});

		const merged = await deps.creds.reapTask("task-a", "task_merged");
		expect(merged).toEqual([
			{
				name: "MERGED_CRED",
				scope: "project",
				provider: "system",
				reason: "task_merged",
			},
		]);
		expect(await deps.projectStore.get("MERGED_CRED")).toBeUndefined();

		const removed = await deps.creds.reapTask("task-b", "task_removed");
		expect(removed).toEqual([
			{
				name: "REMOVED_CRED",
				scope: "project",
				provider: "system",
				reason: "task_removed",
			},
		]);
		expect(await deps.projectStore.get("REMOVED_CRED")).toBeUndefined();

		const swept = await deps.creds.reapExpired(new Set(), {
			reasonOverride: "startup_sweep",
		});
		expect(swept).toEqual([
			{
				name: "ORPHAN_CRED",
				scope: "device",
				provider: "system",
				reason: "startup_sweep",
			},
		]);
		expect(await deps.deviceStore.get("ORPHAN_CRED")).toBeUndefined();
	});

	it("keeps hand-added creds in Cleared without a recipe on manual clear", async () => {
		await deps.projectStore.set("HAND_ADDED", "raw-secret");

		expect(await deps.creds.clear("HAND_ADDED", "project")).toBe(true);
		expect(await deps.projectStore.get("HAND_ADDED")).toBeUndefined();

		const cleared = await deps.creds.cleared();
		expect(cleared).toHaveLength(1);
		expect(cleared[0]).toMatchObject({
			name: "HAND_ADDED",
			scope: "project",
			provider: "system",
			recipe: null,
			historyCount: 1,
			lastWindow: { clearReason: "manual" },
		});
	});

	it("hides permanently deleted entries from Cleared while preserving audit history", async () => {
		await deps.creds.save("AUDIT_KEY", "secret-1", { scope: "project" });
		await deps.creds.clear("AUDIT_KEY", "project", "system", "manual");
		expect(await deps.creds.cleared()).toHaveLength(1);

		await deps.creds.deleteEntry("AUDIT_KEY", "project", "system");

		expect(await deps.creds.cleared()).toEqual([]);
		expect(await deps.creds.kept()).toEqual([]);
		const history = await deps.creds.history("AUDIT_KEY");
		expect(history).toHaveLength(1);
		expect(history[0]).toMatchObject({
			name: "AUDIT_KEY",
			clearReason: "manual",
		});
	});

	it("updates policy on a kept cred and its active window", async () => {
		const now = new Date("2026-12-01T12:00:00.000Z");
		await deps.creds.save("FLEX_KEY", "secret", { scope: "project", now });

		const updated = await deps.creds.setPolicy(
			"FLEX_KEY",
			"project",
			"system",
			{ kind: "ttl", ttlMs: 1_800_000, expiresAt: null },
			now,
		);
		expect(updated).toEqual({
			kind: "ttl",
			ttlMs: 1_800_000,
			expiresAt: "2026-12-01T12:30:00.000Z",
		});
		expect((await deps.creds.kept())[0]?.policy).toEqual(updated);
		expect((await deps.creds.history("FLEX_KEY"))[0]?.policy).toEqual(updated);
	});
});
