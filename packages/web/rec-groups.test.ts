import { expect, it } from "bun:test";
import { groupSources, serviceLabel } from "./rec-groups";

const box = (name: string, project?: string) => ({
	kind: "docker" as const,
	name,
	...(project ? { project } : {}),
});

it("groups containers by project: the server's folder first, none last", () => {
	const groups = groupSources(
		[box("z-1", "zed"), box("lone"), box("m-1", "mono"), box("a-1", "alpha")],
		"mono",
	);
	expect(groups.map((group) => group.project)).toEqual([
		"mono",
		"alpha",
		"zed",
		"",
	]);
	expect(groups[0]?.sources.map((source) => source.name)).toEqual(["m-1"]);
});

it("labels a Compose container by its service, keeping the name otherwise", () => {
	expect(serviceLabel(box("mono-web-1", "mono"))).toBe("web");
	expect(serviceLabel(box("mono_api_1", "mono"))).toBe("api");
	// A second replica keeps its number so the two rows stay apart.
	expect(serviceLabel(box("mono-web-2", "mono"))).toBe("web-2");
	expect(serviceLabel(box("custom-name", "mono"))).toBe("custom-name");
	expect(serviceLabel(box("redis-1"))).toBe("redis-1");
});
