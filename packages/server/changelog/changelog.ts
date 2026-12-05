import { isAbsolute, join, relative, resolve } from "node:path";
import { changelog } from "core/ship";
import type { Fs } from "core/system";
import type {
	ChangelogAttachment,
	ChangelogGroup,
	ChangelogItem,
	ChangelogPage,
	ChangelogPending,
} from "./browser";

/** How many releases one page of the changelog carries. */
const CHANGELOG_PAGE_SIZE = 10;

/** Which page of the changelog to read. */
interface ChangelogPageQuery {
	/** Only this project's changelog; every project's when not given. */
	project?: string;
	/** A page's `next`; the first page when not given. */
	cursor?: string;
	limit?: number;
}

/**
 * One page of the changelogs under `root`: releases newest first, and on the
 * first page what waits to ship. Only the page's releases are parsed.
 */
export async function readChangelogPage(
	fs: Fs,
	root: string,
	query: ChangelogPageQuery = {},
): Promise<ChangelogPage> {
	const projects = await changelogFolders(fs, root);
	const folders =
		query.project === undefined
			? projects
			: projects.filter((each) => each.name === query.project);
	const offset = cursorOffset(query.cursor);
	const limit = query.limit ?? CHANGELOG_PAGE_SIZE;
	const releases = (
		await Promise.all(
			folders.map(async (folder) =>
				(
					await changelog.readReleaseFiles(folder.dir, { root })
				).map((release) => ({ project: folder.name, release })),
			),
		)
	)
		.flat()
		.sort(
			(left, right) =>
				(right.release.date ?? "").localeCompare(left.release.date ?? "") ||
				left.project.localeCompare(right.project),
		);
	const page = releases.slice(offset, offset + limit);
	const end = offset + page.length;
	return {
		projects: projects.map((each) => each.name),
		pending:
			offset === 0
				? (
						await Promise.all(
							folders.map((folder) => readPending(root, folder.name)),
						)
					).filter((each) => each.count > 0)
				: [],
		releases: page.map(({ project, release }) => ({
			project,
			version: release.version,
			...(release.date !== undefined && { date: release.date }),
			...parseRelease(release.content, project),
		})),
		...(end < releases.length && { next: String(end) }),
	};
}

/**
 * The path of `file` in `<root>/<folder>/changelog/media`, or undefined when
 * either reaches outside it.
 */
export function mediaPath(
	root: string,
	folder: string,
	file: string,
): string | undefined {
	if (!/^[\w.-]+$/.test(folder) || folder.startsWith(".")) {
		return undefined;
	}
	const media = resolve(root, folder, "changelog", "media");
	const path = resolve(media, file);
	const inside = relative(media, path);
	if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
		return undefined;
	}
	return path;
}

const CATEGORY_TITLES: Record<string, string> = {
	breaking: "Breaking",
	added: "Added",
	changed: "Changed",
	fixed: "Fixed",
};

/** Where a page starts; a cursor this server did not hand out starts over. */
function cursorOffset(cursor: string | undefined): number {
	return cursor !== undefined && /^\d+$/.test(cursor) ? Number(cursor) : 0;
}

/** The top-level folders under `root` that keep a `changelog/` folder, by name. */
async function changelogFolders(
	fs: Fs,
	root: string,
): Promise<{ name: string; dir: string }[]> {
	const found: string[] = [];
	for (const name of await fs.readdir(root)) {
		if (
			!name.startsWith(".") &&
			(await isDirectory(fs, join(root, name, "changelog")))
		) {
			found.push(name);
		}
	}
	return found
		.sort((left, right) => left.localeCompare(right))
		.map((name) => ({ name, dir: `${name}/changelog` }));
}

/** One project's entries waiting to ship, read from `<root>/<folder>/changelog/unreleased`. */
async function readPending(
	root: string,
	folder: string,
): Promise<ChangelogPending> {
	const entries = await changelog.readPendingEntries(`${folder}/changelog`, {
		root,
	});
	const groups: ChangelogGroup[] = [];
	for (const category of changelog.CHANGELOG_CATEGORIES) {
		const items = entries
			.filter((entry) => entry.category === category)
			.map((entry) => parseItem(entry.body, folder));
		if (items.length > 0) {
			groups.push({ title: CATEGORY_TITLES[category] ?? category, items });
		}
	}
	const bump = changelog.highestBump(entries);
	return {
		project: folder,
		count: entries.length,
		...(bump !== undefined && { bump }),
		groups,
	};
}

/** Splits a release file's Markdown into its headed groups of changes. */
function parseRelease(
	markdown: string,
	folder: string,
): { intro: string; groups: ChangelogGroup[] } {
	const groups: ChangelogGroup[] = [];
	const intro: string[] = [];
	let group: ChangelogGroup | undefined;
	let item: string[] | undefined;
	const close = () => {
		if (group && item) {
			group.items.push(parseItem(dedent(item).join("\n"), folder));
		}
		item = undefined;
	};
	for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
		if (/^##\s/.test(line)) {
			close();
			continue;
		}
		const heading = /^###\s+(.+)$/.exec(line);
		if (heading) {
			close();
			group = { title: (heading[1] ?? "").trim(), items: [] };
			groups.push(group);
			continue;
		}
		const bullet = /^[-*]\s+(.*)$/.exec(line);
		if (bullet) {
			close();
			group ??= pushed(groups, { title: "", items: [] });
			item = [bullet[1] ?? ""];
			continue;
		}
		if (item) {
			item.push(line);
		} else if (!group && line.trim() !== "") {
			intro.push(line.trim());
		}
	}
	close();
	return {
		intro: intro.join(" "),
		groups: groups.filter((each) => each.items.length > 0),
	};
}

/**
 * Splits one entry's Markdown into its text and the pictures and code
 * samples it shows, pointing `../media/` links at `mediaUrl`.
 */
function parseItem(markdown: string, folder: string): ChangelogItem {
	const attachments: ChangelogAttachment[] = [];
	const text: string[] = [];
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? "";
		const fence = /^\s*```(\S*)\s*$/.exec(line);
		if (fence) {
			const code: string[] = [];
			index++;
			while (index < lines.length && !/^\s*```\s*$/.test(lines[index] ?? "")) {
				code.push(lines[index] ?? "");
				index++;
			}
			attachments.push({
				kind: "code",
				language: fence[1] ?? "",
				code: dedent(code).join("\n"),
			});
			continue;
		}
		const media = mediaIn(line);
		if (media) {
			attachments.push({
				kind: "media",
				src: resolveSrc(media.src, folder),
				alt: media.alt,
				gif: /\.gif$/i.test(media.src),
			});
			continue;
		}
		text.push(line.trim());
	}
	return {
		text: text
			.join("\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim(),
		attachments,
	};
}

/** Where the page loads a file in `<folder>/changelog/media`. */
function mediaUrl(folder: string, file: string): string {
	return `/api/changelog/media?${new URLSearchParams({ folder, file })}`;
}

function resolveSrc(src: string, folder: string): string {
	const local = /^(?:\.\.\/|\.\/)?media\/(.+)$/.exec(src);
	return local ? mediaUrl(folder, local[1] ?? "") : src;
}

function mediaIn(line: string): { src: string; alt: string } | undefined {
	const trimmed = line.trim();
	const markdown = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(trimmed);
	if (markdown) {
		return { alt: markdown[1] ?? "", src: markdown[2] ?? "" };
	}
	if (!/^<img\s[^>]*>$/i.test(trimmed)) {
		return undefined;
	}
	const src = /\ssrc="([^"]*)"/i.exec(trimmed)?.[1];
	if (src === undefined) {
		return undefined;
	}
	return { src, alt: /\salt="([^"]*)"/i.exec(trimmed)?.[1] ?? "" };
}

function dedent(lines: string[]): string[] {
	const indents = lines
		.filter((line) => line.trim() !== "")
		.map((line) => /^ */.exec(line)?.[0].length ?? 0);
	const cut = indents.length > 0 ? Math.min(...indents) : 0;
	return lines.map((line) => line.slice(Math.min(cut, line.length)));
}

function pushed<T>(list: T[], value: T): T {
	list.push(value);
	return value;
}

async function isDirectory(fs: Fs, path: string): Promise<boolean> {
	try {
		return (await fs.stat(path)).isDirectory();
	} catch {
		return false;
	}
}
