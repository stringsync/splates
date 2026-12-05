/** One picture or code sample an entry shows under its text. */
export type ChangelogAttachment =
	| { kind: "media"; src: string; alt: string; gif: boolean }
	| { kind: "code"; language: string; code: string };

/** One change: its Markdown text, then what it shows. */
export interface ChangelogItem {
	text: string;
	attachments: ChangelogAttachment[];
}

/** The changes under one heading, such as Added or Fixed. */
export interface ChangelogGroup {
	title: string;
	items: ChangelogItem[];
}

/** One project's stamped release, as the feed shows it. */
export interface ChangelogRelease {
	project: string;
	version: string;
	/** `YYYY-MM-DD`, when the release file names one. */
	date?: string;
	/** A line before the changes, such as `Maintenance release.`; empty without one. */
	intro: string;
	groups: ChangelogGroup[];
}

/** What one project has logged that waits to ship. */
export interface ChangelogPending {
	project: string;
	count: number;
	/** The bump the pending entries ask for, when there are any. */
	bump?: "patch" | "minor" | "major";
	groups: ChangelogGroup[];
}

/**
 * What `GET /api/changelog?folder=&cursor=` answers: one page of releases
 * across projects (or the one asked for), newest first, a release with no
 * date after the dated ones. The first page also carries what waits to ship.
 */
export interface ChangelogPage {
	/** Every project folder that keeps a `changelog/`, by name. */
	projects: string[];
	/** Projects with entries waiting to ship; empty after the first page. */
	pending: ChangelogPending[];
	releases: ChangelogRelease[];
	/** The `cursor` for the next page, absent on the last. */
	next?: string;
}
