import { describe, expect, it } from "bun:test";
import { reserveHold } from "./reserve";
import type { AutopickRules } from "./rules";

const rules = {
	lineups: [{ id: "a", picks: [{ agent: "claude" }, { agent: "codex" }] }],
} as unknown as AutopickRules;
const now = new Date("2026-11-23T12:00:00Z");
const later = "2026-11-23T15:00:00Z";
const base = {
	reserve: 0.25,
	named: undefined,
	rules,
	runnable: ["claude", "codex"],
	now,
};
const window = (used: number, resets: string | null = later) => ({
	window: "five_hour",
	used,
	resets,
	at: null,
});

describe("reserveHold", () => {
	it("holds when every agent has less than the reserve left", () => {
		const hold = reserveHold({
			...base,
			limits: { claude: [window(0.9)], codex: [window(0.8)] },
		});
		expect(hold?.agents.map((each) => each.agent)).toEqual(["claude", "codex"]);
		expect(hold?.frees).toBe(later);
	});

	it("starts when one agent still has room", () => {
		expect(
			reserveHold({
				...base,
				limits: { claude: [window(0.9)], codex: [window(0.2)] },
			}),
		).toBeNull();
	});

	it("treats an agent with no window as having room, and a reset window as full", () => {
		expect(
			reserveHold({ ...base, limits: { claude: [window(0.9)] } }),
		).toBeNull();
		expect(
			reserveHold({
				...base,
				limits: {
					claude: [window(0.9, "2026-11-23T11:00:00Z")],
					codex: [window(0.9)],
				},
			}),
		).toBeNull();
	});

	it("looks only at the agent a task names", () => {
		expect(
			reserveHold({
				...base,
				named: { agent: "claude" },
				limits: { claude: [window(0.9)], codex: [window(0.1)] },
			})?.agents,
		).toHaveLength(1);
	});

	it("holds nothing with a zero reserve", () => {
		expect(
			reserveHold({ ...base, reserve: 0, limits: { claude: [window(1)] } }),
		).toBeNull();
	});

	it("evaluates Antigravity's Gemini and Claude & GPT quotas independently", () => {
		const agyLimits = [
			{
				window: "Gemini Models · Five Hour",
				used: 0.95,
				resets: later,
				at: null,
			},
			{
				window: "Claude and GPT models · Five Hour",
				used: 0.1,
				resets: later,
				at: null,
			},
		];
		const agyRules = {
			lineups: [
				{
					id: "a",
					picks: [
						{ agent: "antigravity", model: "gemini-4-neon" },
						{ agent: "antigravity", model: "claude-opus-5-5" },
					],
				},
			],
		} as unknown as AutopickRules;

		// Named Claude pick on Antigravity is not held when only Gemini is low.
		expect(
			reserveHold({
				...base,
				named: { agent: "antigravity", model: "claude-opus-5-5" },
				runnable: ["antigravity"],
				limits: { antigravity: agyLimits },
			}),
		).toBeNull();

		// Named Gemini pick on Antigravity is held when Gemini is low.
		expect(
			reserveHold({
				...base,
				named: { agent: "antigravity", model: "gemini-4-neon" },
				runnable: ["antigravity"],
				limits: { antigravity: agyLimits },
			})?.agents,
		).toEqual([
			{
				agent: "antigravity",
				window: "Gemini Models · Five Hour",
				left: expect.closeTo(0.05, 5),
				resets: later,
			},
		]);

		// Auto-pick lineup with both Antigravity quotas starts when Claude & GPT has room.
		expect(
			reserveHold({
				...base,
				rules: agyRules,
				runnable: ["antigravity"],
				limits: { antigravity: agyLimits },
			}),
		).toBeNull();

		// Auto-pick lineup holds only when both Antigravity quotas are below reserve.
		const bothLow = [
			{
				window: "Gemini Models · Five Hour",
				used: 0.95,
				resets: later,
				at: null,
			},
			{
				window: "Claude and GPT models · Five Hour",
				used: 0.9,
				resets: later,
				at: null,
			},
		];
		expect(
			reserveHold({
				...base,
				rules: agyRules,
				runnable: ["antigravity"],
				limits: { antigravity: bothLow },
			})?.agents.map((each) => each.window),
		).toEqual([
			"Gemini Models · Five Hour",
			"Claude and GPT models · Five Hour",
		]);
	});

	it("ignores expiring weekly and monthly windows while still enforcing 5-hour burst reserves", () => {
		const in12Hours = "2026-11-24T00:00:00Z";
		const in3Days = "2026-11-26T12:00:00Z";
		const in5Days = "2026-11-28T12:00:00Z";

		// Expiring seven_day is ignored so Claude has room (five_hour is low).
		expect(
			reserveHold({
				...base,
				limits: {
					claude: [
						{ window: "five_hour", used: 0.2, resets: later, at: null },
						{ window: "seven_day", used: 0.9, resets: in12Hours, at: null },
					],
					codex: [window(0.9)],
				},
			}),
		).toBeNull();

		// Expiring monthly window is ignored too.
		expect(
			reserveHold({
				...base,
				named: { agent: "claude" },
				limits: {
					claude: [{ window: "month", used: 0.9, resets: in3Days, at: null }],
				},
			}),
		).toBeNull();

		// Five-hour burst window still enforces reserve even when seven_day is expiring.
		expect(
			reserveHold({
				...base,
				named: { agent: "claude" },
				limits: {
					claude: [
						{ window: "five_hour", used: 0.9, resets: later, at: null },
						{ window: "seven_day", used: 0.92, resets: in12Hours, at: null },
					],
				},
			})?.agents,
		).toEqual([
			{
				agent: "claude",
				window: "five_hour",
				left: expect.closeTo(0.1, 5),
				resets: later,
			},
		]);

		// Non-expiring seven_day (5 days left, outside 15% lead) still enforces reserve.
		expect(
			reserveHold({
				...base,
				named: { agent: "claude" },
				limits: {
					claude: [
						{ window: "seven_day", used: 0.9, resets: in5Days, at: null },
					],
				},
			})?.agents[0]?.window,
		).toBe("seven_day");

		// Disabled expiring burn-down still enforces reserve on expiring weekly windows.
		expect(
			reserveHold({
				...base,
				rules: {
					...rules,
					expiring: { on: false, lead: 0.15, spent: 0.95 },
				} as AutopickRules,
				named: { agent: "claude" },
				limits: {
					claude: [
						{ window: "seven_day", used: 0.9, resets: in12Hours, at: null },
					],
				},
			})?.agents[0]?.window,
		).toBe("seven_day");
	});
});
