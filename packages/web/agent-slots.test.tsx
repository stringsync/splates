import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ConversationState } from "@splates/server/conversations";
import type { SlotsSnapshot } from "@splates/server/slots";
import { AgentSettings, matchesAgentSettings } from "./agent-settings";
import { SlotBoostStrip, SlotPill } from "./agent-slots";
import type { MachineStatus } from "./api";
import { SlotEventLine } from "./event-lines";
import { OpenSettingsContext } from "./settings-open";
import { act, cleanup, fireEvent, render, waitFor } from "./testing";
import { ThreadHeader } from "./thread-header";

describe("Agent slots UI", () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		globalThis.fetch = originalFetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.fetch = originalFetch;
	});

	it("renders SlotPill and opens the desktop popover to step base limit and boost +4", async () => {
		const calls: { url: string; method: string; body?: string }[] = [];
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			const body = typeof init?.body === "string" ? init.body : undefined;
			calls.push({ url, method, body });
			if (url.endsWith("/api/slots") && method === "PATCH") {
				return Response.json(snapshot({ baseLimit: 9, effectiveLimit: 9 }));
			}
			if (url.endsWith("/api/slots/boost")) {
				return Response.json(
					snapshot({ active: 8, baseLimit: 8, effectiveLimit: 12, boost: 4 }),
				);
			}
			return Response.json(snapshot());
		}) as typeof fetch;

		const view = render(
			<SlotPill
				machine={machineWith(
					snapshot({
						active: 8,
						waiting: 14,
						nudge: { suggestedLimit: 12, cpu: 0.34, memory: 0.58 },
					}),
				)}
			/>,
		);

		const pill = view.getByRole("button", { name: /Agent slots: 8 of 8/ });
		expect(pill.textContent).toContain("8/8");
		await act(async () => fireEvent.click(pill));

		expect(await waitFor(() => view.getByText("Base limit"))).toBeTruthy();
		expect(view.getByText("Headroom available")).toBeTruthy();

		await act(async () =>
			fireEvent.click(
				view.getByRole("button", { name: "Increase base slot limit" }),
			),
		);
		expect(
			calls.some(
				(call) =>
					call.url.endsWith("/api/slots") &&
					call.method === "PATCH" &&
					call.body === JSON.stringify({ baseLimit: 9 }),
			),
		).toBe(true);

		await act(async () =>
			fireEvent.click(
				view.getByRole("button", {
					name: "Boost to 12 until queue drains",
				}),
			),
		);
		expect(
			calls.some(
				(call) =>
					call.url.endsWith("/api/slots/boost") && call.method === "POST",
			),
		).toBe(true);
	});

	it("renders SlotBoostStrip for headroom nudge and active boost", async () => {
		const calls: string[] = [];
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = String(input);
			calls.push(`${init?.method ?? "GET"} ${url}`);
			return Response.json(snapshot());
		}) as typeof fetch;

		const nudgeView = render(
			<SlotBoostStrip
				slots={snapshot({
					active: 8,
					waiting: 14,
					nudge: { suggestedLimit: 12, cpu: 0.34, memory: 0.58 },
				})}
			/>,
		);
		expect(nudgeView.container.textContent).toContain("14 waiting");
		expect(nudgeView.container.textContent).toContain("34% CPU");
		await act(async () =>
			fireEvent.click(nudgeView.getByRole("button", { name: "Dismiss" })),
		);
		expect(calls).toContain("POST /api/slots/dismiss");

		nudgeView.unmount();

		const boostedView = render(
			<SlotBoostStrip
				slots={snapshot({
					active: 11,
					baseLimit: 8,
					effectiveLimit: 12,
					boost: 4,
				})}
			/>,
		);
		expect(boostedView.container.textContent).toContain("Boosted to 12 slots");
		await act(async () =>
			fireEvent.click(boostedView.getByRole("button", { name: "Revert to 8" })),
		);
		expect(calls).toContain("POST /api/slots/revert");
	});

	it("renders the This Mac slot section with inline boost footer in Settings → Agents", async () => {
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/api/slots")) {
				return Response.json(
					snapshot({
						active: 11,
						baseLimit: 8,
						effectiveLimit: 12,
						boost: 4,
					}),
				);
			}
			return Response.json({
				level: "safe",
				perConversationCap: 5,
				quotaReserve: 0.05,
				chainBudget: 5_000_000,
			});
		}) as typeof fetch;

		const view = render(<AgentSettings project="mono" />);
		expect(
			await waitFor(() => view.getByText("This Mac · all projects")),
		).toBeTruthy();
		expect(view.getByText("Base slot limit")).toBeTruthy();
		expect(view.getByText("Boosted to 12")).toBeTruthy();
		expect(view.getByRole("button", { name: "Revert to 8" })).toBeTruthy();
		expect(matchesAgentSettings("Agents", "slot limit")).toBe(true);
	});

	it("renders acquired, over-limit re-acquired, and freed slot event lines with clickable chips", async () => {
		const opened: (string | undefined)[] = [];
		const view = render(
			<OpenSettingsContext value={(category) => opened.push(category)}>
				<SlotEventLine
					event={{
						kind: "slot-acquired",
						active: 3,
						limit: 8,
						reengaged: false,
						at: "2026-12-01T10:00:00.000Z",
					}}
				/>
				<SlotEventLine
					event={{
						kind: "slot-acquired",
						active: 9,
						limit: 8,
						reengaged: true,
						at: "2026-12-01T10:05:00.000Z",
					}}
				/>
				<SlotEventLine
					event={{
						kind: "slot-freed",
						reason: "merged",
						active: 8,
						limit: 8,
						at: "2026-12-01T10:10:00.000Z",
					}}
				/>
			</OpenSettingsContext>,
		);

		expect(view.container.textContent).toContain("Acquired slot");
		expect(view.container.textContent).toContain("3/8");
		expect(view.container.textContent).toContain("Re-acquired slot");
		expect(view.container.textContent).toContain("9/8 · over limit");
		expect(view.container.textContent).toContain("Freed slot · merged");

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /9\/8 · over limit/ })),
		);
		expect(opened).toEqual(["Agents"]);
	});

	it("shows the Re-engaged pill in ThreadHeader only when reengaged is set", async () => {
		globalThis.fetch = (async () =>
			Response.json(
				machineWith(snapshot({ active: 9, baseLimit: 8, effectiveLimit: 8 })),
			)) as unknown as typeof fetch;

		const view = render(
			<ThreadHeader
				conversation={conversation({
					reengaged: { at: "2026-12-01T10:05:00.000Z", over: true },
					slots: [
						{
							kind: "slot-acquired",
							active: 9,
							limit: 8,
							reengaged: true,
							at: "2026-12-01T10:05:00.000Z",
						},
					],
				})}
				refused={() => {}}
				widgets={{ open: false, toggle: () => {} }}
				onNew={() => {}}
				onBack={null}
			/>,
		);

		const pill = await waitFor(() =>
			view.container.querySelector('[data-slot="reengaged-pill"]'),
		);
		expect(pill?.textContent).toContain("Re-engaged · 9/8");
		expect(pill?.getAttribute("data-over")).toBe("true");
	});
});

function snapshot(over: Partial<SlotsSnapshot> = {}): SlotsSnapshot {
	return {
		active: 6,
		baseLimit: 8,
		effectiveLimit: 8,
		boost: 0,
		waiting: 0,
		nudge: null,
		...over,
	};
}

function machineWith(slots: SlotsSnapshot): MachineStatus {
	return {
		kind: "Mac",
		cpu: 0.34,
		memory: 0.58,
		load: 3.1,
		cores: 16,
		temperature: 52,
		splates: { cpu: 0.24, memory: 0.12, bytes: 6.2 * 2 ** 30 },
		queue: [],
		slots,
	};
}

function conversation(
	over: Partial<ConversationState> = {},
): ConversationState {
	return {
		id: "c1",
		agent: "claude",
		name: "fix-auth-retry",
		task: "fix-auth-retry",
		base: "main",
		lastTask: null,
		caller: null,
		cwd: "/tmp/repo",
		createdAt: "2026-12-01T10:00:00.000Z",
		status: "idle",
		archived: false,
		pinned: false,
		unread: false,
		read: 0,
		visitedAt: null,
		parent: null,
		messages: [],
		events: [],
		signals: [],
		probes: [],
		evals: [],
		background: [],
		artifacts: [],
		settings: [],
		limits: [],
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			thought: 0,
			cost: 0,
		},
		ask: null,
		error: null,
		steers: false,
		sees: false,
		queue: null,
		heldForTask: null,
		queuedTask: null,
		checkpoint: null,
		reminder: null,
		autoPick: null,
		...over,
	} as ConversationState;
}
