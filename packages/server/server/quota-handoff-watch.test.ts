import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as acp from "@agentclientprotocol/sdk";
import { CounterIdProvider } from "core/id";
import { FakeFs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { FakeAgent } from "../agents/testing";
import { type DecideContext, ExhaustedPlans } from "../autopick";
import { DEFAULT_RULES } from "../autopick/testing";
import { Conversations, type Limit, SERVER_TOLD } from "../conversations";
import { until } from "../conversations/testing";
import { Limits, type RosterAgent } from "../models";
import { FsStorage } from "../storage";
import { QuotaHandoffWatch } from "./quota-handoff-watch";

const DIR = "/repo/.git/splates/conversations";
const NOW = new Date("2026-10-19T12:00:00Z");
const FUTURE = "2026-10-19T16:00:00Z";

describe("QuotaHandoffWatch", () => {
	let fs: FakeFs;
	let claude: FakeAgent;
	let antigravity: FakeAgent;
	let codex: FakeAgent;
	let limitsStore: Limits;
	let conversations: Conversations;
	let watch: QuotaHandoffWatch;
	let readLimits: (agentId: string) => Limit[];

	beforeEach(async () => {
		fs = new FakeFs();
		for (const tree of ["/repo", "/repo-splates/fix-bug"]) {
			await fs.mkdir(tree);
		}
		claude = agentWithModels(["sonnet"]);
		antigravity = agentWithModels(["claude-sonnet-5-5"]);
		codex = agentWithModels(["gpt-6.1-sol"]);
		const byArgv: Record<string, FakeAgent> = {
			claude,
			agy: antigravity,
			codex,
		};
		limitsStore = new Limits(
			new FsStorage("/home/.splates", fs).document("limits.json"),
		);
		readLimits = () => [];
		conversations = new Conversations(
			DIR,
			ROSTER.map(({ id, name, argv }) => ({ id, name, argv })),
			{
				fs,
				timer: new FakeTimer(),
				clock: new FakeWallClock(NOW.getTime()),
				ids: new CounterIdProvider(),
				limits: limitsStore,
				readLimits: async (agent) => readLimits(agent.id),
				launch: (argv, cwd, env) => {
					const fake = byArgv[argv[0] ?? ""];
					if (fake === undefined) {
						throw new Error(`unexpected argv: ${argv.join(" ")}`);
					}
					return fake.launch(argv, cwd, env);
				},
				root: "/repo",
			},
		);
		watch = new QuotaHandoffWatch({
			conversations,
			exhausted: new ExhaustedPlans(),
			context: async (now, images): Promise<DecideContext> => ({
				rules: DEFAULT_RULES,
				agents: ROSTER,
				runnable: conversations.agents.map((each) => each.id),
				limits: await conversations.limits(),
				offered: await conversations.settings(),
				now,
				images,
			}),
			now: () => NOW,
			log: {
				error: (message) => {
					throw new Error(message);
				},
			},
		});
		watch.start();
	});

	afterEach(async () => {
		await watch.disposeAsync();
		await conversations.disposeAsync();
	});

	const waitForConversations = async (count: number) => {
		for (let i = 0; i < 60; i++) {
			if ((await conversations.list()).length >= count) {
				return;
			}
			await Bun.sleep(5);
		}
		throw new Error(`expected at least ${count} conversations`);
	};

	it("hands off automatically to Autopick's next agent when quota runs out and carries over metadata", async () => {
		claude.turn = async () => {
			throw acp.RequestError.internalError("Usage limit reached");
		};
		await limitsStore.replace("antigravity", [
			{
				window: "Claude and GPT Models · Five Hour",
				used: 0.2,
				resets: FUTURE,
				at: NOW.toISOString(),
			},
		]);

		const origin = await conversations.start("claude", {
			task: "fix-bug",
			cwd: "/repo-splates/fix-bug",
			model: "sonnet",
		});
		await until(origin, "idle");
		await origin.rename("Fix login flow");
		await origin.pin(true);
		origin.setArchiveAfterMerge(true);

		await origin.prompt("Investigate the login failure");
		await waitForConversations(2);

		const all = await conversations.list();
		const next = all.find((each) => each.id !== origin.id);
		if (next === undefined) {
			throw new Error("expected a replacement conversation");
		}
		await until(next, "idle");
		// The replacement goes idle once started, before its first prompt may reach it.
		for (let i = 0; i < 60 && antigravity.prompts.length === 0; i++) {
			await Bun.sleep(5);
		}

		expect(origin.state.archived).toBe(true);
		expect(origin.state.handedOffTo).toBe(next.id);
		expect(origin.state.handedOffReason).toBe(
			"Claude ran out of quota (Usage limit reached)",
		);
		expect(origin.state.task).toBeNull();

		expect(next.state.agent).toBe("antigravity");
		expect(next.state.task).toBe("fix-bug");
		expect(next.state.name).toBe("Fix login flow");
		expect(next.state.pinned).toBe(true);
		expect(next.state.archiveAfterMerge).toBe(true);
		expect(next.state.handedOffFrom).toEqual({
			id: origin.id,
			reason: "Claude ran out of quota (Usage limit reached)",
			agent: "claude",
			at: NOW.toISOString(),
		});
		expect(next.state.handoffChain).toEqual(["claude"]);

		const promptText = antigravity.prompts
			.flat()
			.flatMap((block) => ("text" in block ? [block.text] : []))
			.join("\n");
		expect(promptText).toContain("[SPLATES TASK fix-bug]");
		expect(promptText).toContain("ran out of quota");
		expect(promptText).toContain(`${DIR}/${origin.id}/transcript.md`);
		expect(next.state.messages[0]?.told).toBe(SERVER_TOLD);
	});

	it("prevents crash looping when Autopick's chosen replacement also runs out of quota", async () => {
		claude.turn = async () => {
			throw acp.RequestError.internalError("You've hit your limit");
		};
		antigravity.turn = async () => {
			throw acp.RequestError.internalError("Quota exceeded");
		};
		codex.turn = async () => {
			throw acp.RequestError.internalError("Usage limit reached");
		};

		const origin = await conversations.start("claude", {
			task: "fix-bug",
			cwd: "/repo-splates/fix-bug",
			model: "sonnet",
		});
		await until(origin, "idle");
		await origin.prompt("Finish the work");

		// Chains claude -> antigravity -> codex, then stops with codex failed.
		await waitForConversations(3);
		// Allow any follow-up events to settle and verify no 4th conversation starts.
		await Bun.sleep(40);

		const all = await conversations.list();
		expect(all).toHaveLength(3);

		const second = all.find((each) => each.state.agent === "antigravity");
		const third = all.find((each) => each.state.agent === "codex");
		if (second === undefined || third === undefined) {
			throw new Error("expected chained antigravity and codex conversations");
		}
		await until(third, "idle");

		expect(origin.state.archived).toBe(true);
		expect(origin.state.handedOffTo).toBe(second.id);
		expect(origin.state.handedOffReason).toContain("Claude ran out of quota");
		expect(second.state.archived).toBe(true);
		expect(second.state.handedOffTo).toBe(third.id);
		expect(second.state.handedOffReason).toContain(
			"Antigravity ran out of quota",
		);
		expect(second.state.handedOffFrom).toMatchObject({
			id: origin.id,
			agent: "claude",
		});
		expect(second.state.handoffChain).toEqual(["claude"]);
		expect(third.state.archived).toBe(false);
		expect(third.state.handedOffTo).toBeUndefined();
		expect(third.state.handedOffFrom).toMatchObject({
			id: second.id,
			agent: "antigravity",
		});
		expect(third.state.error).toContain("Usage limit reached");
		expect(third.state.handoffChain).toEqual([
			"claude",
			"antigravity:claude-gpt",
		]);
	});

	it("leaves the conversation failed untouched when no other agent has enough quota", async () => {
		claude.turn = async () => {
			throw acp.RequestError.internalError("Usage limit reached");
		};
		await limitsStore.replace("antigravity", [
			{
				window: "Claude and GPT Models · Five Hour",
				used: 0.99,
				resets: FUTURE,
				at: NOW.toISOString(),
			},
		]);
		await limitsStore.replace("codex", [
			{
				window: "300_minutes",
				used: 0.98,
				resets: FUTURE,
				at: NOW.toISOString(),
			},
		]);

		const origin = await conversations.start("claude", {
			task: "fix-bug",
			cwd: "/repo-splates/fix-bug",
			model: "sonnet",
		});
		await until(origin, "idle");
		await origin.prompt("Do the thing");
		await until(origin, "idle");
		await Bun.sleep(30);

		expect(await conversations.list()).toHaveLength(1);
		expect(origin.state.archived).toBe(false);
		expect(origin.state.handedOffTo).toBeUndefined();
		expect(origin.state.error).toContain("Usage limit reached");
		expect(origin.state.task).toBe("fix-bug");
	});

	it("does not hand off on non-quota provider errors", async () => {
		claude.turn = async () => {
			throw acp.RequestError.internalError("HTTP 503 Service Unavailable");
		};

		const origin = await conversations.start("claude", {
			task: "fix-bug",
			cwd: "/repo-splates/fix-bug",
			model: "sonnet",
		});
		await until(origin, "idle");
		await origin.prompt("Do the thing");
		await until(origin, "idle");
		await Bun.sleep(30);

		expect(await conversations.list()).toHaveLength(1);
		expect(origin.state.archived).toBe(false);
		expect(origin.state.error).toContain("503");
	});

	it("refreshes pulled limits on a generic error and hands off when quota hit 100%", async () => {
		codex.turn = async () => {
			throw acp.RequestError.internalError("Internal error");
		};
		readLimits = (agentId) =>
			agentId === "codex"
				? [
						{
							window: "300_minutes",
							used: 1,
							resets: FUTURE,
							at: NOW.toISOString(),
						},
					]
				: [];

		const origin = await conversations.start("codex", {
			task: "fix-bug",
			cwd: "/repo-splates/fix-bug",
			model: "gpt-6.1-sol",
		});
		await until(origin, "idle");
		await origin.prompt("Do the thing");
		await waitForConversations(2);

		const next = (await conversations.list()).find(
			(each) => each.id !== origin.id,
		);
		if (next === undefined) {
			throw new Error("expected a replacement conversation");
		}
		await until(next, "idle");
		expect(origin.state.archived).toBe(true);
		expect(origin.state.handedOffTo).toBe(next.id);
		expect(origin.state.handedOffReason).toBe(
			"Codex ran out of quota (5-hour limit reached)",
		);
		expect(next.state.agent).toBe("claude");
		expect(next.state.handedOffFrom).toEqual({
			id: origin.id,
			reason: "Codex ran out of quota (5-hour limit reached)",
			agent: "codex",
			at: NOW.toISOString(),
		});
	});
});

const ROSTER: RosterAgent[] = [
	{
		id: "claude",
		name: "Claude",
		argv: ["claude"],
		models: [{ id: "sonnet", name: "Sonnet", cost: "", strengths: "" }],
	},
	{
		id: "antigravity",
		name: "Antigravity",
		argv: ["agy", "acp"],
		models: [
			{
				id: "claude-sonnet-5-5",
				name: "Claude Sonnet 5.5",
				cost: "",
				strengths: "",
			},
		],
	},
	{
		id: "codex",
		name: "Codex",
		argv: ["codex"],
		models: [
			{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol", cost: "", strengths: "" },
		],
	},
];

function agentWithModels(models: string[]): FakeAgent {
	const fake = new FakeAgent();
	fake.options = [
		{
			id: "model",
			name: "Model",
			category: "model",
			type: "select",
			currentValue: models[0] ?? "default",
			options: models.map((value) => ({ value, name: value })),
		},
	];
	return fake;
}
