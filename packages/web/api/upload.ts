import {
	CHUNK_BYTES,
	type StagedUploadStart,
	UPLOAD_OFFSET_HEADER,
} from "@splates/server/uploads/browser";
import { Duration, SystemTimer } from "core/time";
import { ApiError, answered, scoped, sendJson, WAITS } from "./api-error";
import { UploadCancelledError } from "./upload-cancelled-error";

const retryTimer = new SystemTimer();
const MAX_CHUNK_RETRIES = 3;

/** Progress reported while staging large files in chunks. */
export interface UploadProgress {
	uploaded: number;
	total: number;
}

/** Options for {@link prepareUploads}. */
export interface PrepareUploadsOptions {
	project?: string;
	signal?: AbortSignal;
	onProgress?: (progress: UploadProgress) => void;
	/** Byte threshold above which files upload in chunks (defaults to `CHUNK_BYTES`). */
	threshold?: number;
	/** Base delay in ms before retrying a failed chunk (defaults to 500ms). */
	retryDelayMs?: number;
}

/**
 * Splits `files` into direct files (sent inline in `FormData`) and staged
 * upload IDs (uploaded in 16 MB chunks via `/api/uploads` so files past
 * Cloudflare's 100 MB proxy cap succeed with progress, retries, and cancel).
 */
export async function prepareUploads(
	files: readonly File[],
	opts: PrepareUploadsOptions = {},
): Promise<{ direct: File[]; staged: string[] }> {
	if (files.length === 0) {
		return { direct: [], staged: [] };
	}
	const threshold = opts.threshold ?? CHUNK_BYTES;
	const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
	const needsStaging =
		totalBytes > threshold || files.some((file) => file.size > threshold);
	if (!needsStaging) {
		return { direct: [...files], staged: [] };
	}

	const staged: string[] = [];
	let completedBytes = 0;
	opts.onProgress?.({ uploaded: 0, total: totalBytes });

	try {
		for (const file of files) {
			throwIfAborted(opts.signal);
			const id = await uploadChunked(file, {
				project: opts.project,
				signal: opts.signal,
				retryDelayMs: opts.retryDelayMs ?? 500,
				report: (fileReceived) => {
					opts.onProgress?.({
						uploaded: completedBytes + fileReceived,
						total: totalBytes,
					});
				},
			});
			staged.push(id);
			completedBytes += file.size;
		}
		return { direct: [], staged };
	} catch (error) {
		await Promise.allSettled(
			staged.map((id) => cancelRemote(id, opts.project)),
		);
		throw error;
	}
}

interface UploadChunkedOptions {
	project?: string;
	signal?: AbortSignal;
	retryDelayMs: number;
	report: (received: number) => void;
}

async function uploadChunked(
	file: File,
	opts: UploadChunkedOptions,
): Promise<string> {
	const started = (await sendJson(
		scoped("/api/uploads", opts.project),
		"POST",
		{
			name: file.name || "upload",
			mimeType: file.type || "application/octet-stream",
			size: file.size,
		},
	)) as StagedUploadStart;

	const chunkSize = Math.max(1, started.chunkSize || CHUNK_BYTES);
	const chunkPath = scoped(`/api/uploads/${started.id}`, opts.project);
	try {
		let offset = 0;
		while (offset < file.size) {
			throwIfAborted(opts.signal);
			const slice = file.slice(offset, offset + chunkSize);
			const received = await sendChunkWithRetry(
				chunkPath,
				offset,
				slice,
				opts.signal,
				opts.retryDelayMs,
			);
			offset = received;
			opts.report(Math.min(offset, file.size));
		}
		throwIfAborted(opts.signal);
		const doneRes = await answered(
			scoped(`/api/uploads/${started.id}/complete`, opts.project),
			{
				method: "POST",
				within: WAITS.chunk,
				signal: opts.signal,
			},
		);
		if (!doneRes.ok) {
			throw await responseError(doneRes, `/api/uploads/${started.id}/complete`);
		}
		return started.id;
	} catch (error) {
		await cancelRemote(started.id, opts.project);
		if (opts.signal?.aborted) {
			throw opts.signal.reason instanceof Error
				? opts.signal.reason
				: new UploadCancelledError();
		}
		throw error;
	}
}

async function sendChunkWithRetry(
	path: string,
	offset: number,
	chunk: Blob,
	signal: AbortSignal | undefined,
	retryDelayMs: number,
): Promise<number> {
	let attempt = 0;
	for (;;) {
		throwIfAborted(signal);
		try {
			const response = await answered(path, {
				method: "PUT",
				within: WAITS.chunk,
				signal,
				headers: {
					"content-type": "application/octet-stream",
					[UPLOAD_OFFSET_HEADER]: String(offset),
				},
				body: chunk,
			});
			if (response.ok) {
				const body = (await response.json().catch(() => ({}))) as {
					received?: number;
				};
				return typeof body.received === "number"
					? body.received
					: offset + chunk.size;
			}
			const err = await responseError(response, path);
			if (response.status < 500 || attempt >= MAX_CHUNK_RETRIES) {
				throw err;
			}
		} catch (error) {
			if (
				signal?.aborted ||
				error instanceof UploadCancelledError ||
				(error instanceof ApiError &&
					error.reason !== "timeout" &&
					error.reason !== "error") ||
				attempt >= MAX_CHUNK_RETRIES
			) {
				throw error;
			}
		}
		attempt += 1;
		await delay(retryDelayMs * attempt, signal);
	}
}

async function responseError(
	response: Response,
	path: string,
): Promise<ApiError> {
	const body = (await response.json().catch(() => ({}))) as {
		reason?: string;
		message?: string;
	};
	return new ApiError(
		body.reason ?? (response.status === 413 ? "too_large" : "error"),
		body.message ??
			(response.status === 413
				? "too big to send"
				: `${path}: ${response.status}`),
	);
}

async function cancelRemote(id: string, project?: string): Promise<void> {
	try {
		await fetch(scoped(`/api/uploads/${id}`, project), { method: "DELETE" });
	} catch {}
}

function throwIfAborted(signal: AbortSignal | undefined): void {
	if (!signal?.aborted) {
		return;
	}
	throw signal.reason instanceof Error
		? signal.reason
		: new UploadCancelledError();
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(
				signal.reason instanceof Error
					? signal.reason
					: new UploadCancelledError(),
			);
			return;
		}
		const timer = retryTimer.setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, Duration.ms(ms));
		const onAbort = () => {
			timer.dispose();
			reject(
				signal?.reason instanceof Error
					? signal.reason
					: new UploadCancelledError(),
			);
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}
