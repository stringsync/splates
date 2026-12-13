import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { FakeAgent } from "../agents/testing";
import { Conversations } from "./index";
import { eventually, finish, type Held, until } from "./testing";

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

describe("Workflow catalog discovery on conversation startup", () => {
	let fs: FakeFs;
	let held: Held;
	let agent: FakeAgent;
	let conversations: Conversations;

	beforeEach(async () => {
		fs = new FakeFs();
		await fs.mkdir("/repo");
		held = {};
		agent = new FakeAgent();
		agent.turn = () => new Promise((resolve) => (held.finish = resolve));
		conversations = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				root: "/repo",
				timer: new FakeTimer(),
				clock: new FakeWallClock(Date.parse("2026-12-13T12:00:00Z")),
				ids: new CounterIdProvider(),
				launch: agent.launch,
			},
		);
	});

	afterEach(() => conversations.disposeAsync());

	const told = () =>
		agent.prompts.map((prompt) =>
			prompt.map((block) => (block.type === "text" ? block.text : "")).join(""),
		);

	it("injects the compact workflow catalog once on the first prompt when .agents/workflows/ exists", async () => {
		await fs.mkdir("/repo/.agents/workflows/release-audit", {
			recursive: true,
		});
		await fs.write(
			"/repo/.agents/workflows/release-audit/WORKFLOW.md",
			[
				"---",
				"name: release-audit",
				"description: Verify release readiness and changelog",
				"paths: [splates/**]",
				"---",
				"1. Check tests",
			].join("\n"),
		);

		const conversation = await conversations.start("fake", {
			task: null,
			cwd: "/repo",
		});
		await until(conversation, "idle");

		await conversation.prompt("help me ship");
		await eventually(() => held.finish !== undefined);
		await finish(conversation, held);

		held.finish = undefined;
		await conversation.prompt("follow-up");
		await eventually(() => held.finish !== undefined);
		await finish(conversation, held);

		const prompts = told();
		expect(prompts).toHaveLength(2);
		expect(prompts[0]).toContain("help me ship");
		expect(prompts[0]).toContain(
			"release-audit: Verify release readiness and changelog (paths: splates/**)",
		);
		expect(prompts[1]).toBe("follow-up");
	});

	it("keeps both the workflow catalog and an Autopick planning hint on the first prompt", async () => {
		await fs.mkdir("/repo/.agents/workflows/ship", { recursive: true });
		await fs.write(
			"/repo/.agents/workflows/ship/WORKFLOW.md",
			"---\ndescription: Ship pipeline\n---\n1. Verify\n",
		);

		const conversation = await conversations.start("fake", {
			task: null,
			cwd: "/repo",
			picking: Promise.resolve({
				agent: "fake",
				settings: {},
				hint: "Autopick hint: keep scope tight.",
			}),
		});
		await until(conversation, "idle");

		await conversation.prompt("run it");
		await eventually(() => held.finish !== undefined);
		await finish(conversation, held);

		const [first] = told();
		expect(first).toContain("ship: Ship pipeline");
		expect(first).toContain("Autopick hint: keep scope tight.");
	});

	it("adds nothing when the repo has no .agents/workflows/ templates", async () => {
		const conversation = await conversations.start("fake", {
			task: null,
			cwd: "/repo",
		});
		await until(conversation, "idle");

		await conversation.prompt("plain question");
		await eventually(() => held.finish !== undefined);
		await finish(conversation, held);

		expect(told()).toEqual(["plain question"]);
	});
});
