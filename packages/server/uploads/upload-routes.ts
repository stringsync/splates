import { fail } from "../exit";
import { body } from "../server/shared";
import { UPLOAD_OFFSET_HEADER } from "./browser";
import type { LocalMediaStore } from "./local-media-store";

/**
 * HTTP handlers for staged chunked uploads (`/api/uploads`), keeping each
 * request well below Cloudflare's 100 MB proxy cap while assembling files up
 * to `maxUploadBytes` directly on local disk.
 */
export class UploadRoutes {
	constructor(private readonly store: LocalMediaStore) {}

	/** `POST /api/uploads`: opens a staged upload session. */
	readonly startUpload = async (request: Request): Promise<Response> => {
		const data = await body(request);
		const name = typeof data.name === "string" ? data.name : "";
		const mimeType = typeof data.mimeType === "string" ? data.mimeType : "";
		const size = typeof data.size === "number" ? data.size : Number.NaN;
		return Response.json(await this.store.start({ name, mimeType, size }));
	};

	/** `PUT /api/uploads/:id`: appends one binary chunk at `x-upload-offset`. */
	readonly uploadChunk = async (request: Request): Promise<Response> => {
		const id = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		const rawOffset =
			request.headers.get(UPLOAD_OFFSET_HEADER) ??
			new URL(request.url).searchParams.get("offset");
		if (rawOffset === null || rawOffset.trim() === "") {
			fail("usage", `missing ${UPLOAD_OFFSET_HEADER} header`);
		}
		const offset = Number(rawOffset);
		const bytes = new Uint8Array(await request.arrayBuffer());
		return Response.json(await this.store.writeChunk(id, offset, bytes));
	};

	/** `POST /api/uploads/:id/complete`: verifies size and hashes the staged file. */
	readonly completeUpload = async (request: Request): Promise<Response> => {
		const id = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		return Response.json(await this.store.complete(id));
	};

	/** `DELETE /api/uploads/:id`: cancels a staged upload and drops its bytes. */
	readonly cancelUpload = async (request: Request): Promise<Response> => {
		const id = decodeURIComponent(
			new URL(request.url).pathname.split("/")[3] ?? "",
		);
		await this.store.cancel(id);
		return new Response(null, { status: 204 });
	};
}
