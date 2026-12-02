import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { FakePusher } from "core/push/testing";
import { Duration } from "core/time";
import type { ConversationState } from "../conversations";
import { conversation } from "../fixtures";
import { type Needing, need } from "../plans";
import type { Served } from "../server/shared";
import type { RunState } from "../ship";
import { FsStorage } from "../storage";
import { Testing } from "../testing";
import type { Pushed } from "./pushes";
import { Pushes } from "./pushes";
import { forgetDevices } from "./testing";

describe("Pushes", () => {
	let deps: Testing;
	let pusher: FakePusher;
	let rows: Needing[];
	let shipRuns: RunState[];
	let pushes: Pushes;

	const runs = conversation({ id: "c1", title: "Fix", status: "running" });
	const finished = {
		...runs,
		status: "idle" as const,
		messages: [
			{
				role: "agent" as const,
				at: "2026-10-15T10:00:00.000Z",
				parts: [{ type: "text" as const, text: "Merged it." }],
			},
		],
	} as ConversationState;

	const machine = () => new FsStorage(deps.splatesHome, deps.fs);

	const start = () =>
		Pushes.start({
			storage: machine(),
			log: deps.log,
			projects: deps.projects,
			served: new Map([
				[
					deps.root,
					Promise.resolve({
						root: deps.root,
						needing: async () => ({ rows, lanes: [] }),
						shipStates: async () => shipRuns,
					} as unknown as Served),
				],
			]),
			pusher: () => pusher,
			every: Duration.mins(60),
		});

	beforeEach(async () => {
		deps = await Testing.open();
		await deps.projects.register(deps.root);
		pusher = new FakePusher();
		rows = [row(runs)];
		shipRuns = [];
		pushes = await start();
	});

	afterEach(async () => {
		pushes.dispose();
		await deps.disposeAsync();
	});

	it("pushes a conversation that finished its turn to each device, opening its row", async () => {
		await pushes.subscribe(
			subscribing({
				subscription: subscription("https://push.example/a"),
				wants: WANTS,
			}),
		);
		await pushes.look();
		rows = [row(finished)];

		await pushes.look();

		const slug = (await deps.projects.list()).find(
			(each) => each.root === deps.root,
		)?.slug;
		expect(pusher.pushed.map((each) => each.subscription.endpoint)).toEqual([
			"https://push.example/a",
		]);
		expect(JSON.parse(pusher.pushed[0]?.payload ?? "") as Pushed).toEqual({
			title: "Fix",
			body: "Merged it.",
			key: "conversation c1",
			url: `?project=${slug}#conversations/c1`,
			inFront: false,
		});
	});

	it("pushes a ship prompt, failure, and completion once each when ship notifications are on, independent of agent notifications", async () => {
		await pushes.subscribe(
			subscribing({
				subscription: subscription("https://push.example/a"),
				wants: {
					...WANTS,
					on: false,
					inFront: false,
					ships: { on: true, inFront: true },
				},
			}),
		);
		await pushes.look();
		rows = [row(finished)];
		shipRuns = [
			shipRun("r1", "running", [
				{
					id: "publish",
					does: "Publish to npm",
					status: "waiting",
					prompts: [
						{
							id: "p1",
							prompt: { kind: "confirm", question: "Publish 1.4.0?" },
							at: 1,
						},
					],
				},
			]),
		];

		await pushes.look();
		await pushes.look();

		shipRuns = [
			shipRun("r1", "failed", [
				{
					id: "publish",
					does: "Publish to npm",
					status: "failed",
					error: "2FA expired",
					prompts: [],
				},
			]),
		];
		await pushes.look();
		await pushes.look();

		shipRuns = [
			shipRun(
				"r1",
				"done",
				[
					{
						id: "publish",
						does: "Publish to npm",
						status: "done",
						prompts: [],
					},
				],
				"1.4.0",
			),
		];
		await pushes.look();
		await pushes.look();

		const slug = (await deps.projects.list()).find(
			(each) => each.root === deps.root,
		)?.slug;
		expect(
			pusher.pushed.map((each) => JSON.parse(each.payload) as Pushed),
		).toEqual([
			{
				title: "Ship needs you: Publish to npm",
				body: "@stringsync/mdom: Publish 1.4.0?",
				key: "ship r1 @stringsync/mdom publish p1",
				url: `?project=${slug}#ships/r1`,
				inFront: true,
			},
			{
				title: "Ship failed: Publish to npm",
				body: "@stringsync/mdom: 2FA expired",
				key: "ship r1 failed",
				url: `?project=${slug}#ships/r1`,
				inFront: true,
			},
			{
				title: "Shipped",
				body: "@stringsync/mdom 1.4.0",
				key: "ship r1 done",
				url: `?project=${slug}#ships/r1`,
				inFront: true,
			},
		]);
	});

	it("keeps ship notifications off when only agent notifications are enabled", async () => {
		await pushes.subscribe(
			subscribing({
				subscription: subscription("https://push.example/a"),
				wants: { ...WANTS, ships: { on: false, inFront: false } },
			}),
		);
		await pushes.look();
		shipRuns = [
			shipRun("r1", "done", [
				{ id: "publish", does: "Publish to npm", status: "done", prompts: [] },
			]),
		];

		await pushes.look();

		expect(pusher.pushed).toEqual([]);
	});

	it("keeps existing subscriptions saved before ship settings existed", async () => {
		const file = `${deps.splatesHome}/push.json`;
		const before = JSON.parse(await deps.fs.read(file));
		await deps.fs.write(
			file,
			JSON.stringify({
				keys: before.keys,
				devices: [
					{
						subscription: subscription("https://push.example/legacy"),
						wants: {
							waiting: true,
							finished: true,
							quiet: true,
							quietAfter: 10,
							inFront: false,
						},
					},
				],
			}),
		);
		pushes.dispose();

		pushes = await start();
		await pushes.look();
		rows = [row(finished)];
		shipRuns = [
			shipRun("r1", "done", [
				{ id: "publish", does: "Publish to npm", status: "done", prompts: [] },
			]),
		];
		await pushes.look();

		expect(
			await (await pushes.key(new Request("http://localhost"))).json(),
		).toEqual({ publicKey: before.keys.publicKey });
		expect(
			pusher.pushed.map((each) => (JSON.parse(each.payload) as Pushed).key),
		).toEqual(["conversation c1"]);
	});

	it("pushes only what a device wants", async () => {
		await pushes.subscribe(
			subscribing({
				subscription: subscription("https://push.example/a"),
				wants: { ...WANTS, finished: false },
			}),
		);
		await pushes.look();
		rows = [row(finished)];

		await pushes.look();

		expect(pusher.pushed).toEqual([]);
	});

	it("forgets a device its push service says is gone", async () => {
		await pushes.subscribe(
			subscribing({
				subscription: subscription("https://push.example/a"),
				wants: WANTS,
			}),
		);
		await pushes.look();
		pusher.gone.add("https://push.example/a");
		rows = [row(finished)];
		await pushes.look();
		pusher.gone.clear();
		rows = [row(runs)];
		await pushes.look();
		rows = [row(finished)];

		await pushes.look();

		expect(pusher.pushed).toEqual([]);
		expect(
			JSON.parse(await deps.fs.read(`${deps.splatesHome}/push.json`)).devices,
		).toEqual([]);
	});

	it("keeps its keys and devices across a restart", async () => {
		await pushes.subscribe(
			subscribing({
				subscription: subscription("https://push.example/a"),
				wants: WANTS,
			}),
		);
		const key = await (
			await pushes.key(new Request("http://localhost"))
		).json();
		pushes.dispose();

		pushes = await start();
		await pushes.look();
		rows = [row(finished)];
		await pushes.look();

		expect(
			await (await pushes.key(new Request("http://localhost"))).json(),
		).toEqual(key);
		expect(pusher.pushed).toHaveLength(1);
	});

	it("stops pushing to the devices forgotten in its file, keeping the keys", async () => {
		await pushes.subscribe(
			subscribing({
				subscription: subscription("https://push.example/a"),
				wants: WANTS,
			}),
		);
		const key = await (
			await pushes.key(new Request("http://localhost"))
		).json();
		await pushes.look();

		await forgetDevices(machine());
		await forgetDevices(machine());
		rows = [row(finished)];
		await pushes.look();

		expect(pusher.pushed).toEqual([]);
		const kept = JSON.parse(
			await deps.fs.read(`${deps.splatesHome}/push.json`),
		);
		expect(kept.devices).toEqual([]);
		expect(kept.keys.publicKey).toBe(key.publicKey);
	});

	it("refuses a body that is not a subscription", async () => {
		expect(
			pushes.subscribe(subscribing({ subscription: { endpoint: "nope" } })),
		).rejects.toThrow("not a push subscription");
	});
});

const WANTS = {
	on: true,
	waiting: true,
	finished: true,
	quiet: true,
	quietAfter: 10,
	inFront: false,
	ships: { on: false, inFront: false },
};

const shipRun = (
	id: string,
	status: RunState["status"],
	steps: {
		id: string;
		does: string;
		status: RunState["targets"][number]["steps"][number]["status"];
		error?: string;
		prompts: RunState["targets"][number]["steps"][number]["prompts"];
	}[],
	released?: string,
): RunState => ({
	id,
	started: 1,
	status,
	notes: [],
	targets: [
		{
			name: "@stringsync/mdom",
			command: "bin/mdom ship",
			dependencies: [],
			...(released !== undefined && { released }),
			steps: steps.map((step) => ({
				...step,
				dependencies: [],
				output: [],
			})),
		},
	],
});

const subscription = (endpoint: string) => ({
	endpoint,
	keys: { p256dh: "BKey", auth: "auth" },
});

const row = (held: ConversationState): Needing => ({
	conversation: held,
	task: null,
	need: need(null, held),
});

const subscribing = (body: unknown) =>
	new Request("http://localhost/api/push/subscription", {
		method: "PUT",
		body: JSON.stringify(body),
	});
