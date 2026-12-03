import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { App, type PanelCapture } from "./app";
import { PanelStore } from "./panel-store";
import {
	formatClipEvent,
	formatDuration,
	formatMicSummary,
} from "./zero-state";

test("shows Next recording context and omits history before clip 1", () => {
	const store = new PanelStore({ phase: "staged", mic: "on" });
	store.set({ device: "MacBook Pro Mic" });
	store.apply({ type: "name", name: "warm-cedar-lynx" });
	store.apply({
		type: "context",
		following: ["Console", "network", "docker:api", "server.log", "cloud"],
	});

	const html = renderToStaticMarkup(<App capture={makeCapture(store)} />);
	expect(html).toContain("warm-cedar-lynx");
	expect(html).toContain("Next recording");
	expect(html).toContain("Console, network, docker:api, server.log, cloud");
	expect(html).toContain("MacBook Pro Mic");
	expect(html).toContain('aria-label="New random name"');
	expect(html).not.toContain("Recorded this session");
	// Keep rec completely decoupled from Splates.
	expect(html).not.toContain("On save");
	expect(html).not.toContain("Autopick");
	expect(html).not.toContain("Cancel");
});

test("renders session history with processing, saved, and expanded Copy name and Copy path", () => {
	const store = new PanelStore({ phase: "staged", mic: "muted" });
	store.apply({ type: "name", name: "warm-cedar-lynx" });

	store.beginStart();
	store.beginRecording(1_000);
	store.appendSignal(
		{
			type: "signal",
			at: 15_000,
			kind: "dead-click",
			title: "Click did nothing",
			detail: "Submit order",
		},
		store.epoch,
	);
	store.appendSignal(
		{
			type: "signal",
			at: 30_000,
			kind: "request-failed",
			title: "Request failed",
			detail: "POST /api/orders · 500",
		},
		store.epoch,
	);
	store.apply({
		type: "saved",
		name: "brave-copper-otter",
		dir: "/tmp/rec/2026-12-03-16-42-10",
		startedAt: 1_000,
		stoppedAt: 43_000,
	});
	store.apply({
		type: "processed",
		name: "brave-copper-otter",
		dir: "/tmp/rec/2026-12-03-16-42-10",
	});
	store.apply({
		type: "saved",
		name: "quiet-amber-finch",
		dir: "/tmp/rec/2026-12-03-16-44-00",
		startedAt: 50_000,
		stoppedAt: 81_000,
	});

	const collapsedHtml = renderToStaticMarkup(
		<App capture={makeCapture(store)} />,
	);
	expect(collapsedHtml).toContain("Recorded this session · 2");
	expect(collapsedHtml).toContain("quiet-amber-finch");
	expect(collapsedHtml).toContain("Processing…");
	expect(collapsedHtml).toContain("brave-copper-otter");
	expect(collapsedHtml).toContain("Saved · 0:42 · 2 events");
	expect(collapsedHtml).toContain('aria-label="Copy brave-copper-otter"');
	expect(collapsedHtml).not.toContain("Copy path");

	// Expand brave-copper-otter inline to inspect events and Copy name / Copy path pills.
	const savedClip = store.state.history.find(
		(clip) => clip.name === "brave-copper-otter",
	);
	if (!savedClip) {
		throw new Error("expected saved clip");
	}
	store.toggleClip(savedClip.id);

	const expandedHtml = renderToStaticMarkup(
		<App capture={makeCapture(store)} />,
	);
	expect(expandedHtml).toContain("0:29");
	expect(expandedHtml).toContain("POST /api/orders · 500");
	expect(expandedHtml).toContain("0:14");
	expect(expandedHtml).toContain("Click did nothing · Submit order");
	expect(expandedHtml).toContain("Copy name");
	expect(expandedHtml).toContain("Copy path");
	expect(expandedHtml).not.toContain("Open in");
});

test("hides reroll button while recording and formats mic, duration, and event summaries", () => {
	const store = new PanelStore({ phase: "recording", mic: "none" });
	store.apply({ type: "name", name: "brave-copper-otter" });

	const html = renderToStaticMarkup(<App capture={makeCapture(store)} />);
	expect(html).not.toContain('aria-label="New random name"');
	expect(html).not.toContain("Next recording");

	expect(formatDuration(0)).toBe("0:00");
	expect(formatDuration(42)).toBe("0:42");
	expect(formatDuration(125)).toBe("2:05");
	expect(formatMicSummary({ ...store.state, mic: "none" })).toBe("No mic");
	expect(formatMicSummary({ ...store.state, mic: "off" })).toBe("Off");
	expect(formatMicSummary({ ...store.state, mic: "muted" })).toBe("Muted");
	expect(
		formatMicSummary({ ...store.state, mic: "on", device: "USB Mic" }),
	).toBe("USB Mic");
	expect(
		formatClipEvent({
			id: 1,
			offsetSec: 5,
			kind: "request-failed",
			title: "Request failed",
			detail: "POST /api/orders · 500",
		}),
	).toBe("POST /api/orders · 500");
});

function makeCapture(store: PanelStore): PanelCapture {
	return {
		events: store.events,
		get state() {
			return store.state;
		},
		start() {
			store.beginStart();
		},
		async stop() {
			store.beginSaving(0);
		},
		remark() {},
		setMicEnabled() {},
		chooseMic() {},
		openMicSettings() {},
		rerollName() {},
		toggleClip(id) {
			store.toggleClip(id);
		},
	};
}
