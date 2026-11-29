import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import type { ConversationState } from "@splates/server/conversations";
import type { GovernorEnvelope } from "./api";
import {
	GovernorContext,
	GovernorHoldBadge,
	GovernorQueuedHold,
	GovernorTaskStatus,
	GovernorThreadBar,
} from "./governor-inline";
import { NavigationContext } from "./navigation";
import { act, cleanup, fireEvent, render } from "./testing-library";

describe("governor inline badges and controls", () => {
	const realFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = realFetch;
		cleanup();
	});

	it("renders Held · CPU, Held · memory, and Waiting for benchmark pills", () => {
		const cpu = render(
			<GovernorHoldBadge reason="waits on the governor: CPU 91% is above the 85% target" />,
		);
		expect(cpu.getByText("Held · CPU")).toBeTruthy();
		cleanup();

		const mem = render(
			<GovernorHoldBadge reason="waits on the governor: memory is constrained" />,
		);
		expect(mem.getByText("Held · memory")).toBeTruthy();
		cleanup();

		const bench = render(
			<GovernorHoldBadge reason="waiting for benchmark: vexml render" />,
		);
		expect(bench.getByText("Waiting for benchmark")).toBeTruthy();
	});

	it("renders a held ThreadBar with Start now and a lowered ThreadBar with Why link", async () => {
		const calls: { url: string; body?: unknown }[] = [];
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			calls.push({
				url: String(input),
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
			});
			return Response.json({ admitted: true, state: sampleGovernor() });
		}) as typeof fetch;

		const heldConv = {
			id: "conv-1",
			task: null,
			heldForTask: 4812,
			queue: null,
		} as unknown as ConversationState;

		const view = render(
			<GovernorContext value={sampleGovernor()}>
				<GovernorThreadBar conversation={heldConv} />
			</GovernorContext>,
		);
		expect(view.getByText(/Waiting to start:/)).toBeTruthy();
		await act(async () => {
			fireEvent.click(view.getByRole("button", { name: "Start now" }));
		});
		expect(calls).toContainEqual({
			url: "/api/governor/admit",
			body: { id: "task:mono#4812" },
		});
		cleanup();

		const navigated: string[] = [];
		const loweredConv = {
			id: "conv-2",
			task: "engrave-slurs",
			heldForTask: null,
			queue: null,
		} as unknown as ConversationState;
		const view2 = render(
			<NavigationContext
				value={{
					show: (url) => navigated.push(url),
					go: () => {},
				}}
			>
				<GovernorContext value={sampleGovernor()}>
					<GovernorThreadBar conversation={loweredConv} />
				</GovernorContext>
			</NavigationContext>,
		);
		expect(view2.getByText(/Tools on efficiency cores/)).toBeTruthy();
		await act(async () => {
			fireEvent.click(view2.getByRole("button"));
		});
		expect(navigated.some((url) => url.endsWith("#resources"))).toBe(true);
	});

	it("renders Task background status with Protect for 1h and Protected override with Clear", async () => {
		const calls: { url: string; method: string; body?: unknown }[] = [];
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			calls.push({
				url: String(input),
				method: init?.method ?? "GET",
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
			});
			return Response.json(sampleGovernor());
		}) as typeof fetch;

		const view = render(
			<GovernorContext value={sampleGovernor()}>
				<GovernorTaskStatus task="engrave-slurs" />
			</GovernorContext>,
		);
		expect(view.getByText(/Background ·/)).toBeTruthy();
		await act(async () => {
			fireEvent.click(view.getByRole("button", { name: "Protect for 1h" }));
		});
		expect(calls).toContainEqual({
			url: "/api/governor/overrides",
			method: "POST",
			body: {
				kind: "protect",
				workloadId: "conversation:conv-2",
				label: "engrave-slurs",
				minutes: 60,
			},
		});
		cleanup();

		const protectedGov = sampleGovernor({
			lowered: [],
			overrides: {
				pauseUntil: null,
				workloads: {
					"conversation:conv-2": {
						kind: "protect",
						label: "engrave-slurs",
						until: NOW + 3_600_000,
					},
				},
			},
		});
		const view2 = render(
			<GovernorContext value={protectedGov}>
				<GovernorTaskStatus task="engrave-slurs" />
			</GovernorContext>,
		);
		expect(view2.getByText(/Protected override/)).toBeTruthy();
		await act(async () => {
			fireEvent.click(view2.getByRole("button", { name: "Clear" }));
		});
		expect(calls).toContainEqual({
			url: "/api/governor/overrides?workload=conversation%3Aconv-2",
			method: "DELETE",
			body: undefined,
		});
	});

	it("renders queued task hold banner with Start now", async () => {
		const calls: unknown[] = [];
		globalThis.fetch = (async (
			_input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			calls.push(init?.body ? JSON.parse(String(init.body)) : null);
			return Response.json({ admitted: true, state: sampleGovernor() });
		}) as typeof fetch;

		const view = render(
			<GovernorContext value={sampleGovernor()}>
				<GovernorQueuedHold
					todo={{ id: 4812, subject: "fix-tuplet-beam", takenBy: null }}
				/>
			</GovernorContext>,
		);
		expect(view.getByText(/Waiting to start:/)).toBeTruthy();
		await act(async () => {
			fireEvent.click(view.getByRole("button", { name: "Start now" }));
		});
		expect(calls).toContainEqual({ id: "task:mono#4812" });
	});
});

const NOW = Date.now();

function sampleGovernor(
	overrides: Partial<GovernorEnvelope> = {},
): GovernorEnvelope {
	return {
		mode: "active",
		holdout: null,
		settings: {
			mode: "active",
			flags: {
				admission: true,
				cpuPriority: true,
				memoryControl: true,
				exclusiveBenchmarks: true,
				skipBusyApprovals: false,
			},
			target: 0.85,
			bands: {
				near: { enter: { at: 0.75, for: 30 }, leave: { at: 0.7, for: 60 } },
				over: { enter: { at: 0.85, for: 30 }, leave: { at: 0.78, for: 60 } },
				hot: { enter: { at: 0.95, for: 20 }, leave: { at: 0.88, for: 30 } },
			},
			cooldowns: { priority: 20, start: 30, green: 10, near: 30, memory: 120 },
			starvation: {
				admitAfter: 1200,
				lowerStretch: 600,
				lowerBudget: 900,
				lowerWindow: 1800,
			},
			lockouts: {},
			memory: {
				watchAvailable: 0.2,
				constrainedAvailable: 0.1,
				criticalAvailable: 0.05,
			},
			overrides: { pauseUntil: null, workloads: {} },
		},
		ticks: 100,
		at: NOW,
		cpu: {
			smoothed: 0.91,
			band: "over",
			bandSince: NOW - 40_000,
			overFor: 40_000,
		},
		memory: {
			state: "normal",
			since: null,
			why: null,
			draining: false,
			reclaimed: [],
			offered: [],
		},
		held: [
			{
				id: "task:mono#4812",
				label: "fix-tuplet-beam",
				since: NOW - 120_000,
				reason: "CPU 91% is above the 85% target",
			},
		],
		lowered: [
			{
				id: "conversation:conv-2",
				label: "engrave-slurs",
				since: NOW - 240_000,
				reason: "CPU 91% is above the 85% target",
			},
		],
		overrides: { pauseUntil: null, workloads: {} },
		lastStart: NOW - 60_000,
		breaker: { tripped: false, last: null, trips: 0 },
		cost: 0.002,
		...overrides,
	};
}
