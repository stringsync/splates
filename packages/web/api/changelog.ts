import type { ChangelogPage } from "@splates/server/changelog/browser";
import { ApiError, answered, scoped } from "./api-error";

/** Every project folder's changelog: pending entries, then releases. */
export async function changelogPage(): Promise<ChangelogPage> {
	const response = await answered(scoped("/api/changelog"));
	if (!response.ok) {
		throw new ApiError("error", `/api/changelog: ${response.status}`);
	}
	return (await response.json()) as ChangelogPage;
}

/** Where the page loads a picture the server names, in the open project. */
export function changelogMediaUrl(src: string): string {
	return src.startsWith("/api/") ? scoped(src) : src;
}
