import { expect, test } from "bun:test";
import { MemoryLogger } from "core/log";
import { ProcessingQueue } from "./processing-queue";

test("processes clips in order without a notifier in standalone mode", async () => {
	const seen: string[] = [];
	const release = Promise.withResolvers<void>();
	const queue = new ProcessingQueue(
		{
			process: async (dir) => {
				seen.push(dir);
				await release.promise;
				return true;
			},
		},
		new MemoryLogger(),
	);
	queue.enqueue("/sessions/1", "clip-1");
	queue.enqueue("/sessions/2", "clip-2");
	expect(queue.size).toBe(2);
	expect(queue.names()).toEqual(["clip-1", "clip-2"]);
	release.resolve();
	await queue.drain();
	expect(seen).toEqual(["/sessions/1", "/sessions/2"]);
	expect(queue.size).toBe(0);
	expect(queue.names()).toEqual([]);
});

test("notifies only after processing finishes and drain waits for the callback", async () => {
	const steps: string[] = [];
	const releaseProcess = Promise.withResolvers<void>();
	const releaseNotify = Promise.withResolvers<void>();
	const queue = new ProcessingQueue(
		{
			process: async (dir) => {
				steps.push(`process-start:${dir}`);
				await releaseProcess.promise;
				steps.push(`process-done:${dir}`);
				return true;
			},
		},
		new MemoryLogger(),
		{
			notifier: {
				notify: async (name, dir) => {
					steps.push(`notify-start:${name}:${dir}`);
					await releaseNotify.promise;
					steps.push(`notify-done:${name}:${dir}`);
				},
			},
		},
	);
	queue.enqueue("/sessions/1", "clip-1");
	let drained = false;
	const draining = queue.drain().then(() => {
		drained = true;
	});
	await Promise.resolve();
	expect(steps).toEqual(["process-start:/sessions/1"]);
	expect(drained).toBe(false);

	releaseProcess.resolve();
	await new Promise((resolve) => setTimeout(resolve, 10));
	expect(steps).toEqual([
		"process-start:/sessions/1",
		"process-done:/sessions/1",
		"notify-start:clip-1:/sessions/1",
	]);
	expect(queue.names()).toEqual(["clip-1"]);
	expect(drained).toBe(false);

	releaseNotify.resolve();
	await draining;
	expect(steps).toEqual([
		"process-start:/sessions/1",
		"process-done:/sessions/1",
		"notify-start:clip-1:/sessions/1",
		"notify-done:clip-1:/sessions/1",
	]);
	expect(queue.size).toBe(0);
});

test("skips callback when processing fails and still processes subsequent clips", async () => {
	const notified: Array<{ name: string; dir: string }> = [];
	const queue = new ProcessingQueue(
		{
			process: async (dir) => dir !== "/sessions/failed",
		},
		new MemoryLogger(),
		{
			notifier: {
				notify: async (name, dir) => {
					notified.push({ name, dir });
				},
			},
		},
	);
	queue.enqueue("/sessions/failed", "clip-failed");
	queue.enqueue("/sessions/ok", "clip-ok");
	await queue.drain();
	expect(notified).toEqual([{ name: "clip-ok", dir: "/sessions/ok" }]);
});

test("skips callback for earlier recovered clips while notifying new clips", async () => {
	const notified: Array<{ name: string; dir: string }> = [];
	const queue = new ProcessingQueue(
		{
			process: async () => true,
		},
		new MemoryLogger(),
		{
			notifier: {
				notify: async (name, dir) => {
					notified.push({ name, dir });
				},
			},
		},
	);
	queue.enqueue("/sessions/earlier", "clip-earlier", { notify: false });
	queue.enqueue("/sessions/first", "clip-1");
	queue.enqueue("/sessions/second", "clip-2");
	await queue.drain();
	expect(notified).toEqual([
		{ name: "clip-1", dir: "/sessions/first" },
		{ name: "clip-2", dir: "/sessions/second" },
	]);
});

test("emits live processed and failed events with failure reasons", async () => {
	const seen: Array<{
		kind: string;
		name: string;
		dir: string;
		reason?: string;
	}> = [];
	const queue = new ProcessingQueue(
		{
			process: async (dir) => {
				if (dir === "/sessions/fail-result") {
					return { ok: false, reason: "whisper timed out" };
				}
				if (dir === "/sessions/fail-throw") {
					throw new Error("disk full");
				}
				return { ok: true };
			},
		},
		new MemoryLogger(),
	);
	queue.events.on("processed", ({ name, dir }) => {
		seen.push({ kind: "processed", name, dir });
	});
	queue.events.on("failed", ({ name, dir, reason }) => {
		seen.push({ kind: "failed", name, dir, reason });
	});
	queue.enqueue("/sessions/ok", "clip-ok");
	queue.enqueue("/sessions/fail-result", "clip-timeout");
	queue.enqueue("/sessions/fail-throw", "clip-throw");
	await queue.drain();
	expect(seen).toEqual([
		{ kind: "processed", name: "clip-ok", dir: "/sessions/ok" },
		{
			kind: "failed",
			name: "clip-timeout",
			dir: "/sessions/fail-result",
			reason: "whisper timed out",
		},
		{
			kind: "failed",
			name: "clip-throw",
			dir: "/sessions/fail-throw",
			reason: "disk full",
		},
	]);
});
