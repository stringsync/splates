import type { ChangelogPage } from "@splates/server/changelog/browser";
import { ApiError, answered, scoped } from "./api-error";

/** Which page of the changelog to read. */
export interface ChangelogQuery {
	/** Only this project folder's changelog; every one's when not given. */
	folder?: string;
	/** A page's `next`; the first page when not given. */
	cursor?: string;
}

/** One page of the project folders' changelogs: on the first, what waits to ship, then releases newest first. */
export async function changelogPage(
	query: ChangelogQuery = {},
): Promise<ChangelogPage> {
	const params = new URLSearchParams();
	if (query.folder !== undefined) {
		params.set("folder", query.folder);
	}
	if (query.cursor !== undefined) {
		params.set("cursor", query.cursor);
	}
	const search = params.size > 0 ? `?${params}` : "";
	const response = await answered(scoped(`/api/changelog${search}`));
	if (!response.ok) {
		throw new ApiError("error", `/api/changelog: ${response.status}`);
	}
	return (await response.json()) as ChangelogPage;
}

/** Where the page loads a picture the server names, in the open project. */
export function changelogMediaUrl(src: string): string {
	return src.startsWith("/api/") ? scoped(src) : src;
}
