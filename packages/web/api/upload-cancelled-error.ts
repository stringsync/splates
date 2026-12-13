/** Thrown when the user explicitly cancels an in-flight upload. */
export class UploadCancelledError extends Error {
	constructor() {
		super("Upload cancelled");
		this.name = "UploadCancelledError";
	}
}
