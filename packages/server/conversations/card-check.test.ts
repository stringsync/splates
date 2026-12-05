import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { FakeAgent, say } from "../agents/testing";
import type { JudgeFor } from "../autopick";
import { FakeJudge, type Judge } from "../autopick/testing";
import { CARD_CHECK } from "../plans";
import { Conversations, SERVER_TOLD } from "./index";
import { until } from "./testing";

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };
const DIR = "/repo/.git/splates/conversations";

describe("outgoing card bounce-back check", () => {
	let fs: FakeFs;
	let timer: FakeTimer;
	let clock: FakeWallClock;
	let agent: FakeAgent;
	let conversations: Conversations;

	beforeEach(async () => {
		fs = new FakeFs();
		await fs.mkdir("/repo");
		await fs.mkdir("/repo-splates/card-task");
		timer = new FakeTimer();
		clock = new FakeWallClock(Date.parse("2026-10-11T10:00:00Z"));
		agent = new FakeAgent();
	});

	afterEach(async () => {
		await conversations?.disposeAsync();
	});

	function createConversations(judge: JudgeFor | null): Conversations {
		conversations = new Conversations(DIR, [AGENT], {
			fs,
			timer,
			clock,
			ids: new CounterIdProvider(),
			launch: agent.launch,
			judge,
		});
		return conversations;
	}

	async function runReplies(
		replies: string[],
		judge: JudgeFor | null,
		openingPrompt = "Fix the header badge spacing",
	) {
		const convs = createConversations(judge);
		const prompts: string[] = [];
		const statuses: string[] = [];
		let replyIndex = 0;

		agent.turn = async (connection, sessionId, text) => {
			prompts.push(text);
			const reply = replies[replyIndex] ?? "Done.";
			replyIndex += 1;
			await connection.sessionUpdate({
				sessionId,
				update: say(reply),
			});
			return "end_turn";
		};

		const conversation = await convs.start("fake", {
			task: "card-task",
			cwd: "/repo-splates/card-task",
		});
		await until(conversation, "idle");

		conversation.events.on("changed", () => {
			statuses.push(conversation.state.status);
		});

		await conversation.prompt(openingPrompt);
		await until(conversation, "idle");
		return { conversation, prompts, statuses };
	}

	it("bounces once on a visual question missing an image without flashing idle", async () => {
		const fake = new FakeJudge({
			visual_or_taste: 0.85,
			genuine_tradeoff: 0.7,
		});
		const attributions: Parameters<JudgeFor>[0][] = [];
		const { conversation, prompts, statuses } = await runReplies(
			[VISUAL_QUESTION, VISUAL_QUESTION_WITH_IMAGE],
			async (who) => {
				attributions.push(who);
				return fake;
			},
		);

		expect(prompts).toHaveLength(2);
		expect(prompts[1]).toContain(CARD_CHECK);
		expect(prompts[1]).toContain("visual/UI");
		expect(attributions).toEqual([
			{
				task: "card-task",
				conversation: conversation.id,
				purpose: "card-check",
			},
		]);
		// Status stayed running through the check and bounce, transitioning to idle only once at the end.
		const transitions = statuses.filter(
			(status, index) => index === 0 || statuses[index - 1] !== status,
		);
		expect(transitions).toEqual(["running", "idle"]);
		expect(
			conversation.state.messages.some(
				(each) =>
					each.role === "user" &&
					each.told === SERVER_TOLD &&
					each.parts.some(
						(part) => part.type === "text" && part.text.startsWith(CARD_CHECK),
					),
			),
		).toBe(true);
	});

	it("does not bounce a visual question that already attaches an image", async () => {
		const fake = new FakeJudge({
			visual_or_taste: 0.9,
			genuine_tradeoff: 0.6,
		});
		const { prompts } = await runReplies(
			[VISUAL_QUESTION_WITH_IMAGE],
			async () => fake,
		);

		expect(prompts).toHaveLength(1);
		expect(fake.asked).toHaveLength(1);
	});

	it("bounces once on a non-visual rubber-stamp question", async () => {
		const fake = new FakeJudge({
			visual_or_taste: 0.1,
			genuine_tradeoff: 0.1,
		});
		const { prompts } = await runReplies(
			[RUBBER_STAMP_QUESTION, "Recorded default in SPLATES.md and finished."],
			async () => fake,
		);

		expect(prompts).toHaveLength(2);
		expect(prompts[1]).toContain(CARD_CHECK);
		expect(prompts[1]).toContain("rubber-stamp");
	});

	it("bounces once on an overcomplicated plan", async () => {
		const fake = new FakeJudge({
			overcomplicated: 0.82,
		});
		const { prompts } = await runReplies(
			[
				OVERCOMPLICATED_PLAN,
				"## 📝 Plan: Bump retry constant\n\n**Goal:** Change retry count to 5.",
			],
			async () => fake,
			"Bump retry count from 3 to 5",
		);

		expect(prompts).toHaveLength(2);
		expect(prompts[1]).toContain(CARD_CHECK);
		expect(prompts[1]).toContain("overcomplicated");
		expect(fake.asked[0]?.state).toMatchObject({
			opening_ask: "Bump retry count from 3 to 5",
		});
	});

	it("bounces a misshapen card once with the lines to fix, even with no judge", async () => {
		const { prompts } = await runReplies(
			["### Plan: Retry uploads\n\nRetry three times.", "Fixed."],
			null,
		);

		expect(prompts).toHaveLength(2);
		expect(prompts[1]).toStartWith(CARD_CHECK);
		expect(prompts[1]).toContain("`## 📝 Plan: <title>`");
	});

	it("pauses normally with no bounce on a clean card", async () => {
		const fake = new FakeJudge({
			visual_or_taste: 0.15,
			genuine_tradeoff: 0.85,
		});
		const { prompts } = await runReplies(
			[RUBBER_STAMP_QUESTION],
			async () => fake,
		);

		expect(prompts).toHaveLength(1);
		expect(fake.asked).toHaveLength(1);
	});

	it("caps bounce-back at 1 per user round and resets after a real user message", async () => {
		const fake = new FakeJudge({
			visual_or_taste: 0.9,
			genuine_tradeoff: 0.8,
		});
		const { conversation, prompts } = await runReplies(
			[VISUAL_QUESTION, VISUAL_QUESTION, VISUAL_QUESTION, VISUAL_QUESTION],
			async () => fake,
		);

		// First round: initial prompt + 1 bounce; second defective card pauses without looping.
		expect(prompts).toHaveLength(2);
		expect(fake.asked).toHaveLength(1);

		// Real user reply starts a new round, allowing 1 bounce again.
		await conversation.prompt("Please check the footer too");
		await until(conversation, "idle");

		expect(prompts).toHaveLength(4);
		expect(prompts[3]).toContain(CARD_CHECK);
		expect(fake.asked).toHaveLength(2);
	});

	it("pauses normally when no judge is configured or judge errors or times out", async () => {
		// Missing judge cred
		const noJudge = await runReplies([VISUAL_QUESTION], async () => null);
		expect(noJudge.prompts).toHaveLength(1);
		await conversations.disposeAsync();

		// Judge throws
		const throwing: Judge = {
			judge: async () => {
				throw new Error("Jev answered 503");
			},
		};
		const errored = await runReplies([VISUAL_QUESTION], async () => throwing);
		expect(errored.prompts).toHaveLength(1);
		await conversations.disposeAsync();

		// Judge hangs past timeout
		const hanging: Judge = {
			judge: () => new Promise(() => {}),
		};
		const convs = createConversations(async () => hanging);
		const prompts: string[] = [];
		agent.turn = async (connection, sessionId, text) => {
			prompts.push(text);
			await connection.sessionUpdate({
				sessionId,
				update: say(VISUAL_QUESTION),
			});
			return "end_turn";
		};
		const conversation = await convs.start("fake", {
			task: "card-task",
			cwd: "/repo-splates/card-task",
		});
		await until(conversation, "idle");
		await conversation.prompt("Check badge");
		// Wait a tick for the turn to end and enter the card check, then fire the timeout.
		await Bun.sleep(10);
		expect(conversation.state.status).toBe("running");
		timer.fireTimeouts();
		await until(conversation, "idle");
		expect(prompts).toHaveLength(1);
	});

	it("skips system, permission, review, steps, and eval-report cards without calling judge", async () => {
		const fake = new FakeJudge({
			visual_or_taste: 0.99,
			genuine_tradeoff: 0.01,
			overcomplicated: 0.99,
		});
		const skippedCards = [
			"## 🔍 Ready to merge card-task onto main\n\nUpdated badge.",
			"## 📋 Steps: Enable API key\n\n1. Open settings.\n2. Click save.",
			'```eval-report\n{"name":"test","passed":true}\n```\n\n1. Rerun?\n   - (a) Yes (chosen)\n   - (b) No',
		];
		const counts: number[] = [];
		for (const card of skippedCards) {
			const { prompts } = await runReplies([card], async () => fake);
			counts.push(prompts.length);
			await conversations.disposeAsync();
		}
		expect(counts).toEqual([1, 1, 1]);
		expect(fake.asked).toHaveLength(0);
	});
});

const VISUAL_QUESTION = [
	"1. Should the badge use a pill border or stay flat?",
	"   Both fit the header row.",
	"   - (a) Pill border (chosen)",
	"   - (b) Flat",
].join("\n");

const VISUAL_QUESTION_WITH_IMAGE = [
	"1. Should the badge use a pill border or stay flat?",
	"   Both fit the header row.",
	"   - (a) Pill border (chosen)",
	"     ![pill](/tmp/pill.png)",
	"   - (b) Flat",
	"     ![flat](/tmp/flat.png)",
].join("\n");

const RUBBER_STAMP_QUESTION = [
	"1. Should retry limit stay at 3?",
	"   3 is the existing default everywhere else.",
	"   - (a) Keep 3 (chosen)",
	"   - (b) Change to 5",
].join("\n");

const OVERCOMPLICATED_PLAN = [
	"## 📝 Plan: Add a plugin registry for one retry constant",
	"",
	"**Goal:** Make the retry count configurable via a dynamic plugin loader.",
	"",
	"**Details:**",
	"- **Add a plugin registry** with lifecycle hooks and schema versioning.",
	"- **Add a config file watcher** that hot-reloads retry plugins.",
	"",
	"**Tags:**",
	"- Reversible: git revert undoes it.",
	"- Self-contained: inside one module.",
	"",
	"1. Proceed with this plan?",
	"   - (a) Approve (chosen)",
	"   - (b) Revise",
].join("\n");
