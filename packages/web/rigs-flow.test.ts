import { describe, expect, it } from "bun:test";
import type { Group, RigsPage, RunView } from "@splates/server/rigs/browser";
import { RigsFlow } from "./rigs-flow";

describe("RigsFlow", () => {
	it("names the trees a rig runs on, leaving out exited runs", async () => {
		const flow = new RigsFlow({
			rigsPage: async () => page([run("main"), run("beam-fix", "exited")]),
			startRun: async () => run("main"),
			stopRun: async () => {},
			restartRun: async () => run("main"),
		});
		await flow.refresh();
		expect(flow.busy("fixture", "echo")).toEqual(["main"]);
	});

	it("dismisses an exited run and opens its start form on its tree", async () => {
		const stopped: string[] = [];
		let runs = [run("beam-fix", "exited")];
		const flow = new RigsFlow({
			rigsPage: async () => page(runs),
			startRun: async () => run("main"),
			stopRun: async (id) => {
				stopped.push(id);
				runs = [];
			},
			restartRun: async () => run("main"),
		});
		await flow.refresh();
		flow.open("fixture/echo@beam-fix");
		await flow.again(flow.opened() as RunView);
		expect(stopped).toEqual(["fixture/echo@beam-fix"]);
		expect(flow.state.open).toBeNull();
		expect(flow.state.starting?.tree).toBe("beam-fix");
	});

	it("restarts a run, keeps its page open on it and reads the runs again", async () => {
		const restarted: string[] = [];
		let reads = 0;
		const flow = new RigsFlow({
			rigsPage: async () => {
				reads += 1;
				return page([run("main")]);
			},
			startRun: async () => run("main"),
			stopRun: async () => {},
			restartRun: async (id) => {
				restarted.push(id);
				return run("main");
			},
		});
		await flow.refresh();
		flow.open("fixture/echo@main");
		await flow.restart("fixture/echo@main");
		expect(restarted).toEqual(["fixture/echo@main"]);
		expect(flow.state.open).toBe("fixture/echo@main");
		expect(reads).toBe(2);
	});

	it("keeps the last listing and says why a read failed", async () => {
		const answers = [
			Promise.resolve(page([])),
			Promise.reject(new Error("offline")),
		];
		const flow = new RigsFlow({
			rigsPage: () => answers.shift() as Promise<RigsPage>,
			startRun: async () => run("main"),
			stopRun: async () => {},
			restartRun: async () => run("main"),
		});
		await flow.refresh();
		await flow.refresh();
		expect(flow.state.listing?.groups).toHaveLength(1);
		expect(flow.state.failed).toBe("offline");
	});

	it("quick-starts a rig on main with its default option values", async () => {
		const started: unknown[] = [];
		let runs: RunView[] = [];
		const flow = new RigsFlow({
			rigsPage: async () => page(runs),
			stopRun: async () => {},
			restartRun: async () => run("main"),
			startRun: async (request) => {
				started.push(request);
				const created = run("main", "starting");
				runs = [created];
				return created;
			},
		});
		await flow.refresh();

		const id = await flow.quickStart(group, echo);

		expect(id).toBe("fixture/echo@main");
		expect(started).toEqual([
			{
				group: "fixture",
				rig: "echo",
				tree: "main",
				values: { loud: false, mode: "a" },
				preset: null,
			},
		]);
		expect(flow.state.open).toBe("fixture/echo@main");
		expect(flow.state.quickStarting).toEqual([]);
		expect(flow.state.refused).toBeNull();
	});

	it("surfaces a refusal message when quick-start fails and clears busy state", async () => {
		const flow = new RigsFlow({
			rigsPage: async () => page([]),
			stopRun: async () => {},
			restartRun: async () => run("main"),
			startRun: async () => {
				throw new Error("Echo server already runs on main");
			},
		});
		await flow.refresh();

		const id = await flow.quickStart(group, echo);

		expect(id).toBeNull();
		expect(flow.state.quickStarting).toEqual([]);
		expect(flow.state.refused).toBe("Echo server already runs on main");
	});

	it("returns only an active main run for a rig, ignoring exited and worktree runs", async () => {
		const flow = new RigsFlow({
			rigsPage: async () =>
				page([run("main", "exited"), run("beam-fix", "healthy")]),
			startRun: async () => run("main"),
			stopRun: async () => {},
			restartRun: async () => run("main"),
		});
		await flow.refresh();
		expect(flow.mainRun("fixture", "echo")).toBeNull();

		const live = new RigsFlow({
			rigsPage: async () => page([run("main", "healthy")]),
			startRun: async () => run("main"),
			stopRun: async () => {},
			restartRun: async () => run("main"),
		});
		await live.refresh();
		expect(live.mainRun("fixture", "echo")?.id).toBe("fixture/echo@main");
	});

	it("ignores a duplicate quick-start while one is already in flight", async () => {
		let calls = 0;
		let finish!: (value: RunView) => void;
		const flow = new RigsFlow({
			rigsPage: async () => page([]),
			stopRun: async () => {},
			restartRun: async () => run("main"),
			startRun: () => {
				calls += 1;
				return new Promise<RunView>((resolve) => {
					finish = resolve;
				});
			},
		});
		await flow.refresh();

		const first = flow.quickStart(group, echo);
		const second = flow.quickStart(group, echo);
		expect(calls).toBe(1);
		expect(flow.state.quickStarting).toEqual(["fixture/echo"]);
		expect(await second).toBeNull();

		finish(run("main", "starting"));
		expect(await first).toBe("fixture/echo@main");
		expect(flow.state.quickStarting).toEqual([]);
	});

	it("tracks stopping state while stop is in flight, ignores duplicates, and keeps the run open until it exits", async () => {
		let calls = 0;
		let finishStop!: () => void;
		let runs: RunView[] = [run("main", "healthy")];
		const flow = new RigsFlow({
			rigsPage: async () => page(runs),
			startRun: async () => run("main"),
			restartRun: async () => run("main"),
			stopRun: () => {
				calls += 1;
				runs = [run("main", "stopping")];
				return new Promise<void>((resolve) => {
					finishStop = resolve;
				});
			},
		});
		await flow.refresh();
		flow.open("fixture/echo@main");

		const first = flow.stop("fixture/echo@main");
		const second = flow.stop("fixture/echo@main");
		expect(calls).toBe(1);
		expect(flow.state.stopping).toEqual(["fixture/echo@main"]);
		await second;

		finishStop();
		await first;
		expect(flow.state.stopping).toEqual([]);
		expect(flow.opened()?.state).toBe("stopping");
		expect(flow.state.open).toBe("fixture/echo@main");
	});
});

const echo = {
	name: "echo",
	label: "Echo server",
	ports: ["web"],
	exposure: "tunnel" as const,
	options: [
		{ name: "loud", type: "boolean" as const, default: false },
		{
			name: "mode",
			type: "enum" as const,
			values: ["a", "b"],
			default: "a",
		},
	],
};
const group: Group = {
	command: "bin/fixture rig",
	name: "fixture",
	rigs: [echo],
};

function run(tree: string, state: RunView["state"] = "healthy"): RunView {
	return {
		id: `fixture/echo@${tree}`,
		group: "fixture",
		rig: "echo",
		label: "Echo server",
		tree,
		exposure: "tunnel",
		logo: false,
		slot: null,
		values: { loud: false, mode: "a" },
		preset: null,
		state,
		health: null,
		exitCode: state === "exited" ? 1 : null,
		startedAt: 0,
		endedAt: null,
		ports: [],
		lastLine: null,
	};
}

function page(runs: RunView[]): RigsPage {
	return {
		groups: [group],
		errors: [],
		runs,
		trees: ["main", "beam-fix"],
		presets: {},
	};
}
