import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import type {
	Group,
	RigsPage as Listing,
	RunView,
} from "@splates/server/rigs/browser";
import { RigsPage } from "./rigs-page";
import { cleanup, fireEvent, render, waitFor } from "./testing-library";
import { TopBarFrame } from "./top-bar";

describe("RigsPage", () => {
	afterEach(() => {
		cleanup();
		document.body.replaceChildren();
		location.hash = "";
	});

	it("shows each project's rigs as cards with Start, filtered by its pill", async () => {
		const view = framed(api([run("vexml", "play")]));
		await waitFor(() => view.getByRole("region", { name: "rigs of vexml" }));

		expect(
			view.getByRole("region", { name: "rigs of vexml" }).textContent,
		).toContain("2 rigs · 1 running");
		expect(view.getByRole("button", { name: "Start Playground" })).toBeTruthy();
		expect(
			view.getByRole("button", { name: "Start Static site" }),
		).toBeTruthy();
		expect(view.getByRole("link", { name: "Playground on main" })).toBeTruthy();

		fireEvent.click(view.getByRole("tab", { name: "stringsync" }));
		expect(view.queryByRole("region", { name: "rigs of vexml" })).toBeNull();
		expect(view.queryByRole("link", { name: "Playground on main" })).toBeNull();
		expect(
			view.getByRole("button", { name: "Start Static site" }),
		).toBeTruthy();

		fireEvent.click(view.getByRole("tab", { name: "All" }));
		expect(view.getByRole("region", { name: "rigs of vexml" })).toBeTruthy();
	});

	it("leaves out the pills for a single project", async () => {
		const view = framed(api([], [groups[0] as Group]));
		await waitFor(() => view.getByRole("region", { name: "rigs of vexml" }));
		expect(view.queryByRole("tablist", { name: "Rig projects" })).toBeNull();
	});
});

/** The page as the shell frames it, so its header and pills draw. */
function framed(rigs: ReturnType<typeof api>) {
	const slot = document.createElement("header");
	document.body.appendChild(slot);
	return render(
		<TopBarFrame value={{ slot, area: { page: "rigs" } }}>
			<RigsPage api={rigs} />
		</TopBarFrame>,
	);
}

const rig = (name: string, label: string) => ({
	name,
	label,
	description: `${label} for testing`,
	ports: ["web"],
	exposure: "tunnel" as const,
	options: [],
});

const groups: Group[] = [
	{
		command: "bin/vexml rig",
		name: "vexml",
		rigs: [rig("play", "Playground"), rig("perf", "Perf")],
	},
	{
		command: "bin/stringsync rig",
		name: "stringsync",
		rigs: [rig("dev", "Static site")],
	},
];

function run(group: string, name: string): RunView {
	return {
		id: `${group}/${name}@main`,
		group,
		rig: name,
		label: "Playground",
		tree: "main",
		exposure: "tunnel",
		slot: null,
		values: {},
		preset: null,
		state: "healthy",
		health: null,
		exitCode: null,
		startedAt: 0,
		endedAt: null,
		ports: [],
		lastLine: null,
	};
}

function api(runs: RunView[], shown: Group[] = groups) {
	const listing: Listing = {
		groups: shown,
		errors: [],
		runs,
		trees: ["main"],
		presets: {},
	};
	return { rigsPage: async () => listing, stopRun: async () => {} };
}
