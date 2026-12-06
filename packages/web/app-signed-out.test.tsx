import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { send } from "./api";
import {
	act,
	cleanup,
	conversation,
	fireEvent,
	resize,
	Testing,
	waitFor,
} from "./testing";

describe("App's signed-out indicator", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
		resize(1024, 768);
	});

	it("shows an amber Signed out button immediately on Access expiry, opens a Refresh popover, and never auto-reloads", async () => {
		const view = await testing.openConversations([
			conversation({ id: "c1", title: "Work in progress" }),
		]);

		testing.signOut();
		await act(async () => {
			testing.stream?.onerror?.();
		});

		const trigger = await waitFor(() =>
			view.getByRole("button", { name: "Signed out" }),
		);
		expect(trigger.textContent).toBe("Signed out");
		expect(testing.reloads).toBe(0);
		expect(view.queryByRole("alert")).toBeNull();

		await act(async () => fireEvent.click(trigger));
		await waitFor(() => view.getByText(/Cloudflare Access session expired/i));
		expect(testing.reloads).toBe(0);

		const refresh = view.getByRole("button", { name: "Refresh" });
		await act(async () => fireEvent.click(refresh));
		expect(testing.reloads).toBe(1);
	});

	it("shows Signed out on phones inside an open conversation", async () => {
		resize(390, 844);
		const view = await testing.openConversations(
			[conversation({ id: "c1", title: "Phone draft" })],
			"c1",
		);

		testing.signOut();
		await act(async () => {
			testing.stream?.onerror?.();
		});

		const trigger = await waitFor(() =>
			view.getByRole("button", { name: "Signed out" }),
		);
		expect(trigger.textContent).toBe("Signed out");
		expect(testing.reloads).toBe(0);
	});

	it("clears the indicator automatically once signed back in and returning to the tab", async () => {
		const view = await testing.openConversations([
			conversation({ id: "c1", title: "Work in progress" }),
		]);

		testing.signOut();
		await act(async () => {
			testing.stream?.onerror?.();
		});
		await waitFor(() => view.getByRole("button", { name: "Signed out" }));

		testing.signIn();
		await act(async () => {
			document.dispatchEvent(new Event("visibilitychange"));
		});

		await waitFor(() => {
			expect(view.queryByRole("button", { name: "Signed out" })).toBeNull();
		});
	});

	it("detects Access expiry on the first failed API request even while the live stream is still open", async () => {
		const view = await testing.openConversations([
			conversation({ id: "c1", title: "Active stream" }),
		]);

		testing.signOut();
		let failed = false;
		await act(async () => {
			try {
				await send("/api/todos", { body: "{}" });
			} catch {
				failed = true;
			}
		});
		expect(failed).toBe(true);

		const trigger = await waitFor(() =>
			view.getByRole("button", { name: "Signed out" }),
		);
		expect(trigger.textContent).toBe("Signed out");
		expect(testing.reloads).toBe(0);
	});
});
