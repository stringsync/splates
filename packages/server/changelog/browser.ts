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

/** A stamped release, newest first in a project. */
interface ChangelogRelease {
	version: string;
	/** `YYYY-MM-DD`, when the release file names one. */
	date?: string;
	/** A line before the changes, such as `Maintenance release.`; empty without one. */
	intro: string;
	groups: ChangelogGroup[];
}

/** One project's changelog: what waits to ship, then what shipped. */
export interface ChangelogProject {
	name: string;
	unreleased: {
		count: number;
		/** The bump the pending entries ask for, when there are any. */
		bump?: "patch" | "minor" | "major";
		groups: ChangelogGroup[];
	};
	releases: ChangelogRelease[];
}

/** What `GET /api/changelog` answers. */
export interface ChangelogPage {
	projects: ChangelogProject[];
}
