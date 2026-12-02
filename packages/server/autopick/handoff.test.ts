import { describe, expect, it } from "bun:test";
import type { Limit } from "../conversations";
import type { RosterAgent } from "../models";
import type { DecideContext } from "./decide";
import { DEFAULT_RULES } from "./defaults";
import { ExhaustedPlans } from "./exhausted-plans";
import { pickHandoff } from "./handoff";
import { planOf } from "./rules";
import { EXHAUSTED_HOLD_MS } from "./testing";

const NOW = new Date("2026-10-19T12:00:00Z");
const FUTURE = "2026-10-19T16:00:00Z";

describe("pickHandoff", () => {
	it("skips excluded plans and picks the next healthy candidate in the Autopick lineup", async () => {
		const picked = await pickHandoff({
			context: makeContext({
				limits: {
					claude: [
						{
							window: "five_hour",
							used: 1,
							resets: FUTURE,
							at: NOW.toISOString(),
						},
					],
					antigravity: [
						{
							window: "Claude and GPT Models · Five Hour",
							used: 0.2,
							resets: FUTURE,
							at: NOW.toISOString(),
						},
					],
				},
			}),
			autoPick: {
				lineup: "standard",
				kind: "feature",
				depth: "moderate",
				agent: "claude",
				model: "sonnet",
				effort: "medium",
			},
			excludePlans: new Set(["claude"]),
		});

		expect(picked?.decision.pick).toEqual({
			agent: "antigravity",
			model: "claude-sonnet-5-5",
			effort: "medium",
		});
	});

	it("returns null rather than falling back to spent, excluded, or failing agents", async () => {
		const spentLimits: Record<string, Limit[]> = {
			claude: [
				{
					window: "five_hour",
					used: 1,
					resets: FUTURE,
					at: NOW.toISOString(),
				},
			],
			antigravity: [
				{
					window: "Claude and GPT Models · Five Hour",
					used: 0.98,
					resets: FUTURE,
					at: NOW.toISOString(),
				},
			],
			codex: [
				{
					window: "300_minutes",
					used: 0.96,
					resets: FUTURE,
					at: NOW.toISOString(),
				},
			],
		};

		const picked = await pickHandoff({
			context: makeContext({ limits: spentLimits }),
			autoPick: {
				lineup: "standard",
				kind: "feature",
				depth: "moderate",
				agent: "claude",
				model: "sonnet",
				effort: "medium",
			},
			excludePlans: new Set(["claude"]),
		});

		expect(picked).toBeNull();
	});

	it("does not fall back to a failing provider even when no other candidate has quota", async () => {
		const picked = await pickHandoff({
			context: makeContext({
				limits: {
					claude: [
						{
							window: "five_hour",
							used: 1,
							resets: FUTURE,
							at: NOW.toISOString(),
						},
					],
					antigravity: [
						{
							window: "Claude and GPT Models · Five Hour",
							used: 0.99,
							resets: FUTURE,
							at: NOW.toISOString(),
						},
					],
				},
				avoided: [
					{
						agent: "codex",
						model: "gpt-6.1-sol",
						errors: 3,
						last: {
							agent: "codex",
							model: "gpt-6.1-sol",
							at: NOW.toISOString(),
							status: 503,
							message: "HTTP 503",
						},
						incident: null,
						until: FUTURE,
					},
				],
			}),
			autoPick: {
				lineup: "standard",
				kind: "feature",
				depth: "moderate",
				agent: "claude",
				model: "sonnet",
				effort: "medium",
			},
			excludePlans: new Set(["claude"]),
		});

		expect(picked).toBeNull();
	});

	it("handles manually started conversations on the default lineup when no judge is present", async () => {
		const picked = await pickHandoff({
			context: makeContext(),
			autoPick: null,
			excludePlans: new Set([planOf({ agent: "claude", model: "sonnet" })]),
		});

		expect(picked?.decision.pick.agent).toBe("antigravity");
	});
});

describe("ExhaustedPlans", () => {
	it("holds a failed plan until expiry or until fresher limits report room", () => {
		const held = new ExhaustedPlans();
		held.mark("claude", NOW);

		expect(held.active(new Date(NOW.getTime() + 60_000))).toEqual(
			new Set(["claude"]),
		);
		// Stale limits from before the failure do not clear the hold.
		expect(
			held.active(
				new Date(NOW.getTime() + 60_000),
				{
					claude: [
						{
							window: "five_hour",
							used: 0.5,
							resets: FUTURE,
							at: new Date(NOW.getTime() - 10_000).toISOString(),
						},
					],
				},
				AGENTS,
			),
		).toEqual(new Set(["claude"]));

		// Fresher limits showing room clear the hold.
		expect(
			held.active(
				new Date(NOW.getTime() + 60_000),
				{
					claude: [
						{
							window: "five_hour",
							used: 0.4,
							resets: FUTURE,
							at: new Date(NOW.getTime() + 30_000).toISOString(),
						},
					],
				},
				AGENTS,
			),
		).toEqual(new Set());

		// Expiry also clears the hold.
		held.mark("codex", NOW);
		expect(
			held.active(new Date(NOW.getTime() + EXHAUSTED_HOLD_MS + 1)),
		).toEqual(new Set());
	});
});

const AGENTS: RosterAgent[] = [
	{
		id: "claude",
		name: "Claude",
		argv: ["claude"],
		models: [
			{ id: "sonnet", name: "Sonnet", cost: "", strengths: "" },
			{ id: "opus", name: "Opus", cost: "", strengths: "" },
		],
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
			{
				id: "claude-opus-5-5",
				name: "Claude Opus 5.5",
				cost: "",
				strengths: "",
			},
			{ id: "gemini-4-neon", name: "Gemini 4 Neon", cost: "", strengths: "" },
		],
	},
	{
		id: "codex",
		name: "Codex",
		argv: ["codex"],
		models: [
			{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol", cost: "", strengths: "" },
			{ id: "gpt-6-astra", name: "GPT-6 Astra", cost: "", strengths: "" },
		],
	},
	{
		id: "kimi",
		name: "Kimi",
		argv: ["kimi"],
		models: [
			{ id: "kimi-code/k3.1-pro", name: "K3.1 Pro", cost: "", strengths: "" },
		],
	},
];

function makeContext(overrides: Partial<DecideContext> = {}): DecideContext {
	return {
		rules: DEFAULT_RULES,
		agents: AGENTS,
		runnable: AGENTS.map((each) => each.id),
		limits: {},
		offered: {},
		now: NOW,
		...overrides,
	};
}
