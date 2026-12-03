import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ShipsPage } from "./ships-page";
import { cleanup, fireEvent, render, waitFor, within } from "./testing-library";
import { forgetSuggestedRelease } from "./use-suggested-release";

describe("ShipsPage Suggested release tray", () => {
	const realFetch = globalThis.fetch;

	beforeEach(() => {
		history.replaceState(null, "", "#ships");
		forgetSuggestedRelease();
	});

	afterEach(() => {
		cleanup();
		forgetSuggestedRelease();
		globalThis.fetch = realFetch;
	});

	test("shows the Variant D3 tray, jumps straight to pre-filled Review, and never auto-starts a ship", async () => {
		const postedPlans: unknown[] = [];
		let started = false;
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("/api/ship/suggested-release")) {
				return Response.json(sampleBundle);
			}
			if (url.includes("/api/ship/targets")) {
				return Response.json({ targets: [mdomPlan, vexmlPlan], errors: [] });
			}
			if (url.includes("/api/ship/current")) {
				return Response.json({
					"@stringsync/mdom": "0.8.1",
					"@stringsync/vexml": "1.4.2",
				});
			}
			if (url.includes("/api/ship/unshipped")) {
				return Response.json({
					"@stringsync/mdom": 2,
					"@stringsync/vexml": 5,
				});
			}
			if (url.includes("/api/ship/suggestions")) {
				return Response.json({
					"@stringsync/mdom": sampleBundle.targets[0]?.suggestion,
					"@stringsync/vexml": sampleBundle.targets[1]?.suggestion,
				});
			}
			if (url.includes("/api/ship/versions")) {
				return Response.json({});
			}
			if (url.includes("/api/ship/plan")) {
				postedPlans.push(JSON.parse(String(init?.body ?? "{}")));
				return Response.json({
					waves: [["@stringsync/mdom"], ["@stringsync/vexml"]],
					targets: [
						{
							name: "@stringsync/mdom",
							command: "bin/mdom ship",
							bump: "patch",
							version: "0.8.2",
							dependencies: [],
							steps: [{ id: "publish", does: "Publish mdom" }],
							waves: [["publish"]],
						},
						{
							name: "@stringsync/vexml",
							command: "bin/vex ship",
							bump: "minor",
							version: "1.5.0",
							dependencies: ["@stringsync/mdom"],
							steps: [{ id: "publish", does: "Publish vexml" }],
							waves: [["publish"]],
						},
					],
					offered: [],
					errors: [],
				});
			}
			if (url.includes("/api/ship/runs") && init?.method === "POST") {
				started = true;
			}
			return Response.json({ runs: [] });
		}) as unknown as typeof fetch;

		const view = render(<ShipsPage />);
		const tray = await view.findByRole("region", { name: "Suggested release" });
		expect(within(tray).getByText("@stringsync/mdom")).toBeTruthy();
		expect(within(tray).getByText("@stringsync/vexml")).toBeTruthy();
		expect(within(tray).getByText(/Needed by vexml/)).toBeTruthy();
		expect(
			within(tray).getByText(/1 bug fix waiting 4 days, 2 new features/),
		).toBeTruthy();
		// No checkboxes inside the Suggested release tray.
		expect(within(tray).queryAllByRole("checkbox")).toHaveLength(0);

		const reviewButton = within(tray).getAllByRole("button", {
			name: /Review suggested ship/,
		})[0] as HTMLElement;
		fireEvent.click(reviewButton);

		expect(await view.findByText("Ready to ship 2 targets")).toBeTruthy();
		expect(view.getByRole("button", { name: /Approve/ })).toBeTruthy();
		expect(postedPlans).toEqual([
			{
				picks: [
					{ name: "@stringsync/mdom", bump: "patch" },
					{ name: "@stringsync/vexml", bump: "minor" },
				],
			},
		]);
		expect(started).toBe(false);
	});

	test("Dismiss hides the tray immediately and persists dismissal for its fingerprint", async () => {
		const dismissedKeys: string[] = [];
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("/api/ship/suggested-release/dismiss")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as { key?: string };
				if (body.key) {
					dismissedKeys.push(body.key);
				}
				return Response.json({});
			}
			if (url.includes("/api/ship/suggested-release")) {
				return Response.json(sampleBundle);
			}
			if (url.includes("/api/ship/targets")) {
				return Response.json({ targets: [mdomPlan, vexmlPlan], errors: [] });
			}
			if (url.includes("/api/ship/runs")) {
				return Response.json({ runs: [] });
			}
			return Response.json({});
		}) as unknown as typeof fetch;

		const view = render(<ShipsPage />);
		const tray = await view.findByRole("region", { name: "Suggested release" });
		const dismissButton = within(tray).getAllByRole("button", {
			name: "Dismiss",
		})[0] as HTMLElement;
		fireEvent.click(dismissButton);

		await waitFor(() =>
			expect(
				view.queryByRole("region", { name: "Suggested release" }),
			).toBeNull(),
		);
		await waitFor(() => expect(dismissedKeys).toEqual(["bundle-key-1"]));
	});
});

const mdomPlan = {
	command: "bin/mdom ship",
	plan: {
		name: "@stringsync/mdom",
		bump: "patch" as const,
		dependencies: [],
		steps: [{ id: "publish", does: "Publish mdom" }],
	},
};

const vexmlPlan = {
	command: "bin/vex ship",
	plan: {
		name: "@stringsync/vexml",
		bump: "patch" as const,
		dependencies: ["@stringsync/mdom"],
		steps: [{ id: "publish", does: "Publish vexml" }],
	},
};

const sampleBundle = {
	waves: [["@stringsync/mdom"], ["@stringsync/vexml"]],
	targets: [
		{
			name: "@stringsync/mdom",
			reason: "dependency" as const,
			requiredBy: ["@stringsync/vexml"],
			suggestion: {
				bump: "patch" as const,
				reason: "1 bug fix",
			},
			unshipped: 2,
		},
		{
			name: "@stringsync/vexml",
			reason: "ready" as const,
			suggestion: {
				bump: "minor" as const,
				reason: "2 new features, 1 bug fix",
				ready: {
					recommend: true,
					reason: "1 bug fix waiting 4 days, 2 new features",
				},
			},
			unshipped: 5,
		},
	],
	key: "bundle-key-1",
	dismissed: false,
};
