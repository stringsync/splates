import type { CommandLogSpec } from "./command-logs";
import type { Source } from "./session-folder";

/** Configured extra log sources attached to a recording launch. */
export interface ConfiguredSources {
	docker?: string;
	tails?: string[];
	logs?: CommandLogSpec[];
}

/** Short display labels for what the next recording will follow in the control panel. */
export function followingLabels(sources?: ConfiguredSources): string[] {
	const labels: string[] = ["Console", "network"];
	const add = (label: string) => {
		if (label !== "" && !labels.includes(label)) {
			labels.push(label);
		}
	};
	if (sources?.docker !== undefined) {
		if (sources.docker === "true" || sources.docker === "") {
			add("docker");
		} else {
			for (const entry of sources.docker
				.split(",")
				.map((part) => part.trim())
				.filter(Boolean)) {
				add(`docker:${entry}`);
			}
		}
	}
	for (const tail of sources?.tails ?? []) {
		const path = tail.replace(/@-\d+[smh]$/, "");
		add(path.split("/").pop() || path);
	}
	for (const log of sources?.logs ?? []) {
		add(log.name);
	}
	return labels;
}

/** The sources a session's manifest lists: what recorded it, from the mic's label and the log options. */
export function manifestSources(
	mic: string | undefined,
	sources: { docker?: string; tails: string[]; logs?: CommandLogSpec[] },
): Source[] {
	return [
		{
			kind: "screencast",
			detail: "the active tab, from Chrome's DevTools screencast",
		},
		...(mic === undefined ? [] : [{ kind: "mic" as const, detail: mic }]),
		{
			kind: "console",
			detail: "Chrome's console messages and exceptions, scrubbed",
		},
		{
			kind: "network",
			detail:
				"one summary line per request, without headers or bodies, scrubbed",
		},
		{
			kind: "pointer",
			detail:
				"the pointer script in the working window: elements under the pointer, clicks, routes, typing (never the text) and Option-held highlights, with stills in frames/",
		},
		...(sources.docker === undefined
			? []
			: [
					{
						kind: "docker" as const,
						detail: `docker logs -f for ${sources.docker === "true" ? "the Compose project or every running container" : sources.docker}, scrubbed`,
					},
				]),
		...sources.tails.map((tail) => ({
			kind: "tail" as const,
			detail: `${tail}, followed, scrubbed`,
		})),
		...(sources.logs ?? []).map((log) => ({
			kind: "command" as const,
			detail: `${log.name}: \`${log.command}\`, run at Stop for the recording's window${log.zone === "utc" ? " (offset-less stamps are UTC)" : ""}, scrubbed`,
		})),
	];
}
