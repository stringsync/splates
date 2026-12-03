import { describe, expect, it } from "bun:test";
import { ShipCommands } from "./ship-commands";
import { ShipPlanRoutes } from "./ship-plan-routes";
import {
	assembleSuggestedRelease,
	EMPTY_SUGGESTED_RELEASE,
} from "./suggested-release";
import { FakeShipPs } from "./testing";

const mdomPlan = {
	name: "@stringsync/mdom",
	bump: "patch" as const,
	dependencies: [],
	steps: [{ id: "publish", does: "Publish mdom" }],
};

const vexmlPlan = {
	name: "@stringsync/vexml",
	bump: "patch" as const,
	dependencies: ["@stringsync/mdom"],
	steps: [{ id: "publish", does: "Publish vexml" }],
};

const listing = {
	targets: [
		{ command: "bin/mdom ship", plan: mdomPlan },
		{ command: "bin/vex ship", plan: vexmlPlan },
	],
	errors: [],
};

describe("assembleSuggestedRelease", () => {
	it("returns empty when no target is recommended", () => {
		const result = assembleSuggestedRelease(
			listing,
			{
				"@stringsync/mdom": {
					bump: "patch",
					reason: "1 bug fix",
					ready: { recommend: false },
				},
			},
			{ "@stringsync/mdom": 2, "@stringsync/vexml": 0 },
		);
		expect(result).toEqual(EMPTY_SUGGESTED_RELEASE);
	});

	it("expands a ready target with unshipped upstream dependencies in wave order", () => {
		const result = assembleSuggestedRelease(
			listing,
			{
				"@stringsync/mdom": {
					bump: "patch",
					reason: "1 bug fix",
					entries: [
						{
							file: "fix-parser.md",
							bump: "patch",
							category: "fixed",
							summary: "Fix parser",
							body: "Fix parser",
						},
					],
					ready: { recommend: false },
				},
				"@stringsync/vexml": {
					bump: "minor",
					reason: "1 bug fix, 2 new features",
					entries: [
						{
							file: "fix-slur.md",
							bump: "patch",
							category: "fixed",
							summary: "Fix slur",
							body: "Fix slur",
						},
						{
							file: "add-loupe.md",
							bump: "minor",
							category: "added",
							summary: "Add loupe",
							body: "Add loupe",
						},
					],
					ready: {
						recommend: true,
						reason: "1 bug fix waiting 4 days, 2 new features",
					},
				},
			},
			{ "@stringsync/mdom": 3, "@stringsync/vexml": 5 },
		);
		expect(result.waves).toEqual([["@stringsync/mdom"], ["@stringsync/vexml"]]);
		expect(
			result.targets.map((target) => [
				target.name,
				target.reason,
				target.requiredBy,
			]),
		).toEqual([
			["@stringsync/mdom", "dependency", ["@stringsync/vexml"]],
			["@stringsync/vexml", "ready", undefined],
		]);
		expect(result.key.length).toBeGreaterThan(0);
		expect(result.dismissed).toBe(false);
	});

	it("marks dismissed only while the fingerprint matches and un-dismisses when a new entry arrives", () => {
		const baseEntries = [
			{
				file: "fix-slur.md",
				bump: "patch" as const,
				category: "fixed" as const,
				summary: "Fix slur",
				body: "Fix slur",
			},
		];
		const first = assembleSuggestedRelease(
			listing,
			{
				"@stringsync/vexml": {
					bump: "patch",
					reason: "1 bug fix",
					entries: baseEntries,
					ready: { recommend: true, reason: "1 bug fix waiting 4 days" },
				},
			},
			{ "@stringsync/mdom": 0, "@stringsync/vexml": 2 },
		);
		expect(first.waves).toEqual([["@stringsync/vexml"]]);

		const dismissed = assembleSuggestedRelease(
			listing,
			{
				"@stringsync/vexml": {
					bump: "patch",
					reason: "1 bug fix",
					entries: baseEntries,
					ready: { recommend: true, reason: "1 bug fix waiting 4 days" },
				},
			},
			{ "@stringsync/mdom": 0, "@stringsync/vexml": 2 },
			first.key,
		);
		expect(dismissed.dismissed).toBe(true);

		const withNewEntry = assembleSuggestedRelease(
			listing,
			{
				"@stringsync/vexml": {
					bump: "minor",
					reason: "1 new feature, 1 bug fix",
					entries: [
						...baseEntries,
						{
							file: "add-loupe.md",
							bump: "minor",
							category: "added",
							summary: "Add loupe",
							body: "Add loupe",
						},
					],
					ready: { recommend: true, reason: "1 bug fix waiting 4 days" },
				},
			},
			{ "@stringsync/mdom": 0, "@stringsync/vexml": 3 },
			first.key,
		);
		expect(withNewEntry.key).not.toBe(first.key);
		expect(withNewEntry.dismissed).toBe(false);
	});
});

describe("ShipPlanRoutes suggested release", () => {
	it("returns a wave-ordered suggested release and persists dismissal for its key", async () => {
		const routes = new ShipPlanRoutes(
			new ShipCommands(
				["bin/mdom ship", "bin/vex ship"],
				new FakeShipPs({
					"bin/mdom ship plan": mdomPlan,
					"bin/vex ship plan": vexmlPlan,
					"bin/mdom ship unshipped": { "@stringsync/mdom": 2 },
					"bin/vex ship unshipped": { "@stringsync/vexml": 4 },
					"bin/mdom ship suggest": {
						"@stringsync/mdom": {
							bump: "patch",
							reason: "1 bug fix",
							ready: { recommend: false },
						},
					},
					"bin/vex ship suggest": {
						"@stringsync/vexml": {
							bump: "minor",
							reason: "2 features, 1 fix",
							entries: [
								{
									file: "fix-slur.md",
									bump: "patch",
									category: "fixed",
									summary: "Fix slur",
									body: "Fix slur",
								},
							],
							ready: {
								recommend: true,
								reason: "1 bug fix waiting 4 days, 2 new features",
							},
						},
					},
				}),
				"/r",
			),
		);

		const before = await (await routes.shipSuggestedRelease()).json();
		expect(before.waves).toEqual([["@stringsync/mdom"], ["@stringsync/vexml"]]);
		expect(before.dismissed).toBe(false);
		expect(before.key).toBeString();

		const badDismiss = await routes.shipSuggestedReleaseDismiss(
			new Request("http://x/api/ship/suggested-release/dismiss", {
				method: "POST",
				body: JSON.stringify({ key: "" }),
			}),
		);
		expect(badDismiss.status).toBe(400);

		const okDismiss = await routes.shipSuggestedReleaseDismiss(
			new Request("http://x/api/ship/suggested-release/dismiss", {
				method: "POST",
				body: JSON.stringify({ key: before.key }),
			}),
		);
		expect(okDismiss.status).toBe(200);

		const after = await (await routes.shipSuggestedRelease()).json();
		expect(after.key).toBe(before.key);
		expect(after.dismissed).toBe(true);
	});
});
