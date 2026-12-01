import { describe, expect, test } from "bun:test";
import { MemoryLogger } from "core/log";
import { HostGate } from "./http";

function localRequest(path: string, method = "GET"): Request {
	return new Request(`http://127.0.0.1:4269${path}`, {
		method,
		headers: {
			host: "127.0.0.1:4269",
			...(method === "GET" ? {} : { origin: "http://127.0.0.1:4269" }),
		},
	});
}

describe("HostGate route timings", () => {
	test("times normal page API GET requests and skips merge long-polls, streams, and writes", async () => {
		const recorded: number[] = [];
		const gate = new HostGate([], new MemoryLogger(), null, {
			timed: (ms) => recorded.push(ms),
		});

		const ok = gate.guarded(async () => Response.json({ ok: true }));
		const stream = gate.guarded(
			async () =>
				new Response("data: {}\n\n", {
					headers: { "content-type": "text/event-stream" },
				}),
		);

		await ok(localRequest("/api/tasks"));
		expect(recorded).toHaveLength(1);

		await ok(localRequest("/api/merges/my-task?from=0&wait=20000"));
		expect(recorded).toHaveLength(1);

		await stream(localRequest("/api/events"));
		expect(recorded).toHaveLength(1);

		await ok(localRequest("/api/merges", "POST"));
		expect(recorded).toHaveLength(1);

		await ok(localRequest("/"));
		expect(recorded).toHaveLength(1);
	});
});
