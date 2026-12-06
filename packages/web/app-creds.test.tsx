import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { CredRequest } from "@splates/server/creds";
import { pasteAndSave, REQUEST } from "./creds-testing";
import { act, cleanup, fireEvent, Testing, waitFor, within } from "./testing";

describe("App's creds", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	const openCreds = async (creds: CredRequest[]) => {
		const view = await testing.open({ creds });
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^More \(/ })),
		);
		await act(async () =>
			fireEvent.click(view.getByRole("menuitem", { name: /Creds/ })),
		);
		return view;
	};

	it("dots Creds in the menu while a request waits, and counts nothing", async () => {
		const view = await testing.open({ creds: [REQUEST] });

		expect(
			view.getByRole("button", { name: /More pages need attention/ }),
		).toBeTruthy();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^More \(/ })),
		);
		const tab = await view.findByRole("menuitem", { name: /Creds/ });
		expect(
			within(tab).getByRole("img", { name: "creds requested" }),
		).toBeTruthy();
		expect(tab.textContent).toBe("Creds");
	});

	it("leaves Creds plain once nothing waits", async () => {
		const view = await testing.open({
			creds: [{ ...REQUEST, status: "saved" }],
		});

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^More \(/ })),
		);
		const tab = await view.findByRole("menuitem", { name: /Creds/ });
		expect(
			within(tab).queryByRole("img", { name: "creds requested" }),
		).toBeNull();
	});

	it("shows a request with what it is for and how to get it, and saves what is pasted", async () => {
		const view = await openCreds([REQUEST]);

		const request = await waitFor(() =>
			view.getByRole("listitem", { name: "requested CLOUDFLARE_TOKEN" }),
		);
		expect(request.textContent).toContain(
			"To route splates.example.com to splates server.",
		);
		expect(request.textContent).toContain("Open API Tokens and create one.");
		expect(request.textContent).toContain("all projects");
		fireEvent.change(
			within(request).getByLabelText("Value of CLOUDFLARE_TOKEN"),
			{ target: { value: "cf-secret" } },
		);
		await act(async () =>
			fireEvent.click(within(request).getByRole("button", { name: "Save" })),
		);

		expect(testing.posted("/api/creds/CLOUDFLARE_TOKEN")).toEqual([
			{ method: "PUT", body: { value: "cf-secret", provider: "system" } },
		]);
		await waitFor(() =>
			expect(
				within(request).getByRole("button", { name: "Saved" }),
			).toBeTruthy(),
		);
		expect(
			(
				within(request).getByLabelText(
					"Value of CLOUDFLARE_TOKEN",
				) as HTMLInputElement
			).value,
		).toBe("");
	});

	it("dismisses a request", async () => {
		const view = await openCreds([REQUEST]);

		const request = await waitFor(() =>
			view.getByRole("listitem", { name: "requested CLOUDFLARE_TOKEN" }),
		);
		await act(async () =>
			fireEvent.click(within(request).getByRole("button", { name: "Dismiss" })),
		);

		expect(testing.posted("/api/creds/CLOUDFLARE_TOKEN/dismiss")).toHaveLength(
			1,
		);
	});

	it("lists what is kept by name, and removes one only once confirmed", async () => {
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
				{
					name: "TUNNEL_TOKEN",
					scope: "device",
					provider: "system",
					savedBy: "splates tunnel setup",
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
		expect(row.textContent).toContain("saved by splates tunnel setup");
		expect(view.getByText(/in the macOS Keychain\./)).toBeTruthy();
		expect(within(row).queryByRole("button", { name: "Remove" })).toBeNull();
		expect(within(row).queryByRole("button", { name: "History" })).toBeNull();
		expect(within(row).queryByRole("button", { name: "Expiry" })).toBeNull();
		expect(within(row).getByRole("button", { name: "Replace" })).toBeTruthy();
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

	it("removes a cred being added without saving it", async () => {
		const view = await openCreds([]);

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Add credential" })),
		);
		fireEvent.change(view.getByLabelText("Name"), {
			target: { value: "STRIPE_KEY" },
		});
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Remove" })),
		);

		expect(view.queryByLabelText("Name")).toBeNull();
		expect(view.queryByLabelText("Value of STRIPE_KEY")).toBeNull();
		expect(testing.posts).toHaveLength(0);
	});

	it("keeps a value pasted on a requested cred to its store alone", async () => {
		const view = await openCreds([REQUEST]);

		const request = await waitFor(() =>
			view.getByRole("listitem", { name: "requested CLOUDFLARE_TOKEN" }),
		);
		await pasteAndSave(
			testing,
			within(request).getByLabelText("Value of CLOUDFLARE_TOKEN"),
			"cf-page-secret",
		);
	});

	it("keeps a replaced value to its store alone", async () => {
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
			fireEvent.click(within(row).getByRole("button", { name: "Replace" })),
		);
		await pasteAndSave(
			testing,
			within(row).getByLabelText("Value of DATABASE_URL"),
			"postgres://replaced-secret",
		);
	});

	it("keeps an added value to its store alone", async () => {
		const view = await openCreds([]);

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Add credential" })),
		);
		fireEvent.change(view.getByLabelText("Name"), {
			target: { value: "STRIPE_KEY" },
		});
		await pasteAndSave(
			testing,
			view.getByLabelText("Value of STRIPE_KEY"),
			"sk-added-secret",
		);
	});

	it("lets a requested cred choose an expiry policy including Until task ends", async () => {
		const view = await openCreds([REQUEST]);

		const request = await waitFor(() =>
			view.getByRole("listitem", { name: "requested CLOUDFLARE_TOKEN" }),
		);
		await act(async () =>
			fireEvent.click(
				within(request).getByRole("button", { name: "Until task ends" }),
			),
		);
		fireEvent.change(
			within(request).getByLabelText("Value of CLOUDFLARE_TOKEN"),
			{ target: { value: "cf-ephemeral" } },
		);
		await act(async () =>
			fireEvent.click(within(request).getByRole("button", { name: "Save" })),
		);

		expect(testing.posted("/api/creds/CLOUDFLARE_TOKEN")).toEqual([
			{
				method: "PUT",
				body: {
					value: "cf-ephemeral",
					provider: "system",
					policy: { kind: "task", task: "alpha" },
				},
			},
		]);
	});

	it("shows ephemeral Kept strip, clears value, updates policy, and expands live-window history", async () => {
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
		testing.credHistories.STRIPE_TEST_SECRET_KEY = [
			{
				name: "STRIPE_TEST_SECRET_KEY",
				scope: "project",
				provider: "system",
				savedAt: "2026-12-01T12:10:00.000Z",
				clearedAt: null,
				policy: { kind: "ttl", ttlMs: 86_400_000, expiresAt },
				task: null,
				savedBy: null,
				clearReason: null,
			},
		];
		const view = await openCreds([]);

		const row = await waitFor(() =>
			view.getByRole("listitem", { name: "STRIPE_TEST_SECRET_KEY" }),
		);
		expect(row.textContent).toContain("alive since");
		expect(row.textContent).toContain("Clears in 23h · 24h TTL");

		await act(async () =>
			fireEvent.click(
				within(row).getByRole("button", {
					name: "Actions on STRIPE_TEST_SECRET_KEY",
				}),
			),
		);
		const history = await waitFor(() =>
			view.getByRole("menuitem", { name: "History" }),
		);
		await act(async () => fireEvent.click(history));
		const trail = await waitFor(() =>
			within(row).getByLabelText("Live windows for STRIPE_TEST_SECRET_KEY"),
		);
		expect(trail.textContent).toContain("1 total");
		expect(trail.textContent).toContain("24h TTL · active");

		await act(async () =>
			fireEvent.click(
				within(row).getByRole("button", {
					name: "Actions on STRIPE_TEST_SECRET_KEY",
				}),
			),
		);
		const expiry = await waitFor(() =>
			view.getByRole("menuitem", { name: "Expiry" }),
		);
		await act(async () => fireEvent.click(expiry));
		await act(async () =>
			fireEvent.click(within(row).getByRole("button", { name: "1h" })),
		);
		await act(async () =>
			fireEvent.click(within(row).getByRole("button", { name: "Save expiry" })),
		);
		expect(testing.posted("/api/creds/STRIPE_TEST_SECRET_KEY/policy")).toEqual([
			{
				method: "PATCH",
				body: {
					scope: "project",
					provider: "system",
					policy: { kind: "ttl", ttlMs: 3_600_000, expiresAt: null },
				},
			},
		]);

		await act(async () =>
			fireEvent.click(within(row).getByRole("button", { name: "Clear value" })),
		);
		expect(testing.posted("/api/creds/STRIPE_TEST_SECRET_KEY/clear")).toEqual([
			{
				method: "POST",
				body: { scope: "project", provider: "system" },
			},
		]);
	});

	it("renders Cleared list with recipe, history, inline Fill, and confirmed Delete", async () => {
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
					historyCount: 2,
					recipe: {
						purpose: "Set up live Stripe prices.",
						instructions: "Copy from Stripe Dashboard → API keys.",
						task: "prod-stripe-setup",
					},
				},
				{
					name: "HAND_ADDED_KEY",
					scope: "project",
					provider: "system",
					savedBy: null,
					policy: { kind: "keep" },
					lastWindow: {
						name: "HAND_ADDED_KEY",
						scope: "project",
						provider: "system",
						savedAt: "2026-12-01T12:57:00.000Z",
						clearedAt: "2026-12-01T13:12:00.000Z",
						policy: { kind: "keep" },
						task: null,
						savedBy: null,
						clearReason: "manual",
					},
					historyCount: 1,
					recipe: null,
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
			{
				name: "STRIPE_LIVE_SECRET_KEY",
				scope: "device",
				provider: "system",
				savedAt: "2026-11-12T09:14:00.000Z",
				clearedAt: "2026-11-12T10:14:00.000Z",
				policy: { kind: "ttl", ttlMs: 3_600_000, expiresAt: null },
				task: null,
				savedBy: null,
				clearReason: "ttl",
			},
		];
		const view = await openCreds([]);

		const withRecipe = await waitFor(() =>
			view.getByRole("listitem", { name: "cleared STRIPE_LIVE_SECRET_KEY" }),
		);
		expect(withRecipe.textContent).toContain("last alive");
		expect(withRecipe.textContent).toContain("45m · task merged");
		expect(
			within(withRecipe).getByRole("button", { name: "How" }),
		).toBeTruthy();

		const noRecipe = view.getByRole("listitem", {
			name: "cleared HAND_ADDED_KEY",
		});
		expect(within(noRecipe).queryByRole("button", { name: "How" })).toBeNull();
		expect(noRecipe.textContent).toContain("15m · cleared manually");

		await act(async () =>
			fireEvent.click(
				within(withRecipe).getByRole("button", { name: "History" }),
			),
		);
		const trail = await waitFor(() =>
			within(withRecipe).getByLabelText(
				"Live windows for STRIPE_LIVE_SECRET_KEY",
			),
		);
		expect(trail.textContent).toContain("2 total");
		expect(trail.textContent).toContain(
			"for prod-stripe-setup · cleared on task merge",
		);
		expect(trail.textContent).toContain("1h TTL · expired automatically");

		await act(async () =>
			fireEvent.click(within(withRecipe).getByRole("button", { name: "Fill" })),
		);
		expect(withRecipe.textContent).toContain(
			"Copy from Stripe Dashboard → API keys.",
		);
		await act(async () =>
			fireEvent.click(within(withRecipe).getByRole("button", { name: "24h" })),
		);
		fireEvent.change(
			within(withRecipe).getByLabelText("Value of STRIPE_LIVE_SECRET_KEY"),
			{ target: { value: "sk_live_refilled" } },
		);
		await act(async () =>
			fireEvent.click(within(withRecipe).getByRole("button", { name: "Save" })),
		);
		expect(testing.posted("/api/creds/STRIPE_LIVE_SECRET_KEY")).toEqual([
			{
				method: "PUT",
				body: {
					value: "sk_live_refilled",
					scope: "device",
					provider: "system",
					policy: { kind: "ttl", ttlMs: 86_400_000, expiresAt: null },
				},
			},
		]);

		await act(async () =>
			fireEvent.click(within(noRecipe).getByRole("button", { name: "Delete" })),
		);
		expect(
			testing.posted("/api/creds/HAND_ADDED_KEY?scope=project&provider=system"),
		).toHaveLength(0);
		await act(async () =>
			fireEvent.click(
				within(noRecipe).getByRole("button", { name: "Delete HAND_ADDED_KEY" }),
			),
		);
		expect(
			testing.posted("/api/creds/HAND_ADDED_KEY?scope=project&provider=system"),
		).toEqual([{ method: "DELETE", body: {} }]);
	});
});
