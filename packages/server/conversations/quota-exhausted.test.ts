import { describe, expect, it } from "bun:test";
import { isQuotaError, quotaExhaustedTurn } from "./quota-exhausted";
import { blank, type ConversationState, type Limit } from "./state";
import { activeQuotaExhausted, isQuotaRefusalReply } from "./testing";

const NOW = new Date("2026-10-19T12:00:00Z");

function makeState(
	overrides: Partial<ConversationState> = {},
): ConversationState {
	return {
		...blank("c1", "claude", "fix-bug", "2026-10-19T11:00:00Z"),
		status: "idle",
		...overrides,
	};
}

describe("isQuotaError", () => {
	it("matches quota and usage-limit failures across providers", () => {
		expect(isQuotaError("You've hit your limit · resets 2pm")).toBe(true);
		expect(isQuotaError("Claude usage limit reached")).toBe(true);
		expect(isQuotaError("Error 429: insufficient_quota")).toBe(true);
		expect(isQuotaError("RESOURCE_EXHAUSTED: quota exceeded")).toBe(true);
		expect(isQuotaError("Out of extra usage")).toBe(true);
		expect(isQuotaError("Your credit balance is too low")).toBe(true);
		expect(isQuotaError("Weekly usage limit reached")).toBe(true);
		expect(isQuotaError("Model quota limit exceeded")).toBe(true);
	});

	it("ignores transient faults, plain rate limits, and disk quota errors", () => {
		expect(isQuotaError("HTTP 503 Service Unavailable")).toBe(false);
		expect(isQuotaError("API overloaded, please retry")).toBe(false);
		expect(isQuotaError("Rate limit exceeded, retry after 5s")).toBe(false);
		expect(isQuotaError("ENOSPC: disk quota exceeded")).toBe(false);
		expect(isQuotaError("Internal error")).toBe(false);
		expect(isQuotaError("")).toBe(false);
	});
});

describe("activeQuotaExhausted", () => {
	it("detects unreset windows at 100% and ignores expired resets", () => {
		const active: Limit[] = [
			{
				window: "five_hour",
				used: 1,
				resets: "2026-10-19T15:00:00Z",
				at: "2026-10-19T11:59:00Z",
			},
		];
		expect(activeQuotaExhausted("claude", "sonnet", active, NOW)).toBe(true);

		const expired: Limit[] = [
			{
				window: "five_hour",
				used: 1,
				resets: "2026-10-19T11:00:00Z",
				at: "2026-10-19T10:59:00Z",
			},
		];
		expect(activeQuotaExhausted("claude", "sonnet", expired, NOW)).toBe(false);
	});

	it("checks only the active Antigravity quota group", () => {
		const limits: Limit[] = [
			{
				window: "Gemini Models · Five Hour",
				used: 1,
				resets: "2026-10-19T15:00:00Z",
				at: "2026-10-19T11:59:00Z",
			},
			{
				window: "Claude and GPT Models · Five Hour",
				used: 0.2,
				resets: "2026-10-19T15:00:00Z",
				at: "2026-10-19T11:59:00Z",
			},
		];
		expect(
			activeQuotaExhausted("antigravity", "gemini-4-neon", limits, NOW),
		).toBe(true);
		expect(
			activeQuotaExhausted("antigravity", "claude-sonnet-5-5", limits, NOW),
		).toBe(false);
	});
});

describe("isQuotaRefusalReply", () => {
	it("recognizes short text-only limit refusal replies and ignores real turns with tools", () => {
		expect(
			isQuotaRefusalReply({
				role: "agent",
				parts: [
					{
						type: "text",
						text: "You've hit your limit · resets 2pm",
						at: null,
					},
				],
				plan: null,
				at: null,
				until: null,
			}),
		).toBe(true);

		expect(
			isQuotaRefusalReply({
				role: "agent",
				parts: [
					{
						type: "tool",
						id: "t1",
						title: "Read",
						status: "completed",
						kind: null,
						command: null,
						target: null,
						output: "",
						edits: [],
						paths: [],
						parent: null,
						at: null,
						until: null,
						flags: [],
						decision: null,
					},
					{ type: "text", text: "You've hit your limit", at: null },
				],
				plan: null,
				at: null,
				until: null,
			}),
		).toBe(false);
	});
});

describe("quotaExhaustedTurn", () => {
	it("triggers on explicit quota error or generic error when limits are at 100%", () => {
		const explicit = makeState({
			status: "idle",
			error: "Usage limit reached",
		});
		expect(quotaExhaustedTurn(explicit, {}, NOW)).toEqual({
			reason: "Usage limit reached",
		});

		const withLimits = makeState({
			status: "failed",
			error: "Internal error",
		});
		const allLimits: Record<string, Limit[]> = {
			claude: [
				{
					window: "five_hour",
					used: 1,
					resets: "2026-10-19T14:00:00Z",
					at: "2026-10-19T11:59:00Z",
				},
			],
		};
		expect(quotaExhaustedTurn(withLimits, allLimits, NOW)).toEqual({
			reason: "Internal error",
		});
	});

	it("does not trigger on clean idle turns even when quota hits 100%", () => {
		const clean = makeState({
			status: "idle",
			error: null,
			messages: [
				{
					role: "agent",
					parts: [{ type: "text", text: "All tests pass.", at: null }],
					plan: null,
					at: null,
					until: null,
				},
			],
		});
		const allLimits: Record<string, Limit[]> = {
			claude: [
				{
					window: "five_hour",
					used: 1,
					resets: "2026-10-19T14:00:00Z",
					at: "2026-10-19T11:59:00Z",
				},
			],
		};
		expect(quotaExhaustedTurn(clean, allLimits, NOW)).toBeNull();
	});

	it("triggers on an idle bare quota refusal reply", () => {
		const refused = makeState({
			status: "idle",
			error: null,
			messages: [
				{
					role: "agent",
					parts: [
						{
							type: "text",
							text: "You've hit your limit · resets 2pm",
							at: null,
						},
					],
					plan: null,
					at: null,
					until: null,
				},
			],
		});
		expect(quotaExhaustedTurn(refused, {}, NOW)).toEqual({
			reason: "You've hit your limit · resets 2pm",
		});
	});
});
