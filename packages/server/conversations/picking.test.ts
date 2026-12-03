import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import type { Agent } from "../agents";
import { FakeAgent } from "../agents/testing";
import type { Picked } from "./conversation";
import { Conversations } from "./index";
import { eventually, until } from "./testing";

/** A second agent for Autopick to choose over the one it starts on. */
const OTHER: Agent = { id: "other", name: "Other", argv: ["other-acp"] };

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

describe("A conversation Autopick is deciding for", () => {
	let fs: FakeFs;
	let agent: FakeAgent;
	let conversations: Conversations;
	let pick: (picked: Picked<string>) => void;
	let refuse: (error: Error) => void;
	let picking: Promise<Picked<string>>;

	const open = () =>
		new Conversations("/repo/.git/splates/conversations", [AGENT, OTHER], {
			fs,
			timer: new FakeTimer(),
			clock: new FakeWallClock(Date.parse("2026-10-11T10:00:00Z")),
			ids: new CounterIdProvider(),
			launch: agent.launch,
		});
	const start = () =>
		conversations.start("fake", {
			task: null,
			cwd: "/repo",
			assigned: true,
			picking,
		});

	beforeEach(async () => {
		fs = new FakeFs();
		await fs.mkdir("/repo");
		agent = new FakeAgent();
		conversations = open();
		picking = new Promise((resolve, reject) => {
			pick = resolve;
			refuse = reject;
		});
	});

	afterEach(() => conversations.disposeAsync());

	it("opens no agent, and holds a message as queued, until Autopick decides", async () => {
		const conversation = await start();
		expect(conversation.state).toMatchObject({
			status: "starting",
			picking: true,
		});

		const sending = conversation.prompt("fix the login", [], undefined, {
			id: "m1",
		});
		await eventually(() =>
			conversation.state.messages.some(
				(each) => each.id === "m1" && each.queued,
			),
		);
		expect(agent.launched).toEqual([]);

		pick({ agent: "other", model: "small", settings: {} });
		await sending;
		await eventually(() => agent.prompts.length === 1);
		expect(agent.launched.map((each) => each.argv)).toEqual([["other-acp"]]);
		expect(conversation.state).toMatchObject({
			agent: "other",
			picking: false,
		});
		expect(conversation.agent).toBe(OTHER);
		expect(agent.chosen).toContainEqual({ configId: "model", value: "small" });
	});

	it("opens on what it started on when the pick fails", async () => {
		const conversation = await start();

		refuse(new Error("no roster"));
		await until(conversation, "idle");

		expect(agent.launched.map((each) => each.argv)).toEqual([["fake-acp"]]);
		expect(conversation.state).toMatchObject({
			agent: "fake",
			picking: false,
		});
	});

	it("opens nothing once it was stopped while Autopick decided", async () => {
		const conversation = await start();

		await conversation.stop();
		pick({ agent: "other", settings: {} });
		await eventually(() => !conversation.state.picking);

		expect(conversation.state.status).toBe("stopped");
		expect(agent.launched).toEqual([]);
	});

	it("says what it was told once read back, on what Autopick chose, the server having gone down before the agent opened", async () => {
		// Never answered: a killed agent's start ends with its connection,
		// which the fake's does not.
		agent.hold = new Promise(() => {});
		const conversation = await start();
		void conversation.prompt("fix the login");
		pick({ agent: "other", model: "small", settings: { mode: "auto" } });
		await eventually(() => agent.launched.length === 1);

		await conversations.disposeAsync();
		agent.hold = null;
		conversations = open();
		const read = await conversations.find(conversation.id);
		await eventually(() => agent.prompts.length === 1);

		expect(agent.launched.map((each) => each.argv)).toEqual([
			["other-acp"],
			["other-acp"],
		]);
		expect(agent.chosen).toEqual([
			{ configId: "mode", value: "auto" },
			{ configId: "model", value: "small" },
		]);
		expect(read.state.messages[0]).toMatchObject({
			parts: [{ type: "text", text: "fix the login" }],
		});
		expect(read.state.messages[0]?.queued).toBeUndefined();
	});

	it("leaves one the person stopped before its agent opened stopped once read back, what they said still queued", async () => {
		agent.hold = new Promise(() => {});
		const conversation = await start();
		void conversation.prompt("fix the login");
		pick({ agent: "other", settings: {} });
		await eventually(() => agent.launched.length === 1);

		await conversation.stop();
		await conversations.disposeAsync();
		agent.hold = null;
		conversations = open();
		const read = await conversations.find(conversation.id);
		await Bun.sleep(5);

		expect(agent.launched).toHaveLength(1);
		expect(read.state.status).toBe("stopped");
		expect(read.state.messages[0]?.queued).toBe(true);
	});

	it("reads back on the agent Autopick chose", async () => {
		const conversation = await start();
		pick({ agent: "other", settings: {} });
		await until(conversation, "idle");
		await conversations.disposeAsync();

		conversations = open();
		const read = await conversations.find(conversation.id);
		expect(read.state.agent).toBe("other");
		expect(read.agent).toBe(OTHER);
	});

	it("appends a settled planning hint to the first prompt only", async () => {
		const conversation = await start();
		const first = conversation.prompt("fix the login");
		pick({
			agent: "other",
			settings: {},
			hint: "Planning hint: this ask looks visual; prepare before/after mockups before posting your Plan or Question card.",
		});
		await first;
		await eventually(() => agent.prompts.length === 1);
		expect(agent.prompts[0]).toEqual([
			{
				type: "text",
				text: "fix the login\n\nPlanning hint: this ask looks visual; prepare before/after mockups before posting your Plan or Question card.",
			},
		]);

		await until(conversation, "idle");
		await conversation.prompt("follow up");
		await eventually(() => agent.prompts.length === 2);
		expect(agent.prompts[1]).toEqual([{ type: "text", text: "follow up" }]);
	});
});
