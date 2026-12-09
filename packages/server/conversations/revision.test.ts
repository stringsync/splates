import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { FakeFs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { FakeAgent } from "../agents/testing";
import { Conversations, listed } from "./index";
import { until } from "./testing";

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

describe("Conversation revision", () => {
	let fs: FakeFs;
	let timer: FakeTimer;
	let clock: FakeWallClock;
	let agent: FakeAgent;
	let conversations: Conversations;

	const open = () =>
		new Conversations("/repo/.git/splates/conversations", [AGENT], {
			fs,
			timer,
			clock,
			launch: agent.launch,
		});

	beforeEach(async () => {
		fs = new FakeFs();
		await fs.mkdir("/repo");
		timer = new FakeTimer();
		clock = new FakeWallClock(Date.parse("2026-10-11T10:00:00Z"));
		agent = new FakeAgent();
		conversations = open();
	});

	afterEach(async () => {
		await conversations.disposeAsync();
	});

	it("stamps every conversation and bumps revision on changes including fields omitted from summaries", async () => {
		const conversation = await conversations.start("fake", {
			task: null,
			cwd: "/repo",
		});
		await until(conversation, "idle");

		const first = conversation.state.revision;
		expect(first).toBeString();
		expect(listed(conversation.state).revision).toBe(first);

		// Events are stripped from summaries, so revision must still advance.
		conversation.set({
			events: [
				{
					id: "e1",
					at: "2026-10-11T10:00:05Z",
					action: "merge",
					task: "alpha",
					reason: "tests_failed",
					conversation: conversation.id,
					failedTests: [],
				},
			],
		});
		const second = conversation.state.revision;
		expect(second).toBeString();
		expect(second).not.toBe(first);
		expect(listed(conversation.state).revision).toBe(second);

		await conversation.rename("Renamed");
		const third = conversation.state.revision;
		expect(third).toBeString();
		expect(third).not.toBe(second);
		expect(listed(conversation.state).revision).toBe(third);
	});

	it("assigns a fresh revision token when reloaded after a restart", async () => {
		const started = await conversations.start("fake", {
			task: null,
			cwd: "/repo",
		});
		await until(started, "idle");
		await started.rename("Saved");
		const beforeRestart = started.state.revision;
		await conversations.disposeAsync();

		conversations = open();
		const reloaded = await conversations.find(started.id);
		expect(reloaded.state.revision).toBeString();
		expect(reloaded.state.revision).not.toBe(beforeRestart);
		expect(listed(reloaded.state).revision).toBe(reloaded.state.revision);
	});
});
