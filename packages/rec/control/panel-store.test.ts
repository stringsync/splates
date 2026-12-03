import { expect, test } from "bun:test";
import { PanelStore } from "./panel-store";

test("clears live signals and speaking into zero state on save and appends clip history", () => {
	const store = new PanelStore({ phase: "staged", mic: "on" });
	store.apply({ type: "name", name: "brave-copper-otter" });
	store.beginStart();
	store.beginRecording(10_000);

	const epoch = store.epoch;
	store.appendSignal(
		{
			type: "signal",
			at: 24_000,
			kind: "dead-click",
			title: "Click did nothing",
			detail: "Submit order",
		},
		epoch,
	);
	store.appendSignal(
		{
			type: "signal",
			at: 39_000,
			kind: "request-failed",
			title: "Request failed",
			detail: "POST /api/orders · 500",
		},
		epoch,
	);
	store.apply({ type: "speech-live", text: "this button failed" });
	store.beginSaving(52_000);

	store.apply({
		type: "saved",
		name: "brave-copper-otter",
		dir: "/tmp/rec/2026-12-03-16-42-10",
		startedAt: 10_000,
		stoppedAt: 52_000,
	});
	store.apply({ type: "name", name: "warm-cedar-lynx" });

	expect(store.state.phase).toBe("staged");
	expect(store.state.name).toBe("warm-cedar-lynx");
	expect(store.state.signals).toEqual([]);
	expect(store.state.speaking).toBeNull();
	expect(store.state.history).toEqual([
		{
			id: 1,
			name: "brave-copper-otter",
			dir: "/tmp/rec/2026-12-03-16-42-10",
			durationSec: 42,
			status: "processing",
			events: [
				{
					id: 2,
					offsetSec: 29,
					kind: "request-failed",
					title: "Request failed",
					detail: "POST /api/orders · 500",
				},
				{
					id: 1,
					offsetSec: 14,
					kind: "dead-click",
					title: "Click did nothing",
					detail: "Submit order",
				},
			],
		},
	]);

	// Late thumbnails from the previous recording epoch must not leak into zero state.
	store.appendSignal(
		{
			type: "signal",
			at: 40_000,
			kind: "console-error",
			title: "Console error",
			detail: "late error",
		},
		epoch,
	);
	expect(store.state.signals).toEqual([]);
});

test("updates the matching history clip live when processing completes or fails", () => {
	const store = new PanelStore({ phase: "staged" });
	store.apply({
		type: "saved",
		name: "first-clip",
		dir: "/tmp/rec/1",
		startedAt: 1_000,
		stoppedAt: 20_000,
	});
	store.apply({
		type: "saved",
		name: "second-clip",
		dir: "/tmp/rec/2",
		startedAt: 30_000,
		stoppedAt: 61_000,
	});

	expect(store.state.history.map((clip) => clip.name)).toEqual([
		"second-clip",
		"first-clip",
	]);

	store.apply({ type: "processed", name: "first-clip", dir: "/tmp/rec/1" });
	expect(store.state.history[1]?.status).toBe("saved");
	expect(store.state.history[0]?.status).toBe("processing");

	store.apply({
		type: "process-failed",
		name: "second-clip",
		dir: "/tmp/rec/2",
		reason: "whisper failed",
	});
	expect(store.state.history[0]).toMatchObject({
		name: "second-clip",
		status: "failed",
		error: "whisper failed",
	});
});

test("clears live signals and records a failed clip with no dir when saving fails", () => {
	const store = new PanelStore({ phase: "staged" });
	store.apply({ type: "name", name: "brave-copper-otter" });
	store.beginStart();
	store.beginRecording(5_000);
	store.beginSaving(15_000);

	store.apply({
		type: "save-failed",
		name: "brave-copper-otter",
		message: "disk full",
	});

	expect(store.state.phase).toBe("staged");
	expect(store.state.signals).toEqual([]);
	expect(store.state.speaking).toBeNull();
	expect(store.state.history[0]).toEqual({
		id: 1,
		name: "brave-copper-otter",
		durationSec: 10,
		status: "failed",
		error: "disk full",
		events: [],
	});
});

test("updates Following context and resets expanded clip when starting a new recording", () => {
	const store = new PanelStore({ phase: "staged" });
	store.apply({
		type: "context",
		following: ["Console", "network", "docker:api", "app.log"],
	});
	expect(store.state.following).toEqual([
		"Console",
		"network",
		"docker:api",
		"app.log",
	]);

	store.apply({
		type: "saved",
		name: "clip-one",
		dir: "/tmp/1",
		startedAt: 0,
		stoppedAt: 5_000,
	});
	store.toggleClip(1);
	expect(store.state.expandedClipId).toBe(1);

	store.toggleClip(1);
	expect(store.state.expandedClipId).toBeNull();

	store.toggleClip(1);
	store.beginStart();
	expect(store.state.expandedClipId).toBeNull();
});
