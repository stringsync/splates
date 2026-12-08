import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import type {
	Group,
	RigsPage as Listing,
	RunView,
} from "@splates/server/rigs/browser";
import { PageReadings, PageReadingsContext } from "./page-readings";
import type { RigsApi } from "./rigs-flow";
import { RigsPage } from "./rigs-page";
import { cleanup, fireEvent, render, waitFor } from "./testing-library";
import { TopBarFrame } from "./top-bar";

describe("RigsPage", () => {
	afterEach(() => {
		cleanup();
		document.body.replaceChildren();
		location.hash = "";
	});

	it("opens a revisit on the last listing, and a new project on the skeleton", async () => {
		const readings = new PageReadings();
		const first = framed(api([]), readings);
		await waitFor(() => first.getByRole("region", { name: "rigs of vexml" }));
		first.unmount();

		const never: RigsApi = {
			...api([]),
			rigsPage: () => new Promise(() => {}),
		};
		const again = framed(never, readings);
		expect(again.getByRole("region", { name: "rigs of vexml" })).toBeTruthy();
		again.unmount();

		const fresh = framed(never, new PageReadings());
		expect(fresh.getByLabelText("reading the rigs")).toBeTruthy();
	});

	it("shows each project's rigs with split controls, filtered by its pill", async () => {
		const view = framed(api([run("vexml", "play")]));
		await waitFor(() => view.getByRole("region", { name: "rigs of vexml" }));

		// Only the Active panel counts runs; a project heading is its name alone.
		expect(
			view.getByRole("region", { name: "rigs of vexml" }).querySelector("h2")
				?.parentElement?.textContent,
		).toBe("vexml");
		expect(
			view.getByRole("link", { name: "Open Playground on main" }),
		).toBeTruthy();
		expect(
			view.getByRole("button", { name: "Options for Playground" }),
		).toBeTruthy();
		expect(
			view.getByRole("button", { name: "Start Perf on main" }),
		).toBeTruthy();
		expect(
			view.getByRole("button", { name: "Start Static site on main" }),
		).toBeTruthy();
		expect(view.getByRole("link", { name: "Playground on main" })).toBeTruthy();

		fireEvent.click(view.getByRole("tab", { name: "stringsync" }));
		expect(view.queryByRole("region", { name: "rigs of vexml" })).toBeNull();
		expect(view.queryByRole("link", { name: "Playground on main" })).toBeNull();
		expect(
			view.getByRole("button", { name: "Start Static site on main" }),
		).toBeTruthy();

		fireEvent.click(view.getByRole("tab", { name: "All" }));
		expect(view.getByRole("region", { name: "rigs of vexml" })).toBeTruthy();
	});

	it("shows a project's logo in its heading only when one of its rigs declares one", async () => {
		const view = framed(
			api(
				[],
				[
					{
						command: "bin/vexml rig",
						name: "vexml",
						rigs: [
							rig("play", "Playground"),
							{ ...rig("perf", "Perf"), logo: "favicon.ico" },
						],
					},
					{
						command: "bin/stringsync rig",
						name: "stringsync",
						rigs: [rig("dev", "Static site")],
					},
				],
			),
		);
		const vexml = await waitFor(() =>
			view.getByRole("region", { name: "rigs of vexml" }),
		);

		const heading = vexml.querySelector("header img");
		expect(heading?.getAttribute("src")).toContain(
			"/api/rigs/logo?group=vexml&rig=perf",
		);
		expect(vexml.querySelectorAll("img")).toHaveLength(1);
		expect(
			view
				.getByRole("region", { name: "rigs of stringsync" })
				.querySelector("img"),
		).toBeNull();
	});

	it("one-click starts a rig on main with defaults and opens its run page", async () => {
		const started: unknown[] = [];
		const view = framed(
			api([], groups, {
				startRun: async (request) => {
					started.push(request);
					return run(request.group, request.rig);
				},
			}),
		);
		await waitFor(() => view.getByRole("region", { name: "rigs of vexml" }));

		fireEvent.click(view.getByRole("button", { name: "Start Perf on main" }));

		await waitFor(() => {
			expect(location.hash).toBe("#rigs/vexml%2Fperf%40main");
		});
		expect(started).toEqual([
			{
				group: "vexml",
				rig: "perf",
				tree: "main",
				values: { pattern: "" },
				preset: null,
			},
		]);
	});

	it("opens the start dialog from the split button chevron even when running on main", async () => {
		const view = framed(api([run("vexml", "play")]));
		await waitFor(() => view.getByRole("region", { name: "rigs of vexml" }));

		fireEvent.click(
			view.getByRole("button", { name: "Options for Playground" }),
		);

		await waitFor(() => {
			expect(view.getByText("Start Playground")).toBeTruthy();
		});
	});

	it("shows an inline alert when one-click start is refused", async () => {
		const view = framed(
			api([], groups, {
				startRun: async () => {
					throw new Error("No tunnel slots free");
				},
			}),
		);
		await waitFor(() => view.getByRole("region", { name: "rigs of vexml" }));

		fireEvent.click(view.getByRole("button", { name: "Start Perf on main" }));

		await waitFor(() => {
			expect(view.getByRole("alert").textContent).toContain(
				"No tunnel slots free",
			);
		});
	});

	it("stops a live run from its Active card in one click and transitions to disabled Stopping", async () => {
		const stopped: string[] = [];
		let runs = [run("vexml", "play")];
		const view = framed(
			api(runs, groups, {
				rigsPage: async () => ({
					groups,
					errors: [],
					runs,
					trees: ["main"],
					presets: {},
				}),
				stopRun: async (id) => {
					stopped.push(id);
					runs = [{ ...run("vexml", "play"), state: "stopping" }];
				},
			}),
		);
		await waitFor(() => view.getByRole("region", { name: "Active runs" }));

		const button = view.getByRole("button", {
			name: "Stop Playground on main",
		}) as HTMLButtonElement;
		fireEvent.click(button);

		expect(button.disabled).toBe(true);
		expect(button.textContent).toBe("Stopping…");
		await waitFor(() => expect(stopped).toEqual(["vexml/play@main"]));
		expect(button.disabled).toBe(true);
		expect(button.textContent).toBe("Stopping…");
		expect(
			view.getByRole("region", { name: "Active runs" }).textContent,
		).toContain("Stopping…");
		expect(location.hash).toBe("");
	});

	it("stays on the run detail page while stopping and disables Stop and Restart", async () => {
		let runs = [run("vexml", "play")];
		location.hash = "#rigs/vexml%2Fplay%40main";
		const view = framed(
			api(runs, groups, {
				rigsPage: async () => ({
					groups,
					errors: [],
					runs,
					trees: ["main"],
					presets: {},
				}),
				stopRun: async () => {
					runs = [{ ...run("vexml", "play"), state: "stopping" }];
				},
			}),
		);
		await waitFor(() => view.getByRole("button", { name: "Stop" }));

		fireEvent.click(view.getByRole("button", { name: "Stop" }));

		await waitFor(() => {
			const stop = view.getByRole("button", {
				name: "Stopping…",
			}) as HTMLButtonElement;
			const restart = view.getByRole("button", {
				name: "Restart",
			}) as HTMLButtonElement;
			expect(stop.disabled).toBe(true);
			expect(restart.disabled).toBe(true);
		});
		expect(location.hash).toBe("#rigs/vexml%2Fplay%40main");
	});

	it("offers no Stop on an exited run", async () => {
		const view = framed(
			api([{ ...run("vexml", "play"), state: "exited", exitCode: 1 }]),
		);
		await waitFor(() => view.getByRole("region", { name: "Active runs" }));
		expect(
			view.queryByRole("button", { name: "Stop Playground on main" }),
		).toBeNull();
	});

	it("leaves out the pills for a single project", async () => {
		const view = framed(api([], [groups[0] as Group]));
		await waitFor(() => view.getByRole("region", { name: "rigs of vexml" }));
		expect(view.queryByRole("tablist", { name: "Rig projects" })).toBeNull();
	});
});

/** The page as the shell frames it, so its header and pills draw. */
function framed(rigs: ReturnType<typeof api>, readings?: PageReadings) {
	const slot = document.createElement("header");
	document.body.appendChild(slot);
	const page = (
		<TopBarFrame value={{ slot, area: { page: "rigs" } }}>
			<RigsPage api={rigs} />
		</TopBarFrame>
	);
	return render(
		readings === undefined ? (
			page
		) : (
			<PageReadingsContext value={readings}>{page}</PageReadingsContext>
		),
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
		rigs: [
			rig("play", "Playground"),
			{
				...rig("perf", "Perf"),
				options: [{ name: "pattern", type: "string", default: "" }],
			},
		],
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
		logo: false,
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

function api(
	runs: RunView[],
	shown: Group[] = groups,
	overrides: Partial<RigsApi> = {},
): RigsApi {
	const listing: Listing = {
		groups: shown,
		errors: [],
		runs,
		trees: ["main"],
		presets: {},
	};
	return {
		rigsPage: async () => listing,
		startRun: async (request: { group: string; rig: string }) =>
			run(request.group, request.rig),
		stopRun: async () => {},
		restartRun: async () => run("fixture", "echo"),
		...overrides,
	};
}
