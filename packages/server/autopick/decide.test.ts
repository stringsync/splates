import { describe, expect, it } from "bun:test";
import type { Setting } from "../conversations";
import { DEFAULT_AGENTS } from "../models";
import type { Classification } from "./classify";
import { decide } from "./decide";
import { DEFAULT_RULES } from "./defaults";
import type { AutopickRules } from "./rules";
import { routedTo, withCell } from "./testing";

describe("decide", () => {
	const gemini4 = ["neon", "hydrogen", "argon"].map(
		(name) => `gemini-4-${name}`,
	);
	const offerings = (ids: string[]): Setting[] => [
		{
			id: "model",
			name: "Model",
			type: "select",
			category: "model",
			current: ids[0] ?? "",
			options: ids.map((value) => ({ value, name: value, description: null })),
		},
	];

	it.each(gemini4)("selects offered Antigravity model %s", (model) => {
		const rules = routedTo([{ agent: "antigravity", model, effort: "low" }]);
		const offered = { antigravity: [...offerings([model]), THOUGHT_LEVEL] };
		expect(
			decide({ ...BASE, rules, offered, classification: DESIGN }).pick,
		).toEqual({ agent: "antigravity", model, effort: "low" });
	});

	it("passes over Gemini 4 for Flash on a personal account", () => {
		const rules = routedTo(
			[...gemini4, "gemini-3.8-flash"].map((model) => ({
				agent: "antigravity",
				model,
			})),
		);
		const offered = { antigravity: offerings(["gemini-3.8-flash"]) };
		const result = decide({ ...BASE, rules, offered, classification: DESIGN });
		expect(result.pick).toEqual({
			agent: "antigravity",
			model: "gemini-3.8-flash",
		});
		expect(result.reasons).toEqual(
			expect.arrayContaining(
				gemini4.map(
					(model) =>
						`passed over Antigravity: model '${model}' is not offered by this account`,
				),
			),
		);
	});

	it("uses an agent default when every explicit model is unavailable", () => {
		const rules = routedTo([
			{ agent: "antigravity", model: "gemini-4-neon", effort: "high" },
		]);
		const offered = { antigravity: offerings([]) };
		expect(
			decide({
				...BASE,
				rules,
				offered,
				runnable: ["antigravity"],
				classification: DESIGN,
			}).pick,
		).toEqual({ agent: "antigravity" });
	});

	it.each(["uncached", "no selector"])(
		"keeps model picks with %s offerings",
		(state) => {
			const rules = routedTo([
				{ agent: "antigravity", model: "gemini-4-neon" },
			]);
			const offered: Record<string, Setting[]> =
				state === "uncached" ? {} : { antigravity: [THOUGHT_LEVEL] };
			expect(
				decide({ ...BASE, rules, offered, classification: DESIGN }).pick,
			).toEqual({
				agent: "antigravity",
				model: "gemini-4-neon",
			});
		},
	);

	it("takes the lineup of the likeliest kind and depth, saying why", () => {
		expect(decide({ ...BASE, classification: SHALLOW })).toEqual({
			pick: { agent: "claude", model: "sonnet", effort: "low" },
			lineup: "quick",
			kind: "bugfix",
			depth: "shallow",
			reasons: [
				"Sonnet 5.5, low effort",
				"judged: Bugfix 72%, Shallow 64%",
				"route: Bugfix · Shallow → Quick",
			],
		});
	});

	it("routes deep design work to Opus", () => {
		expect(decide({ ...BASE, classification: DESIGN })).toMatchObject({
			pick: { agent: "claude", model: "opus", effort: "high" },
			lineup: "careful",
			kind: "design",
			depth: "deep",
		});
	});

	it("starts a deep bugfix on Opus", () => {
		const bugfix: Classification = {
			kinds: { bugfix: 0.9, design: 0.1, open: 0.1, devops: 0.1 },
			depth: { shallow: 0.05, moderate: 0.1, deep: 0.85 },
		};
		expect(decide({ ...BASE, classification: bugfix })).toMatchObject({
			pick: { agent: "claude", model: "opus", effort: "high" },
			lineup: "careful",
			kind: "bugfix",
			depth: "deep",
		});
	});

	it("takes a task for an unsure kind when the judge is not sure enough", () => {
		const unsure: Classification = {
			kinds: {
				bugfix: 0.3,
				design: 0.4,
				open: 0.1,
				devops: 0.1,
			},
			depth: { shallow: 0.1, moderate: 0.2, deep: 0.8 },
		};
		expect(decide({ ...BASE, classification: unsure })).toMatchObject({
			pick: { agent: "kimi", model: "kimi-code/k3.1-pro", effort: "max" },
			lineup: "hardest",
			kind: null,
			depth: "deep",
			reasons: [
				"K3.1 Pro, max effort",
				"judged: unsure (Design 40%), Deep 80%",
				"route: Unsure · Deep → Hardest",
			],
		});
	});

	it("follows the person's threshold", () => {
		const strict: AutopickRules = { ...DEFAULT_RULES, threshold: 0.75 };
		expect(
			decide({ ...BASE, rules: strict, classification: SHALLOW }),
		).toMatchObject({ lineup: "standard", kind: null, depth: null });
	});

	it("takes only its own cell's lineup, not a neighbor's", () => {
		const rules = withCell(
			withCell(routedTo([{ agent: "claude" }]), "unsure", "shallow", "Near", [
				{ agent: "kimi" },
			]),
			"bugfix",
			"shallow",
			"Mine",
			[{ agent: "codex" }],
		);
		expect(decide({ ...BASE, rules, classification: SHALLOW })).toMatchObject({
			pick: { agent: "codex" },
			lineup: "mine",
			reasons: [
				"Codex on its default model",
				expect.any(String),
				"route: Bugfix · Shallow → Mine",
			],
		});
	});

	it("passes over an agent nearly out of plan for the next pick", () => {
		const limits = {
			claude: [
				{ window: "five_hour", used: 0.96, resets: LATER, at: null },
				{ window: "seven_day", used: 0.99, resets: EARLIER, at: null },
			],
		};
		expect(decide({ ...NO_AGY, limits, classification: DESIGN })).toMatchObject(
			{
				pick: { agent: "kimi", model: "kimi-code/k3.1-pro", effort: "high" },
				reasons: [
					"K3.1 Pro, high effort",
					expect.any(String),
					expect.any(String),
					"passed over Claude: 96% of five_hour used",
				],
			},
		);
	});

	it.each(["five_hour", "seven_day", "month"])(
		"passes over Kimi when its %s plan window is spent",
		(window) => {
			const rules = routedTo([
				{ agent: "kimi", model: "kimi-code/k3.1-pro", effort: "high" },
				{ agent: "claude", model: "opus", effort: "high" },
			]);
			const limits = {
				kimi: [{ window, used: 0.96, resets: LATER, at: null }],
			};
			expect(
				decide({ ...BASE, rules, limits, classification: DESIGN }),
			).toMatchObject({
				pick: { agent: "claude", model: "opus", effort: "high" },
				reasons: [
					"Opus 5.5, high effort",
					expect.any(String),
					expect.any(String),
					`passed over Kimi: 96% of ${window} used`,
				],
			});
		},
	);

	it("passes over an OpenCode model whose Go cap was refused, not its other models", () => {
		const opencode = {
			id: "opencode",
			name: "OpenCode",
			argv: ["opencode", "acp"],
			models: ["a", "b"].map((id) => ({
				id,
				name: id,
				strengths: "",
				cost: "unknown",
			})),
		};
		const rules = routedTo([
			{ agent: "opencode", model: "a" },
			{ agent: "opencode", model: "b" },
		]);
		const limits = {
			opencode: [{ window: "cap:a", used: 1, resets: LATER, at: null }],
		};
		expect(
			decide({
				...BASE,
				agents: [opencode],
				runnable: ["opencode"],
				rules,
				limits,
				classification: DESIGN,
			}).pick,
		).toEqual({ agent: "opencode", model: "b" });
	});

	it("keeps an agent whose spent window has already reset", () => {
		const limits = {
			claude: [{ window: "five_hour", used: 0.99, resets: EARLIER, at: null }],
		};
		expect(decide({ ...BASE, limits, classification: DESIGN }).pick).toEqual({
			agent: "claude",
			model: "opus",
			effort: "high",
		});
	});

	it("takes the least used pick when every one is spent", () => {
		const limits = {
			claude: [{ window: "five_hour", used: 0.98, resets: LATER, at: null }],
			codex: [{ window: "primary", used: 0.96, resets: LATER, at: null }],
			kimi: [{ window: "month", used: 0.97, resets: LATER, at: null }],
		};
		expect(decide({ ...NO_AGY, limits, classification: DESIGN })).toMatchObject(
			{
				pick: { agent: "codex", model: "gpt-6-astra" },
				reasons: [
					"6 Astra, high effort",
					expect.any(String),
					expect.any(String),
					"every pick is past 95% of a plan, so the least used: Codex, 96% of primary used",
				],
			},
		);
	});

	it("passes over a pick whose agent uses a window faster than it goes by", () => {
		// Two of five hours gone, so 40% of the window: 60% used is ahead.
		const limits = {
			claude: [{ window: "five_hour", used: 0.6, resets: LATER, at: null }],
		};
		expect(decide({ ...NO_AGY, limits, classification: DESIGN })).toMatchObject(
			{
				pick: { agent: "kimi", model: "kimi-code/k3.1-pro", effort: "high" },
				reasons: [
					"K3.1 Pro, high effort",
					expect.any(String),
					expect.any(String),
					"passed over Claude: 60% of five_hour used, 40% of it gone",
				],
			},
		);
	});

	it("checks Antigravity pressure and pace against only the picked model's quota group", () => {
		const rules = routedTo([
			{ agent: "antigravity", model: "gemini-4-neon" },
			{ agent: "claude", model: "opus", effort: "high" },
		]);
		// Exhausted Claude/GPT group does not block a Gemini pick.
		expect(
			decide({
				...BASE,
				rules,
				limits: {
					antigravity: [
						{
							window: "Gemini Models · Five Hour",
							used: 0.1,
							resets: LATER,
							at: NOW.toISOString(),
						},
						{
							window: "Gemini Models · Weekly",
							used: 0.1,
							resets: IN_SIX_DAYS,
							at: NOW.toISOString(),
						},
						{
							window: "Claude and GPT models · Five Hour",
							used: 0.99,
							resets: LATER,
							at: NOW.toISOString(),
						},
					],
				},
				classification: DESIGN,
			}).pick,
		).toEqual({ agent: "antigravity", model: "gemini-4-neon" });

		// Two of five hours gone (40%): 60% of Gemini Models · Five Hour is ahead of pace.
		expect(
			decide({
				...BASE,
				rules,
				limits: {
					antigravity: [
						{
							window: "Gemini Models · Five Hour",
							used: 0.6,
							resets: LATER,
							at: NOW.toISOString(),
						},
					],
				},
				classification: DESIGN,
			}),
		).toMatchObject({
			pick: { agent: "claude", model: "opus", effort: "high" },
			reasons: [
				"Opus 5.5, high effort",
				expect.any(String),
				expect.any(String),
				"passed over Antigravity: 60% of Gemini Models · Five Hour used, 40% of it gone",
			],
		});

		// One of seven days gone (~14%): 50% of Gemini Models · Weekly is ahead of pace.
		expect(
			decide({
				...BASE,
				rules,
				limits: {
					antigravity: [
						{
							window: "Gemini Models · Weekly",
							used: 0.5,
							resets: IN_SIX_DAYS,
							at: NOW.toISOString(),
						},
					],
				},
				classification: DESIGN,
			}).pick,
		).toEqual({ agent: "claude", model: "opus", effort: "high" });
	});

	it("keeps a pick within its slack of pace", () => {
		const limits = {
			claude: [{ window: "five_hour", used: 0.45, resets: LATER, at: null }],
		};
		expect(decide({ ...BASE, limits, classification: DESIGN }).pick).toEqual({
			agent: "claude",
			model: "opus",
			effort: "high",
		});
	});

	it("judges pace by when the use was read", () => {
		// Read at the window's start, 30% used is far ahead, though 40% of it is gone now.
		const limits = {
			claude: [
				{ window: "five_hour", used: 0.3, resets: LATER, at: WINDOW_START },
			],
		};
		expect(
			decide({ ...NO_AGY, limits, classification: DESIGN }).pick.agent,
		).toBe("kimi");
	});

	it("judges a week's window and a window named in minutes", () => {
		const week = {
			claude: [
				{ window: "seven_day_opus", used: 0.5, resets: IN_SIX_DAYS, at: null },
			],
		};
		expect(
			decide({ ...NO_AGY, limits: week, classification: DESIGN }).pick.agent,
		).toBe("kimi");
		const minutes = {
			claude: [{ window: "300_minutes", used: 0.6, resets: LATER, at: null }],
		};
		expect(
			decide({ ...NO_AGY, limits: minutes, classification: SHALLOW }).pick
				.agent,
		).toBe("codex");
	});

	it("does not judge the pace of a window whose length its name does not give", () => {
		const limits = {
			claude: [{ window: "primary", used: 0.9, resets: LATER, at: null }],
		};
		expect(decide({ ...BASE, limits, classification: DESIGN }).pick.agent).toBe(
			"claude",
		);
	});

	it("takes the first pick with plan left when every one is ahead of pace", () => {
		const limits = {
			claude: [{ window: "five_hour", used: 0.6, resets: LATER, at: null }],
			codex: [{ window: "five_hour", used: 0.7, resets: LATER, at: null }],
			kimi: [{ window: "five_hour", used: 0.8, resets: LATER, at: null }],
		};
		expect(decide({ ...NO_AGY, limits, classification: DESIGN })).toMatchObject(
			{
				pick: { agent: "claude", model: "opus" },
				reasons: [
					"Opus 5.5, high effort",
					expect.any(String),
					expect.any(String),
					"every pick with plan left is ahead of pace, so the first: Claude, 60% of five_hour used, 40% of it gone",
				],
			},
		);
	});

	it("follows the person's pace", () => {
		const limits = {
			claude: [{ window: "five_hour", used: 0.6, resets: LATER, at: null }],
		};
		const off: AutopickRules = {
			...NO_AGY.rules,
			pace: { on: false, slack: 0.1, spent: 0.95 },
		};
		expect(
			decide({ ...NO_AGY, rules: off, limits, classification: DESIGN }).pick
				.agent,
		).toBe("claude");
		const loose: AutopickRules = {
			...NO_AGY.rules,
			pace: { on: true, slack: 0.25, spent: 0.95 },
		};
		expect(
			decide({ ...NO_AGY, rules: loose, limits, classification: DESIGN }).pick
				.agent,
		).toBe("claude");
		const capped: AutopickRules = {
			...NO_AGY.rules,
			pace: { on: false, slack: 0.1, spent: 0.5 },
		};
		expect(
			decide({ ...NO_AGY, rules: capped, limits, classification: DESIGN }),
		).toMatchObject({
			pick: { agent: "kimi" },
			reasons: expect.arrayContaining([
				"passed over Claude: 60% of five_hour used",
			]),
		});
	});

	it("paces a mapping that names no pace as the defaults do", () => {
		const { pace: _, ...without } = NO_AGY.rules;
		const limits = {
			claude: [{ window: "five_hour", used: 0.6, resets: LATER, at: null }],
		};
		expect(
			decide({ ...NO_AGY, rules: without, limits, classification: DESIGN }).pick
				.agent,
		).toBe("kimi");
	});

	it("passes over a pick whose agent is not on the roster", () => {
		const rules = routedTo([
			{ agent: "ghost" },
			{ agent: "claude", model: "Sonnet 5.5" },
		]);
		expect(decide({ ...BASE, rules, classification: DESIGN })).toMatchObject({
			pick: { agent: "claude", model: "sonnet" },
			reasons: [
				"Sonnet 5.5",
				expect.any(String),
				"route: Design · Deep → All",
				"passed over ghost: not on the roster",
			],
		});
	});

	it("passes over a pick whose agent splates can't run here", () => {
		expect(
			decide({ ...NO_AGY, runnable: ["codex"], classification: DESIGN }),
		).toMatchObject({
			pick: { agent: "codex", model: "gpt-6-astra" },
			reasons: [
				expect.any(String),
				expect.any(String),
				"route: Design · Deep → Careful",
				"passed over Claude: can't run here",
				"passed over Kimi: can't run here",
			],
		});
	});

	it("passes over a pick that can't see the task's images, by what models.dev lists or the agent said", () => {
		const blind = {
			"anthropic/claude-opus-5-5": { ...PRICE, inputs: ["text"] },
		};
		expect(
			decide({
				...BASE,
				images: true,
				catalog: blind,
				classification: DESIGN,
			}),
		).toMatchObject({
			pick: { agent: "kimi", model: "kimi-code/k3.1-pro" },
			reasons: expect.arrayContaining([
				"passed over Claude: can't see images",
				"Kimi stays a pick: image support unknown",
			]),
		});
		expect(
			decide({
				...BASE,
				images: true,
				sights: { claude: true, codex: false },
				classification: DESIGN,
			}),
		).toMatchObject({
			pick: { agent: "claude", model: "opus" },
			reasons: expect.arrayContaining([
				"Claude stays a pick: image support unknown",
				"passed over Codex: can't see images",
			]),
		});
	});

	it("takes the lineup's first pick when none of its picks can see the images", () => {
		expect(
			decide({
				...NO_AGY,
				images: true,
				sights: { claude: false, codex: false, kimi: false },
				classification: DESIGN,
			}),
		).toMatchObject({
			pick: { agent: "claude", model: "opus" },
			reasons: expect.arrayContaining([
				"none of Careful's picks can see images, so the first: Claude",
			]),
		});
	});

	it("filters nothing without an image", () => {
		expect(
			decide({
				...BASE,
				sights: { claude: false },
				classification: DESIGN,
			}),
		).toMatchObject({ pick: { agent: "claude", model: "opus" } });
	});

	it("falls back on the first roster agent that runs when no pick of the lineup does", () => {
		const rules = routedTo([{ agent: "claude" }]);
		expect(
			decide({ ...BASE, rules, runnable: ["codex"], classification: DESIGN }),
		).toMatchObject({
			pick: { agent: "codex" },
			reasons: expect.arrayContaining([
				"passed over Claude: can't run here",
				"no pick of All can run here, so Codex on its default",
			]),
		});
	});

	it("drops an effort the agent does not offer, keeping the pick", () => {
		const offered = { claude: [THOUGHT_LEVEL] };
		expect(decide({ ...BASE, offered, classification: DESIGN })).toMatchObject({
			pick: { agent: "claude", model: "opus" },
			reasons: [
				"Opus 5.5",
				expect.any(String),
				expect.any(String),
				"Claude offers no high thinking, so its own",
			],
		});
		expect(decide({ ...BASE, offered, classification: SHALLOW }).pick).toEqual({
			agent: "claude",
			model: "sonnet",
			effort: "low",
		});
	});

	it("falls back to Codex for shallow work when Claude's plan is spent", () => {
		const limits = {
			claude: [{ window: "five_hour", used: 0.97, resets: LATER, at: null }],
		};
		expect(decide({ ...NO_AGY, limits, classification: SHALLOW }).pick).toEqual(
			{
				agent: "codex",
				model: "gpt-6.1-sol",
				effort: "low",
			},
		);
	});

	it("falls back to Kimi for deep work alone when Claude and Codex are spent", () => {
		const limits = {
			claude: [{ window: "five_hour", used: 0.98, resets: LATER, at: null }],
			codex: [{ window: "five_hour", used: 0.97, resets: LATER, at: null }],
		};
		expect(
			decide({ ...NO_AGY, limits, classification: SHALLOW }).pick.agent,
		).not.toBe("kimi");
		expect(decide({ ...NO_AGY, limits, classification: DESIGN }).pick).toEqual({
			agent: "kimi",
			model: "kimi-code/k3.1-pro",
			effort: "high",
		});
	});

	it("never gives devops work to Codex, at any depth", () => {
		const shallow = decide({
			...NO_AGY,
			classification: {
				kinds: { bugfix: 0.1, design: 0.1, open: 0.1, devops: 0.9 },
				depth: { shallow: 0.9, moderate: 0.05, deep: 0.05 },
			},
		});
		expect(shallow).toMatchObject({ kind: "devops", lineup: "infra" });
		expect(DEFAULT_RULES.routes.devops).toEqual({
			unsure: "infra",
			shallow: "infra",
			moderate: "infra",
			deep: "infra",
		});
		expect(
			DEFAULT_RULES.lineups.find((each) => each.id === "infra"),
		).toMatchObject({
			picks: [
				{ agent: "claude", model: "sonnet", effort: "medium" },
				{ agent: "antigravity", model: "claude-sonnet-5-5", effort: "medium" },
				{ agent: "kimi", model: "kimi-code/k3.1-pro", effort: "high" },
			],
		});
	});

	it("never picks K3.1 Pro highspeed by default", () => {
		const models = DEFAULT_RULES.lineups.flatMap((each) =>
			each.picks.map((pick) => pick.model),
		);
		expect(models).not.toContain("kimi-code/k3.1-pro-highspeed");
	});

	describe("expiring weekly and monthly quota burn-down", () => {
		// 12 hours left on a 7-day window (~7.1% remaining, inside 15% lead).
		const IN_12_HOURS = "2026-10-20T00:00:00Z";
		// 3 days left on a 30-day window (10% remaining, inside 15% lead).
		const IN_THREE_DAYS = "2026-10-22T12:00:00Z";
		// 2 days left on a 7-day window (~28.6% remaining, outside 15% lead).
		const IN_TWO_DAYS = "2026-10-21T12:00:00Z";

		it.each([
			["seven_day", IN_12_HOURS],
			["seven_day_opus", IN_12_HOURS],
			["10080_minutes", IN_12_HOURS],
			["month", IN_THREE_DAYS],
			["monthly", IN_THREE_DAYS],
			["43200_minutes", IN_THREE_DAYS],
		])(
			"bypasses 5-hour burst pacing when %s is inside the expiring lead window",
			(window, resets) => {
				const limits = {
					claude: [
						{ window: "five_hour", used: 0.6, resets: LATER, at: null },
						{ window, used: 0.7, resets, at: null },
					],
				};
				const result = decide({ ...NO_AGY, limits, classification: DESIGN });
				expect(result.pick).toEqual({
					agent: "claude",
					model: "opus",
					effort: "high",
				});
				expect(result.reasons).toContainEqual(
					expect.stringMatching(
						new RegExp(`^expiring quota: ${window} at 70% before reset`),
					),
				);
			},
		);

		it("never triggers burn-down for short windows, missing resets, or windows outside the lead share", () => {
			// Short 5-hour window 10 minutes before reset does not qualify.
			expect(
				decide({
					...NO_AGY,
					limits: {
						claude: [
							{
								window: "five_hour",
								used: 0.92,
								resets: "2026-10-19T12:10:00Z",
								at: null,
							},
						],
					},
					rules: {
						...NO_AGY.rules,
						pace: { on: false, slack: 0.1, spent: 0.8 },
						expiring: { on: true, lead: 0.15, spent: 0.95 },
					},
					classification: DESIGN,
				}).pick.agent,
			).toBe("kimi");

			// Daily window 1 hour before reset does not qualify.
			expect(
				decide({
					...NO_AGY,
					limits: {
						claude: [
							{ window: "five_hour", used: 0.6, resets: LATER, at: null },
							{
								window: "daily",
								used: 0.5,
								resets: "2026-10-19T13:00:00Z",
								at: null,
							},
						],
					},
					classification: DESIGN,
				}).pick.agent,
			).toBe("kimi");

			// Weekly window outside 15% lead (2 days left) does not qualify.
			expect(
				decide({
					...NO_AGY,
					limits: {
						claude: [
							{ window: "five_hour", used: 0.6, resets: LATER, at: null },
							{ window: "seven_day", used: 0.7, resets: IN_TWO_DAYS, at: null },
						],
					},
					classification: DESIGN,
				}).pick.agent,
			).toBe("kimi");

			// Weekly window without a reset timestamp does not qualify.
			expect(
				decide({
					...NO_AGY,
					limits: {
						claude: [
							{ window: "five_hour", used: 0.6, resets: LATER, at: null },
							{ window: "seven_day", used: 0.7, resets: null, at: null },
						],
					},
					classification: DESIGN,
				}).pick.agent,
			).toBe("kimi");
		});

		it("keeps lineup order immutable: #1 available stays chosen when #2 expires, and unavailable #1 falls through to expiring #2", () => {
			const rules: AutopickRules = {
				...routedTo([
					{ agent: "claude", model: "opus", effort: "high" },
					{ agent: "kimi", model: "kimi-code/k3.1-pro", effort: "medium" },
					{ agent: "codex", model: "gpt-6-astra", effort: "low" },
				]),
				pace: { on: true, slack: 0.1, spent: 0.8 },
				expiring: { on: true, lead: 0.15, spent: 0.95 },
			};
			// #1 Claude is available; #2 Kimi is expiring -> #1 stays chosen unchanged.
			expect(
				decide({
					...BASE,
					rules,
					limits: {
						claude: [
							{ window: "five_hour", used: 0.2, resets: LATER, at: null },
						],
						kimi: [
							{ window: "month", used: 0.85, resets: IN_THREE_DAYS, at: null },
						],
					},
					classification: DESIGN,
				}).pick,
			).toEqual({ agent: "claude", model: "opus", effort: "high" });

			// #1 Claude is past normal cap; #2 Kimi is expiring at 88% (> 80% normal cap, < 95% expiring cap) and ahead of 5h pace -> #2 wins with its exact model & effort.
			const fellThrough = decide({
				...BASE,
				rules,
				limits: {
					claude: [
						{ window: "five_hour", used: 0.85, resets: LATER, at: null },
					],
					kimi: [
						{ window: "five_hour", used: 0.6, resets: LATER, at: null },
						{ window: "month", used: 0.88, resets: IN_THREE_DAYS, at: null },
					],
				},
				classification: DESIGN,
			});
			expect(fellThrough.pick).toEqual({
				agent: "kimi",
				model: "kimi-code/k3.1-pro",
				effort: "medium",
			});
			expect(fellThrough.reasons).toContainEqual(
				expect.stringMatching(/^expiring quota: month at 88% before reset/),
			);
		});

		it("applies expiring stopping cap to the expiring window while keeping 5-hour burst windows on the normal cap", () => {
			const rules: AutopickRules = {
				...NO_AGY.rules,
				pace: { on: true, slack: 0.1, spent: 0.8 },
				expiring: { on: true, lead: 0.15, spent: 0.95 },
			};
			// Expiring seven_day at 88% (< 95% expiring cap) with five_hour at 70% (< 80% normal cap) -> Claude stays chosen.
			expect(
				decide({
					...NO_AGY,
					rules,
					limits: {
						claude: [
							{ window: "five_hour", used: 0.7, resets: LATER, at: null },
							{
								window: "seven_day",
								used: 0.88,
								resets: IN_12_HOURS,
								at: null,
							},
						],
					},
					classification: DESIGN,
				}).pick.agent,
			).toBe("claude");

			// Expiring seven_day at 88% (< 95%) but five_hour at 85% (>= 80% normal cap) -> Claude is passed over for Kimi.
			const burstCapped = decide({
				...NO_AGY,
				rules,
				limits: {
					claude: [
						{ window: "five_hour", used: 0.85, resets: LATER, at: null },
						{ window: "seven_day", used: 0.88, resets: IN_12_HOURS, at: null },
					],
				},
				classification: DESIGN,
			});
			expect(burstCapped.pick.agent).toBe("kimi");
			expect(burstCapped.reasons).toContain(
				"passed over Claude: 85% of five_hour used",
			);

			// Expiring seven_day at 96% (>= 95% expiring cap) -> Claude is passed over.
			const expiringCapped = decide({
				...NO_AGY,
				rules,
				limits: {
					claude: [
						{ window: "five_hour", used: 0.3, resets: LATER, at: null },
						{ window: "seven_day", used: 0.96, resets: IN_12_HOURS, at: null },
					],
				},
				classification: DESIGN,
			});
			expect(expiringCapped.pick.agent).toBe("kimi");
			expect(expiringCapped.reasons).toContain(
				"passed over Claude: 96% of seven_day used",
			);
		});

		it("does nothing when expiring burn-down is turned off", () => {
			const rules: AutopickRules = {
				...NO_AGY.rules,
				pace: { on: true, slack: 0.1, spent: 0.8 },
				expiring: { on: false, lead: 0.15, spent: 0.95 },
			};
			expect(
				decide({
					...NO_AGY,
					rules,
					limits: {
						claude: [
							{ window: "five_hour", used: 0.6, resets: LATER, at: null },
							{
								window: "seven_day",
								used: 0.85,
								resets: IN_12_HOURS,
								at: null,
							},
						],
					},
					classification: DESIGN,
				}).pick.agent,
			).toBe("kimi");
		});

		it("scopes Antigravity expiring windows to the picked model's quota group", () => {
			const rules = routedTo([
				{ agent: "antigravity", model: "gemini-4-neon" },
				{ agent: "claude", model: "opus", effort: "high" },
			]);
			// Expiring Claude/GPT weekly window does not lift Gemini's 5h pace check.
			expect(
				decide({
					...BASE,
					rules,
					limits: {
						antigravity: [
							{
								window: "Gemini Models · Five Hour",
								used: 0.6,
								resets: LATER,
								at: NOW.toISOString(),
							},
							{
								window: "Claude and GPT models · Weekly",
								used: 0.5,
								resets: IN_12_HOURS,
								at: NOW.toISOString(),
							},
						],
					},
					classification: DESIGN,
				}).pick.agent,
			).toBe("claude");

			// Expiring Gemini weekly window lifts Gemini's 5h pace check.
			expect(
				decide({
					...BASE,
					rules,
					limits: {
						antigravity: [
							{
								window: "Gemini Models · Five Hour",
								used: 0.6,
								resets: LATER,
								at: NOW.toISOString(),
							},
							{
								window: "Gemini Models · Weekly",
								used: 0.5,
								resets: IN_12_HOURS,
								at: NOW.toISOString(),
							},
						],
					},
					classification: DESIGN,
				}).pick,
			).toEqual({ agent: "antigravity", model: "gemini-4-neon" });
		});
	});
});

const NOW = new Date("2026-10-19T12:00:00Z");
const LATER = "2026-10-19T15:00:00Z";
const EARLIER = "2026-10-19T09:00:00Z";
const WINDOW_START = "2026-10-19T10:00:00Z";
const IN_SIX_DAYS = "2026-10-25T12:00:00Z";

/** A task the judge takes for shallow bugfix work. */
const SHALLOW: Classification = {
	kinds: { bugfix: 0.72, design: 0.1, open: 0.1, devops: 0.1 },
	depth: { shallow: 0.64, moderate: 0.3, deep: 0.05 },
};

/** A design task the judge takes for deep work. */
const DESIGN: Classification = {
	kinds: { bugfix: 0.72, design: 0.9, open: 0.3, devops: 0.1 },
	depth: { shallow: 0.1, moderate: 0.3, deep: 0.8 },
};

const BASE = {
	rules: DEFAULT_RULES,
	agents: DEFAULT_AGENTS,
	runnable: DEFAULT_AGENTS.map((each) => each.id),
	limits: {},
	offered: {},
	now: NOW,
};

/**
 * {@link BASE} with the default lineups' Antigravity picks taken out, so a
 * Claude pick passed over falls to the next agent, not to Claude on Antigravity.
 */
const NO_AGY = {
	...BASE,
	rules: {
		...DEFAULT_RULES,
		lineups: DEFAULT_RULES.lineups.map((lineup) => ({
			...lineup,
			picks: lineup.picks.filter((pick) => pick.agent !== "antigravity"),
		})),
	},
};

const THOUGHT_LEVEL: Setting = {
	id: "effort",
	name: "Effort",
	type: "select",
	category: "thought_level",
	current: "medium",
	options: [
		{ value: "low", name: "Low", description: null },
		{ value: "medium", name: "Medium", description: null },
	],
};

it("records context in reasons without changing the lineup or pick", () => {
	const before = decide({ ...BASE, classification: DESIGN });
	const after = decide({
		...BASE,
		classification: {
			...DESIGN,
			breadth: { spot: 0.1, module: 0.2, system: 0.9 },
			clarity: { settled: 0.1, unresolved: 0.9 },
			stakes: { routine: 0.1, sensitive: 0.9 },
			verification: { automated: 0.1, visual: 0.9 },
		},
	});
	expect(after.pick).toEqual(before.pick);
	expect(after.lineup).toBe(before.lineup);
	expect(after.reasons).toEqual([
		...before.reasons,
		"breadth: One spot 10%, One module 20%, Across modules 90%",
		"clarity: Calls settled 10%, Calls unresolved 90%",
		"stakes: Routine 10%, Sensitive 90%",
		"verification: Automated 10%, Needs eyes 90%",
	]);
});

const PRICE = {
	input: 1,
	output: 1,
	cacheRead: 1,
	cacheWrite: 1,
	tiers: [],
};

it("falls back from Claude to Claude on Antigravity, by Antigravity's Claude quota", () => {
	const everywhere = BASE;
	const claudeSpent = [
		{ window: "five_hour", used: 0.96, resets: LATER, at: null },
	];
	const geminiSpent = [
		{
			window: "Gemini Models · Five Hour",
			used: 0.99,
			resets: LATER,
			at: null,
		},
	];
	expect(
		decide({
			...everywhere,
			limits: { claude: claudeSpent, antigravity: geminiSpent },
			classification: DESIGN,
		}).pick,
	).toEqual({ agent: "antigravity", model: "claude-opus-5-5", effort: "high" });
	expect(
		decide({
			...everywhere,
			limits: {
				claude: claudeSpent,
				antigravity: [
					{
						window: "Claude and GPT models · Five Hour",
						used: 0.99,
						resets: LATER,
						at: null,
					},
				],
			},
			classification: DESIGN,
		}).pick,
	).toEqual({ agent: "kimi", model: "kimi-code/k3.1-pro", effort: "high" });
});
