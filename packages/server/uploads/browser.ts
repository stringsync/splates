/** Chunk size for staged uploads (16 MB), well below Cloudflare's 100 MB proxy cap. */
export const CHUNK_BYTES = 16 * 1024 * 1024;

/** Default maximum size for a single uploaded file (2 GB). */
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;

/** Default per-project disk cap for local heavy media (5 GB). */
export const MEDIA_CAPACITY = 5 * 1024 * 1024 * 1024;

/** Default age retention for local heavy media (14 days). */
export const MEDIA_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

/** Abandoned staged upload chunks expire after 1 hour. */
export const STAGING_TTL_MS = 60 * 60 * 1000;

/** Header carrying the byte offset for a staged upload chunk. */
export const UPLOAD_OFFSET_HEADER = "x-upload-offset";

/** Video file extensions treated as heavy media even when under `CHUNK_BYTES`. */
const VIDEO_EXTENSION = /\.(mp4|webm|mov|m4v|mkv)$/i;

/**
 * Whether an uploaded file belongs in the local disk media store rather than
 * SQLite + R2: any video, or any file larger than `CHUNK_BYTES`.
 */
export function isHeavyMedia(
	mimeType: string,
	name: string,
	size: number,
): boolean {
	return (
		size > CHUNK_BYTES ||
		mimeType.toLowerCase().startsWith("video/") ||
		VIDEO_EXTENSION.test(name)
	);
}

/** Response from `POST /api/uploads`. */
export interface StagedUploadStart {
	id: string;
	chunkSize: number;
	maxUploadBytes: number;
}

/** Response from `PUT /api/uploads/:id`. */
export interface StagedUploadChunk {
	received: number;
}

/** Response from `POST /api/uploads/:id/complete`. */
export interface StagedUploadComplete {
	id: string;
	name: string;
	mimeType: string;
	size: number;
}
