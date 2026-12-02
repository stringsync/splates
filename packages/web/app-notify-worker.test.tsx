import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { RunState } from "@splates/server/ship";
import { FakeWorkers } from "./fake-workers";
import { SHIP_BUS } from "./ship-run-bus";
import {
	act,
	cleanup,
	conversation,
	details,
	resize,
	Testing,
	waitFor,
} from "./testing";

/** A browser that lets the page notify, keeping what it showed. */
class FakeNotification {
	static permission: NotificationPermission = "granted";
	static shown: string[] = [];
	onclick: (() => void) | null = null;
	constructor(title: string) {
		FakeNotification.shown.push(title);
	}
	close(): void {}
}

describe("App's notifications through a service worker", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
		FakeNotification.shown = [];
		Object.assign(globalThis, { Notification: FakeNotification });
		// On, and in front too, so the page notifies while the test has it.
		localStorage.setItem(
			"splates.settings",
			JSON.stringify({
				"notifications.on": true,
				"notifications.inFront": true,
			}),
		);
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
		Reflect.deleteProperty(globalThis, "Notification");
		Reflect.deleteProperty(navigator, "serviceWorker");
		resize(1024, 768);
	});

	/** Opens the page holding one running conversation. */
	const open = async () => {
		const runs = conversation({ id: "c1", title: "Fix", status: "running" });
		testing.talk = {
			agents: [{ id: "claude", name: "Claude", settings: [], limits: [] }],
			conversations: [runs],
		};
		const view = await testing.open({ tasks: [details({ task: "alpha" })] });
		return { view, runs };
	};

	it("notifies on a phone, which has no sidebar list", async () => {
		resize(390, 844);
		const { runs } = await open();

		await testing.say({ ...runs, status: "failed", error: "agent exited" });

		expect(FakeNotification.shown).toEqual(["Fix"]);
	});

	it("shows a notice through the worker, carrying where it opens, and opens the row its click names", async () => {
		const workers = new FakeWorkers(true).install();
		const { runs } = await open();

		await testing.say({ ...runs, status: "failed", error: "agent exited" });

		await waitFor(() =>
			expect(workers.shown).toEqual([
				{
					title: "Fix",
					data: {
						key: "conversation c1",
						url: `${location.origin}${location.pathname}${location.search}#conversations/c1`,
					},
				},
			]),
		);
		expect(FakeNotification.shown).toEqual([]);
		await act(async () => workers.clicked("conversation c1"));
		expect(location.hash).toBe("#conversations/c1");
	});

	it("shows a notice on its own when no worker is registered", async () => {
		new FakeWorkers(false).install();
		const { runs } = await open();

		await testing.say({ ...runs, status: "failed", error: "agent exited" });

		await waitFor(() => expect(FakeNotification.shown).toEqual(["Fix"]));
	});

	it("subscribes to the server's pushes, and lets them show the notices", async () => {
		const workers = new FakeWorkers(true, true).install();
		const { runs } = await open();
		await waitFor(() =>
			expect(
				testing.posts.some((each) =>
					each.path.startsWith("/api/push/subscription"),
				),
			).toBe(true),
		);

		await testing.say({ ...runs, status: "failed", error: "agent exited" });

		expect(workers.shown).toEqual([]);
		expect(FakeNotification.shown).toEqual([]);
	});

	it("shows a ship notice through the worker when only ship notifications are on, opening its run on click", async () => {
		localStorage.setItem(
			"splates.settings",
			JSON.stringify({
				"notifications.on": false,
				"notifications.ships.on": true,
				"notifications.ships.inFront": true,
			}),
		);
		const workers = new FakeWorkers(true).install();
		await open();
		const step = {
			id: "publish",
			does: "Publish to npm",
			dependencies: [],
			status: "running" as const,
			output: [],
			prompts: [],
		};
		const target = {
			name: "@stringsync/mdom",
			command: "bin/mdom ship",
			dependencies: [],
			steps: [step],
		};
		const running: RunState = {
			id: "r1",
			started: 1,
			status: "running",
			notes: [],
			targets: [target],
		};
		await act(async () =>
			SHIP_BUS.dispatch("run", { id: "r1", state: running }),
		);
		const done: RunState = {
			...running,
			status: "done",
			targets: [
				{
					...target,
					released: "1.4.0",
					steps: [{ ...step, status: "done" }],
				},
			],
		};
		await act(async () => SHIP_BUS.dispatch("run", { id: "r1", state: done }));

		await waitFor(() =>
			expect(workers.shown).toEqual([
				{
					title: "Shipped",
					data: {
						key: "ship r1 done",
						url: `${location.origin}${location.pathname}${location.search}#ships/r1`,
					},
				},
			]),
		);
		await act(async () => workers.clicked("ship r1 done"));
		expect(location.hash).toBe("#ships/r1");
	});
});
