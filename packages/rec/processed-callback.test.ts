import { expect, test } from "bun:test";
import { MemoryLogger } from "core/log";
import { Duration } from "core/time";
import { ProcessedCallback } from "./processed-callback";

test("posts session name and folder as JSON with no authorization header by default", async () => {
	const received: Array<{
		method: string;
		contentType: string | null;
		auth: string | null;
		body: unknown;
	}> = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: async (request) => {
			received.push({
				method: request.method,
				contentType: request.headers.get("content-type"),
				auth: request.headers.get("authorization"),
				body: await request.json(),
			});
			return new Response("ok");
		},
	});
	try {
		const log = new MemoryLogger();
		const callback = new ProcessedCallback(
			`http://127.0.0.1:${server.port}/done`,
			log,
		);
		await callback.notify("brave-copper-otter", "/tmp/sessions/clip-1");
		expect(received).toEqual([
			{
				method: "POST",
				contentType: "application/json",
				auth: null,
				body: { name: "brave-copper-otter", dir: "/tmp/sessions/clip-1" },
			},
		]);
		expect(log.entries).toEqual([]);
	} finally {
		await server.stop(true);
	}
});

test("sends bearer token when configured", async () => {
	const auths: Array<string | null> = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: (request) => {
			auths.push(request.headers.get("authorization"));
			return new Response("ok");
		},
	});
	try {
		const log = new MemoryLogger();
		const callback = new ProcessedCallback(
			`http://127.0.0.1:${server.port}/done`,
			log,
			{ token: "secret-run-token" },
		);
		await callback.notify("clip-1", "/tmp/clip-1");
		expect(auths).toEqual(["Bearer secret-run-token"]);
		expect(log.entries).toEqual([]);
	} finally {
		await server.stop(true);
	}
});

test("logs an error without throwing on non-2xx responses", async () => {
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: () => new Response("unauthorized", { status: 401 }),
	});
	try {
		const log = new MemoryLogger();
		const callback = new ProcessedCallback(
			`http://127.0.0.1:${server.port}/done`,
			log,
		);
		await callback.notify("clip-1", "/tmp/clip-1");
		expect(log.entries).toHaveLength(1);
		expect(log.entries[0]?.level).toBe("error");
		expect(String(log.entries[0]?.message)).toContain("HTTP 401");
		expect(String(log.entries[0]?.message)).toContain("unauthorized");
	} finally {
		await server.stop(true);
	}
});

test("logs an error without throwing when the callback times out or refuses connection", async () => {
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: () => new Promise<Response>(() => {}),
	});
	try {
		const log = new MemoryLogger();
		const callback = new ProcessedCallback(
			`http://127.0.0.1:${server.port}/slow`,
			log,
			{ timeout: Duration.ms(30) },
		);
		await callback.notify("clip-1", "/tmp/clip-1");
		expect(log.entries).toHaveLength(1);
		expect(log.entries[0]?.level).toBe("error");
		expect(String(log.entries[0]?.message)).toContain("clip-1");
	} finally {
		await server.stop(true);
	}
});
