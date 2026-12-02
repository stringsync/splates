import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { CredRequest } from "@splates/server/creds";
import { REQUEST } from "./creds-testing";
import {
	act,
	cleanup,
	fireEvent,
	resize,
	Testing,
	waitFor,
	within,
} from "./testing";

describe("App's creds on a phone", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
		resize(390, 844);
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
		resize(1024, 768);
	});

	// A phone has no tabs: its drawer opens the page by its address.
	const openCreds = async (creds: CredRequest[]) => {
		const view = await testing.open({ creds });
		await act(async () => {
			location.hash = "#creds";
			dispatchEvent(new HashChangeEvent("hashchange"));
		});
		return view;
	};

	it("puts a request's Dismiss beside Save, under the privacy line", async () => {
		const view = await openCreds([REQUEST]);

		const request = await waitFor(() =>
			view.getByRole("listitem", { name: "requested CLOUDFLARE_TOKEN" }),
		);
		const save = within(request).getByRole("button", { name: "Save" });
		const dismiss = within(request).getByRole("button", { name: "Dismiss" });
		expect(save.parentElement).toBe(dismiss.parentElement);
		expect(save.previousElementSibling).toBe(dismiss);
		expect(
			within(request)
				.getByLabelText("Value of CLOUDFLARE_TOKEN")
				.parentElement?.contains(save),
		).toBe(false);
		await act(async () => fireEvent.click(dismiss));

		expect(testing.posted("/api/creds/CLOUDFLARE_TOKEN/dismiss")).toHaveLength(
			1,
		);
	});

	it("keeps a kept cred's actions in a menu, and removes one only once confirmed", async () => {
		testing.kept = {
			...testing.kept,
			kept: [
				{
					name: "TUNNEL_TOKEN",
					scope: "device",
					provider: "system",
					savedBy: null,
					policy: { kind: "keep" },
					aliveSince: null,
					historyCount: 0,
				},
			],
		};
		const view = await openCreds([]);

		const row = await waitFor(() =>
			view.getByRole("listitem", { name: "TUNNEL_TOKEN" }),
		);
		expect(within(row).queryByRole("button", { name: "Remove" })).toBeNull();
		await act(async () =>
			fireEvent.click(
				within(row).getByRole("button", { name: "Actions on TUNNEL_TOKEN" }),
			),
		);
		const remove = await waitFor(() =>
			view.getByRole("menuitem", { name: "Remove" }),
		);
		await act(async () => fireEvent.click(remove));
		expect(testing.posts).toHaveLength(0);
		await act(async () =>
			fireEvent.click(
				within(row).getByRole("button", { name: "Remove TUNNEL_TOKEN" }),
			),
		);

		expect(
			testing.posted("/api/creds/TUNNEL_TOKEN?scope=device&provider=system"),
		).toEqual([{ method: "DELETE", body: {} }]);
	});

	it("replaces a kept cred from its menu, with Cancel to put the field away", async () => {
		testing.kept = {
			...testing.kept,
			kept: [
				{
					name: "DATABASE_URL",
					scope: "project",
					provider: "system",
					savedBy: null,
					policy: { kind: "keep" },
					aliveSince: null,
					historyCount: 0,
				},
			],
		};
		const view = await openCreds([]);

		const row = await waitFor(() =>
			view.getByRole("listitem", { name: "DATABASE_URL" }),
		);
		await act(async () =>
			fireEvent.click(
				within(row).getByRole("button", { name: "Actions on DATABASE_URL" }),
			),
		);
		const replace = await waitFor(() =>
			view.getByRole("menuitem", { name: "Replace" }),
		);
		await act(async () => fireEvent.click(replace));
		expect(within(row).getByLabelText("Value of DATABASE_URL")).toBeTruthy();
		await act(async () =>
			fireEvent.click(within(row).getByRole("button", { name: "Cancel" })),
		);

		expect(within(row).queryByLabelText("Value of DATABASE_URL")).toBeNull();
	});

	it("keeps the ephemeral countdown and Clear value strip visible on a phone", async () => {
		const expiresAt = new Date(
			Date.now() + 23 * 3_600_000 + 30 * 60_000,
		).toISOString();
		testing.kept = {
			...testing.kept,
			kept: [
				{
					name: "STRIPE_TEST_SECRET_KEY",
					scope: "project",
					provider: "system",
					savedBy: null,
					policy: { kind: "ttl", ttlMs: 86_400_000, expiresAt },
					aliveSince: "2026-12-01T12:10:00.000Z",
					historyCount: 1,
				},
			],
		};
		const view = await openCreds([]);

		const row = await waitFor(() =>
			view.getByRole("listitem", { name: "STRIPE_TEST_SECRET_KEY" }),
		);
		expect(row.textContent).toContain("Clears in 23h · 24h TTL");
		await act(async () =>
			fireEvent.click(within(row).getByRole("button", { name: "Clear value" })),
		);

		expect(testing.posted("/api/creds/STRIPE_TEST_SECRET_KEY/clear")).toEqual([
			{ method: "POST", body: { scope: "project", provider: "system" } },
		]);
	});

	it("puts Cleared row actions in the overflow menu on a phone", async () => {
		testing.kept = {
			...testing.kept,
			cleared: [
				{
					name: "STRIPE_LIVE_SECRET_KEY",
					scope: "device",
					provider: "system",
					savedBy: null,
					policy: { kind: "task", task: "prod-stripe-setup" },
					lastWindow: {
						name: "STRIPE_LIVE_SECRET_KEY",
						scope: "device",
						provider: "system",
						savedAt: "2026-11-20T15:57:00.000Z",
						clearedAt: "2026-11-20T16:42:00.000Z",
						policy: { kind: "task", task: "prod-stripe-setup" },
						task: "prod-stripe-setup",
						savedBy: null,
						clearReason: "task_merged",
					},
					historyCount: 1,
					recipe: {
						purpose: "Set up live Stripe prices.",
						instructions: "Copy from Stripe Dashboard.",
						task: "prod-stripe-setup",
					},
				},
			],
		};
		testing.credHistories.STRIPE_LIVE_SECRET_KEY = [
			{
				name: "STRIPE_LIVE_SECRET_KEY",
				scope: "device",
				provider: "system",
				savedAt: "2026-11-20T15:57:00.000Z",
				clearedAt: "2026-11-20T16:42:00.000Z",
				policy: { kind: "task", task: "prod-stripe-setup" },
				task: "prod-stripe-setup",
				savedBy: null,
				clearReason: "task_merged",
			},
		];
		const view = await openCreds([]);

		const row = await waitFor(() =>
			view.getByRole("listitem", { name: "cleared STRIPE_LIVE_SECRET_KEY" }),
		);
		expect(within(row).queryByRole("button", { name: "Fill" })).toBeNull();
		await act(async () =>
			fireEvent.click(
				within(row).getByRole("button", {
					name: "Actions on STRIPE_LIVE_SECRET_KEY",
				}),
			),
		);
		const history = await waitFor(() =>
			view.getByRole("menuitem", { name: "History" }),
		);
		await act(async () => fireEvent.click(history));
		const trail = await waitFor(() =>
			within(row).getByLabelText("Live windows for STRIPE_LIVE_SECRET_KEY"),
		);
		expect(trail.textContent).toContain("1 total");

		await act(async () =>
			fireEvent.click(
				within(row).getByRole("button", {
					name: "Actions on STRIPE_LIVE_SECRET_KEY",
				}),
			),
		);
		const del = await waitFor(() =>
			view.getByRole("menuitem", { name: "Delete" }),
		);
		await act(async () => fireEvent.click(del));
		expect(testing.posts).toHaveLength(0);
		await act(async () =>
			fireEvent.click(
				within(row).getByRole("button", {
					name: "Delete STRIPE_LIVE_SECRET_KEY",
				}),
			),
		);
		expect(
			testing.posted(
				"/api/creds/STRIPE_LIVE_SECRET_KEY?scope=device&provider=system",
			),
		).toEqual([{ method: "DELETE", body: {} }]);
	});
});
