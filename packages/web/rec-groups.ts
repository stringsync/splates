import type { RecSource } from "@splates/server/rec/browser";

export interface RecGroup {
	/** The Compose project, or "" for containers that have none. */
	project: string;
	sources: RecSource[];
}

/** Containers by Compose project: the server's folder first, then the rest by name, those with no project last. */
export function groupSources(
	sources: RecSource[],
	current: string | undefined,
): RecGroup[] {
	const groups = new Map<string, RecSource[]>();
	for (const source of sources) {
		const project = source.project ?? "";
		groups.set(project, [...(groups.get(project) ?? []), source]);
	}
	const rank = (project: string) =>
		project === "" ? 2 : project === current ? 0 : 1;
	return [...groups]
		.sort(
			([left], [right]) =>
				rank(left) - rank(right) || left.localeCompare(right),
		)
		.map(([project, grouped]) => ({ project, sources: grouped }));
}

/**
 * A container's name as its group shows it: the Compose service, without the
 * project prefix or a first replica's `-1`. Containers outside a project, or
 * named by hand, keep their full name.
 */
export function serviceLabel(source: RecSource): string {
	const project = source.project;
	if (project === undefined || project === "") {
		return source.name;
	}
	const rest = [`${project}-`, `${project}_`].find((prefix) =>
		source.name.startsWith(prefix),
	);
	if (rest === undefined) {
		return source.name;
	}
	const service = source.name.slice(rest.length).replace(/[-_]1$/, "");
	return service === "" ? source.name : service;
}
