import { describe, expect, it } from "bun:test";
import { Duration } from "core/time";
import { WAITS } from "./api-error";
import { prepareUploads } from "./upload";
import { UploadCancelledError } from "./upload-cancelled-error";

describe("prepareUploads", () => {
	it("leaves small files direct without calling /api/uploads", async () => {
		const calls: string[] = [];
		const small = new File(["hello"], "note.txt", { type: "text/plain" });
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			calls.push(String(input));
			return Response.json({});
		}) as typeof fetch;
		try {
			const result = await prepareUploads([small], { threshold: 100 });
			expect(result).toEqual({ direct: [small], staged: [] });
			expect(calls).toEqual([]);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("uploads large files in chunks, retries transient 503 errors, and reports progress", async () => {
		const big = new File(
			[new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])],
			"clip.mp4",
			{
				type: "video/mp4",
			},
		);
		const seen: {
			method: string;
			url: string;
			offset: string | null;
			len: number;
		}[] = [];
		const progress: { uploaded: number; total: number }[] = [];
		let failedOnce = false;

		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (url.endsWith("/api/uploads") && method === "POST") {
				return Response.json({ id: "u1", chunkSize: 4, maxUploadBytes: 100 });
			}
			if (url.endsWith("/api/uploads/u1") && method === "PUT") {
				const headers = new Headers(init?.headers);
				const offset = headers.get("x-upload-offset");
				const body = init?.body as Blob;
				const len = body.size;
				seen.push({ method, url, offset, len });
				if (offset === "4" && !failedOnce) {
					failedOnce = true;
					return Response.json(
						{ reason: "error", message: "try again" },
						{ status: 503 },
					);
				}
				return Response.json({ received: Number(offset) + len });
			}
			if (url.endsWith("/api/uploads/u1/complete") && method === "POST") {
				return Response.json({
					id: "u1",
					name: "clip.mp4",
					mimeType: "video/mp4",
					size: 10,
				});
			}
			return new Response("unexpected", { status: 500 });
		}) as typeof fetch;

		const prevChunk = WAITS.chunk;
		WAITS.chunk = Duration.secs(2);
		try {
			const result = await prepareUploads([big], {
				threshold: 5,
				retryDelayMs: 1,
				onProgress: (step) => progress.push({ ...step }),
			});
			expect(result).toEqual({ direct: [], staged: ["u1"] });
			expect(seen.map((chunk) => `${chunk.offset}:${chunk.len}`)).toEqual([
				"0:4",
				"4:4",
				"4:4",
				"8:2",
			]);
			expect(progress).toEqual([
				{ uploaded: 0, total: 10 },
				{ uploaded: 4, total: 10 },
				{ uploaded: 8, total: 10 },
				{ uploaded: 10, total: 10 },
			]);
		} finally {
			globalThis.fetch = originalFetch;
			WAITS.chunk = prevChunk;
		}
	});

	it("cancels an in-flight chunked upload on AbortSignal and calls DELETE /api/uploads/:id", async () => {
		const big = new File([new Uint8Array(10)], "clip.mov", {
			type: "video/quicktime",
		});
		const deleted: string[] = [];
		const controller = new AbortController();
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (url.endsWith("/api/uploads") && method === "POST") {
				return Response.json({ id: "u2", chunkSize: 4, maxUploadBytes: 100 });
			}
			if (url.endsWith("/api/uploads/u2") && method === "PUT") {
				controller.abort(new UploadCancelledError());
				throw new UploadCancelledError();
			}
			if (url.endsWith("/api/uploads/u2") && method === "DELETE") {
				deleted.push(url);
				return new Response(null, { status: 204 });
			}
			return Response.json({});
		}) as typeof fetch;

		try {
			const pending = prepareUploads([big], {
				threshold: 5,
				signal: controller.signal,
			});
			await pending.catch(() => {});
			expect(pending).rejects.toBeInstanceOf(UploadCancelledError);
			expect(deleted).toEqual(["/api/uploads/u2"]);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
