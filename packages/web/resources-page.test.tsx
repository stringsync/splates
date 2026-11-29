import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import type {
	AttributedProcess,
	BreakerEvent,
	Decision,
	GovernorWorkloads,
	HealthState,
	LeaseView,
} from "@splates/server/governor";
import type {
	BottlenecksNow,
	BottleneckWindows,
	GovernorEnvelope,
	GovernorScorecard,
	MachineStatus,
	TelemetrySample,
} from "./api";
import { MachineBadge } from "./machine";
import { NavigationContext } from "./navigation";
import { ResourcesPage } from "./resources-page";
import {
	act,
	cleanup,
	fireEvent,
	render,
	waitFor,
	within,
} from "./testing-library";

describe("ResourcesPage", () => {
	const real = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = real;
		cleanup();
	});

	it("shows an unavailable message when the server does not sample the host", async () => {
		mockFetch({ unavailable: true });
		const view = render(<ResourcesPage />);
		expect(
			await waitFor(() =>
				view.getByText("Resource governance is not active on this server."),
			),
		).toBeTruthy();
	});

	it("renders controls, live core map, memory details, bottleneck verdict, and workloads", async () => {
		mockFetch();
		const view = render(<ResourcesPage />);

		expect(await waitFor(() => view.getByText("Controls"))).toBeTruthy();
		expect(view.getByText("Over target 40s")).toBeTruthy();
		expect(view.getByText("Normal pressure · no swap")).toBeTruthy();
		expect(view.getByText("Compressed")).toBeTruthy();
		expect(view.getByText("Reclaimable")).toBeTruthy();
		expect(view.getByText("AI capacity, not this Mac")).toBeTruthy();
		expect(view.getAllByText("fix-tuplet-beam").length).toBeGreaterThan(0);
		expect(view.getByText("engrave-slurs")).toBeTruthy();
		expect(view.getByText("splates server and page")).toBeTruthy();
	});

	it("updates governor mode and capability flags via PUT /api/governor", async () => {
		const patches: unknown[] = [];
		const base = sampleState();
		mockFetch({
			state: base,
			onUpdate: (patch) => {
				patches.push(patch);
				const typed = patch as {
					mode?: GovernorEnvelope["settings"]["mode"];
					flags?: Partial<GovernorEnvelope["settings"]["flags"]>;
				};
				return {
					...base,
					settings: {
						...base.settings,
						mode: typed.mode ?? base.settings.mode,
						flags: { ...base.settings.flags, ...typed.flags },
					},
				};
			},
		});
		const view = render(<ResourcesPage />);
		const observeBtn = await waitFor(() =>
			view.getByRole("button", { name: "Observe" }),
		);

		await act(async () => {
			fireEvent.click(observeBtn);
		});
		expect(patches).toContainEqual({ mode: "observe" });

		const memSwitch = view.getByRole("switch", { name: "Memory control" });
		await act(async () => {
			fireEvent.click(memSwitch);
		});
		expect(patches).toContainEqual({ flags: { memoryControl: true } });
	});

	it("expands a workload row on demand to show its process tree", async () => {
		mockFetch();
		const view = render(<ResourcesPage />);
		const expandBtn = await waitFor(() =>
			view.getByRole("button", { name: "Expand engrave-slurs" }),
		);

		await act(async () => {
			fireEvent.click(expandBtn);
		});

		expect(await waitFor(() => view.getByText("PID 4100"))).toBeTruthy();
		expect(view.getByText("PID 4105")).toBeTruthy();
	});

	it("opens a capability detail sheet with scorecard and recent decisions", async () => {
		mockFetch();
		const view = render(<ResourcesPage />);

		const capButton = await waitFor(() =>
			view.getByRole("button", { name: "Admission" }),
		);
		await act(async () => {
			fireEvent.click(capButton);
		});

		const dialog = await waitFor(() => view.getByRole("dialog"));
		expect(within(dialog).getByText("Merges per hour")).toBeTruthy();
		expect(
			await waitFor(() =>
				within(dialog).getByText(
					"Held fix-tuplet-beam: CPU 91% over 85% target",
				),
			),
		).toBeTruthy();
	});

	it("opens the circuit-breaker detail sheet with watchdogs and trip history", async () => {
		mockFetch();
		const view = render(<ResourcesPage />);

		const breakerBtn = await waitFor(() =>
			view.getByRole("button", { name: /Breaker/i }),
		);
		await act(async () => {
			fireEvent.click(breakerBtn);
		});

		const breakerDialog = await waitFor(() => view.getByRole("dialog"));
		expect(within(breakerDialog).getByText("Circuit breaker")).toBeTruthy();
		expect(
			await waitFor(() => within(breakerDialog).getByText("loop-lag")),
		).toBeTruthy();
	});

	it("tunes CPU target via stepper and resets defaults", async () => {
		const patches: unknown[] = [];
		let current = sampleState();
		mockFetch({
			state: current,
			onUpdate: (patch) => {
				patches.push(patch);
				const typed = patch as { target?: number; resetDefaults?: boolean };
				current = {
					...current,
					settings: {
						...current.settings,
						target: typed.resetDefaults
							? 0.85
							: (typed.target ?? current.settings.target),
					},
				};
				return current;
			},
		});
		const view = render(<ResourcesPage />);
		const dec = await waitFor(() =>
			view.getByRole("button", { name: "Decrease CPU target" }),
		);
		await act(async () => {
			fireEvent.click(dec);
		});
		expect(patches).toContainEqual({ target: 0.8 });
		const reset = await waitFor(() =>
			view.getByRole("button", { name: "Reset" }),
		);
		await act(async () => {
			fireEvent.click(reset);
		});
		expect(patches).toContainEqual({ resetDefaults: true });
	});

	it("tunes memory-pressure guardrails inside the Memory control sheet", async () => {
		const patches: unknown[] = [];
		let current = sampleState();
		mockFetch({
			state: current,
			onUpdate: (patch) => {
				patches.push(patch);
				const typed = patch as {
					memory?: Partial<GovernorEnvelope["settings"]["memory"]>;
				};
				current = {
					...current,
					settings: {
						...current.settings,
						memory: { ...current.settings.memory, ...typed.memory },
					},
				};
				return current;
			},
		});
		const view = render(<ResourcesPage />);
		const memBtn = await waitFor(() =>
			view.getByRole("button", { name: "Memory control" }),
		);
		await act(async () => {
			fireEvent.click(memBtn);
		});
		const dialog = await waitFor(() => view.getByRole("dialog"));
		const incWatch = within(dialog).getByRole("button", {
			name: "Increase Watch below",
		});
		await act(async () => {
			fireEvent.click(incWatch);
		});
		expect(patches).toContainEqual({ memory: { watchAvailable: 0.21 } });
	});

	it("admits a held start, clears pause override, pauses trials, and stops critical memory offers", async () => {
		const calls: { url: string; method: string; body?: unknown }[] = [];
		const base = sampleState({
			overrides: { pauseUntil: NOW + 3_600_000, workloads: {} },
			memory: {
				state: "critical",
				since: NOW - 30_000,
				why: "under 5% of memory is available",
				draining: true,
				reclaimed: ["orphan-chrome"],
				offered: [
					{ id: "wl-agent", label: "engrave-slurs", memory: 2.4 * 2 ** 30 },
				],
			},
			health: sampleHealth({ running: true, paused: false }),
		});
		mockFetch({
			state: base,
			onCall: (call) => calls.push(call),
		});
		const view = render(<ResourcesPage />);
		const resume = await waitFor(() =>
			view.getByRole("button", { name: "Resume" }),
		);
		await act(async () => {
			fireEvent.click(resume);
		});
		expect(calls).toContainEqual({
			url: "/api/governor/overrides?kind=pause",
			method: "DELETE",
		});

		const startNowBtns = view.getAllByRole("button", { name: "Start now" });
		await act(async () => {
			fireEvent.click(startNowBtns[0] as HTMLElement);
		});
		expect(calls).toContainEqual({
			url: "/api/governor/admit",
			method: "POST",
			body: { id: "held-1" },
		});

		const pauseTrials = view.getByRole("button", { name: "Pause" });
		await act(async () => {
			fireEvent.click(pauseTrials);
		});
		expect(calls).toContainEqual({
			url: "/api/governor/health",
			method: "PUT",
			body: { paused: true },
		});

		const stopBtn = view.getByRole("button", { name: "Stop" });
		await act(async () => {
			fireEvent.click(stopBtn);
		});
		expect(calls).toContainEqual({
			url: "/api/governor/stop",
			method: "POST",
			body: { id: "wl-agent" },
		});
	});

	it("shows lockout banner with triage link and unlocks or re-trials from the capability sheet", async () => {
		const shown: string[] = [];
		const patches: unknown[] = [];
		const locked = sampleState({
			settings: {
				...sampleState().settings,
				lockouts: {
					skipBusyApprovals: {
						at: NOW - 60_000,
						reason: "regressed",
						detail: "merges per hour fell 18% over 7 matched pairs",
						ids: ["w1", "w2"],
					},
				},
			},
			triage: [
				{
					id: "conv-triage-1",
					project: "mono",
					title: "Governor triage",
					startedAt: new Date(NOW - 30_000).toISOString(),
					archived: false,
				},
			],
			health: sampleHealth({
				verdict: {
					at: NOW - 60_000,
					flags: ["skipBusyApprovals"],
					call: "regressed",
					rule: "merges",
					pairs: 7,
					merges: { governor: 26, legacy: 32 },
					medianDiff: -0.18,
					p: 0.02,
					lagWorse: 1,
					lagP99: { governor: 44, legacy: 40 },
					reason: "merges per hour fell 18%",
					windowIds: ["w1", "w2"],
				},
			}),
		});
		mockFetch({
			state: locked,
			onUpdate: (patch) => {
				patches.push(patch);
				return locked;
			},
		});
		const view = render(
			<NavigationContext
				value={{
					show: (url) => shown.push(url),
					go: () => {},
				}}
			>
				<ResourcesPage />
			</NavigationContext>,
		);

		expect(
			await waitFor(() => view.getByText(/Skip busy asks locked/)),
		).toBeTruthy();

		const openTriage = view.getByRole("button", { name: "Open triage" });
		await act(async () => {
			fireEvent.click(openTriage);
		});
		expect(
			shown.some((url) => url.includes("#conversations/conv-triage-1")),
		).toBe(true);

		const reviewBtn = view.getByRole("button", { name: "Review & unlock" });
		await act(async () => {
			fireEvent.click(reviewBtn);
		});
		const dialog = await waitFor(() => view.getByRole("dialog"));
		expect(within(dialog).getByText("Regressed")).toBeTruthy();

		const runAgain = within(dialog).getByRole("button", {
			name: "Run trials again",
		});
		await act(async () => {
			fireEvent.click(runAgain);
		});
		expect(patches).toContainEqual({
			unlock: ["skipBusyApprovals"],
			flags: { skipBusyApprovals: true },
			mode: "active",
		});

		const unlockBtn = within(dialog).getByRole("button", { name: "Unlock" });
		await act(async () => {
			fireEvent.click(unlockBtn);
		});
		expect(patches).toContainEqual({ unlock: ["skipBusyApprovals"] });
	});

	it("renders active benchmark bar and contamination verdicts inside the Benchmarks sheet", async () => {
		const leases: LeaseView[] = [
			{
				id: "lease-1",
				label: "vexml render",
				state: "running",
				exclusive: true,
				place: null,
				why: "benchmark running",
				requestedAt: NOW - 60_000,
				drainSince: NOW - 55_000,
				quietSince: NOW - 35_000,
				runningSince: NOW - 15_000,
				endedAt: null,
				latestSample: {
					at: NOW - 1000,
					other: 0.02,
					cpu: 4.0,
					performance: 3.92,
					pressure: "normal",
					swapouts: 0,
					thermal: false,
					battery: false,
				},
				reasons: [],
				runs: [],
				comparison: null,
				verdict: null,
			},
			{
				id: "lease-0",
				label: "layout-bench",
				state: "inconclusive",
				exclusive: true,
				place: null,
				why: "contaminated",
				requestedAt: NOW - 300_000,
				drainSince: NOW - 295_000,
				quietSince: null,
				runningSince: NOW - 270_000,
				endedAt: NOW - 200_000,
				latestSample: null,
				reasons: [
					{
						rule: "other-cpu-peak",
						at: NOW - 240_000,
						detail: "other CPU hit 28%",
						sample: null,
					},
				],
				runs: [],
				comparison: null,
				verdict: "inconclusive",
			},
		];
		mockFetch({ leases });
		const view = render(<ResourcesPage />);
		expect(
			await waitFor(() => view.getByText("Benchmark · Running")),
		).toBeTruthy();
		expect(view.getByText("vexml render")).toBeTruthy();

		const detailsBtn = view.getByRole("button", { name: "Details" });
		await act(async () => {
			fireEvent.click(detailsBtn);
		});
		const dialog = await waitFor(() => view.getByRole("dialog"));
		expect(within(dialog).getByText("Other CPU")).toBeTruthy();
		expect(within(dialog).getByText("layout-bench")).toBeTruthy();
		expect(
			within(dialog).getByText("Other work spiked above 25% CPU"),
		).toBeTruthy();
	});
});

describe("MachineBadge with governor state", () => {
	afterEach(() => cleanup());

	const strainedReading: MachineStatus = {
		kind: "Mac",
		cpu: 0.94,
		memory: 0.64,
		load: 14.5,
		cores: 16,
		temperature: null,
		splates: null,
		queue: [],
	};

	it("shows Holding N when governor is active with held workloads", () => {
		const view = render(
			<MachineBadge reading={strainedReading} governor={sampleState()} />,
		);
		expect(view.getByText("Holding 1")).toBeTruthy();
		expect(view.queryByText("Busy")).toBeNull();
	});

	it("shows Governor tripped when the breaker has tripped", () => {
		const tripped = sampleState({
			breaker: {
				tripped: true,
				trips: 1,
				last: {
					at: NOW,
					trigger: "loop-lag",
					reason: "Loop lag exceeded 1s for 30s",
					mode: "active",
					flags: ["admission"],
					restored: 2,
					verifyFailures: 0,
					released: 1,
					decisionsTail: [],
				},
			},
		});
		const view = render(
			<MachineBadge reading={strainedReading} governor={tripped} />,
		);
		expect(view.getByText("Governor tripped")).toBeTruthy();
	});

	it("falls back to Busy in observe mode when strained", () => {
		const observing = sampleState();
		observing.settings.mode = "observe";
		const view = render(
			<MachineBadge reading={strainedReading} governor={observing} />,
		);
		expect(view.getByText("Busy")).toBeTruthy();
	});
});

const NOW = Date.now();

function sampleState(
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
				memoryControl: false,
				exclusiveBenchmarks: true,
				skipBusyApprovals: false,
			},
			target: 0.85,
			bands: {
				near: { enter: { at: 0.75, for: 30 }, leave: { at: 0.7, for: 60 } },
				over: {
					enter: { at: 0.85, for: 30 },
					leave: { at: 0.78, for: 60 },
				},
				hot: {
					enter: { at: 0.95, for: 20 },
					leave: { at: 0.88, for: 30 },
				},
			},
			cooldowns: {
				priority: 20,
				start: 30,
				green: 10,
				near: 30,
				memory: 120,
			},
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
			overrides: {
				pauseUntil: null,
				workloads: {},
			},
		},
		ticks: 120,
		at: NOW,
		cpu: {
			smoothed: 0.91,
			band: "over",
			bandSince: NOW - 40_000,
			overFor: 40_000,
		},
		memory: {
			state: "normal",
			since: NOW - 600_000,
			why: null,
			draining: false,
			reclaimed: [],
			offered: [],
		},
		held: [
			{
				id: "held-1",
				label: "fix-tuplet-beam",
				since: NOW - 120_000,
				reason: "CPU over 85% target",
			},
		],
		lowered: [
			{
				id: "wl-agent",
				label: "engrave-slurs",
				since: NOW - 240_000,
				reason: "CPU 91% is above the 85% target",
			},
		],
		overrides: {
			pauseUntil: null,
			workloads: {},
		},
		lastStart: NOW - 150_000,
		breaker: {
			tripped: false,
			last: null,
			trips: 0,
		},
		cost: 0.004,
		...overrides,
	};
}

function sampleTelemetry(): TelemetrySample[] {
	const gib = 2 ** 30;
	const make = (offsetMs: number, cpu: number): TelemetrySample => ({
		at: NOW - offsetMs,
		cpu,
		smoothed: cpu,
		cores: [
			0.95, 0.9, 0.88, 0.82, 0.6, 0.9, 0.4, 0.2, 0.1, 0.05, 0.05, 0.02, 0.9,
			0.85, 0.8, 0.75,
		],
		memory: {
			total: 64 * gib,
			available: 23 * gib,
			held: 41 * gib,
			compressed: 4.2 * gib,
			purgeable: 3.1 * gib,
			swap: { used: 0, total: 2 * gib },
			counters: null,
			pressure: "normal",
		},
		rates: { swapins: 0, swapouts: 0, compressions: 0, pageouts: 0 },
		cost: 1.8,
	});
	return [make(120_000, 0.72), make(60_000, 0.84), make(0, 0.91)];
}

function sampleWorkloads(): GovernorWorkloads {
	const gib = 2 ** 30;
	return {
		queued: [
			{
				id: "held-1",
				label: "fix-tuplet-beam",
				since: NOW - 120_000,
				reason: "CPU over 85% target",
			},
		],
		active: [
			{
				id: "wl-agent",
				kind: "agent",
				class: "normal",
				label: "engrave-slurs",
				task: "engrave-slurs",
				cpu: 7.1,
				memory: 2.4 * gib,
				processes: 3,
				background: 6.5,
			},
		],
		protected: [
			{
				id: "wl-server",
				kind: "server",
				class: "protected",
				label: "splates server and page",
				task: null,
				cpu: 0.3,
				memory: 0.6 * gib,
				processes: 1,
				background: 0,
			},
		],
		exclusive: [],
		other: [
			{
				id: "other",
				kind: "other",
				class: null,
				label: "Other apps",
				task: null,
				cpu: 1.3,
				memory: 18 * gib,
				processes: 0,
				background: null,
			},
		],
	};
}

function sampleBottlenecks(): BottleneckWindows {
	return {
		categories: [],
		windows: [
			{
				version: 1,
				start: new Date(NOW - 7200_000).toISOString(),
				end: new Date(NOW).toISOString(),
				arm: "legacy",
				mode: "observe",
				flags: [],
				samples: 7200,
				seconds: 7200,
				taskSeconds: 1000,
				attributed: {
					inference: 460,
					"rate-limit": 150,
					human: 140,
					validation: 100,
					merge: 60,
					cpu: 50,
					dependency: 30,
					memory: 10,
					unattributed: 0,
				},
				projects: {},
				live: { mean: 3, peak: 4 },
				busySeconds: 3600,
				queue: {
					heldSeconds: {
						cpu: 0,
						memory: 0,
						paused: 0,
						starting: 0,
					},
					resourceSeconds: 0,
					wanted: { mean: 3, peak: 4 },
					admitted: { mean: 3, peak: 4 },
					constrainedSeconds: 0,
				},
				utilization: {
					cpu: { peak: 0.91, sustained: 0.62, mean: 0.55 },
					memory: { peak: 0.64, sustained: 0.6, mean: 0.58 },
				},
				lag: { p99Ms: 12, maxMs: 24 },
				api: { count: 120, p95Ms: 24 },
				starved: 0,
				interventions: {
					busyCards: 0,
					busyCardSeconds: 0,
					busyHolds: 0,
					busyHoldSeconds: 0,
				},
			},
		],
	};
}

function sampleNow(): BottlenecksNow {
	return {
		at: new Date(NOW).toISOString(),
		tag: { mode: "active", flags: ["admission", "cpuPriority"] },
		tasks: [
			{
				project: "mono",
				task: "engrave-slurs",
				attribution: "validation",
				busyCard: false,
			},
		],
		holds: [],
		lagMs: 4,
		window: null,
	};
}

function sampleScorecard(): GovernorScorecard {
	const emptyShares = {
		human: 0,
		dependency: 0,
		"rate-limit": 0,
		memory: 0,
		cpu: 0,
		merge: 0,
		validation: 0,
		inference: 0,
		unattributed: 0,
	};
	return {
		at: new Date(NOW).toISOString(),
		tag: { mode: "active", flags: ["admission", "cpuPriority"] },
		legacy: {
			windows: 6,
			hours: 12,
			merges: 38,
			mergesPerHour: 3.2,
			refusalsPerHour: 0.1,
			claimToMergeMedianMs: 600_000,
			mergeCheck: { medianMs: 90_000, p90Ms: 140_000 },
			cpuWaitSecondsPerMerge: 310,
			shares: emptyShares,
			attributedShare: 0.98,
			demand: { wanted: 3, admitted: 3, constrainedShare: 0.1 },
			resourceQueueSecondsPerHour: 20,
			starvedPerHour: 0,
			interventionsPerHour: 0,
			utilization: {
				cpuPeak: 0.95,
				cpuSustained: 0.72,
				memoryPeak: 0.7,
				memorySustained: 0.6,
			},
			lagP99Ms: 40,
			apiP95Ms: 80,
			admission: { count: 0, p95WaitMs: null },
		},
		governor: {
			windows: 6,
			hours: 12,
			merges: 42,
			mergesPerHour: 3.5,
			refusalsPerHour: 0.1,
			claimToMergeMedianMs: 540_000,
			mergeCheck: { medianMs: 85_000, p90Ms: 130_000 },
			cpuWaitSecondsPerMerge: 180,
			shares: emptyShares,
			attributedShare: 0.99,
			demand: { wanted: 3, admitted: 3, constrainedShare: 0.08 },
			resourceQueueSecondsPerHour: 15,
			starvedPerHour: 0,
			interventionsPerHour: 0,
			utilization: {
				cpuPeak: 0.92,
				cpuSustained: 0.78,
				memoryPeak: 0.68,
				memorySustained: 0.62,
			},
			lagP99Ms: 38,
			apiP95Ms: 75,
			admission: { count: 4, p95WaitMs: 30_000 },
		},
		deltas: {
			mergesPerHour: 0.09,
			cpuWaitSecondsPerMerge: -0.42,
			mergeCheckMedian: -0.05,
			lagP99: -0.05,
			apiP95: -0.06,
			starvedPerHour: null,
			refusalsPerHour: null,
		},
		watchdogs: [
			{
				name: "loop-lag",
				trips: false,
				state: "ok",
				value: 38,
				threshold: 250,
				detail: "p99 38 ms (limit 250 ms)",
			},
		],
	};
}

function sampleDecisions(): Decision[] {
	return [
		{
			at: NOW - 30_000,
			mode: "active",
			kind: "hold",
			flag: "admission",
			workload: "held-1",
			label: "fix-tuplet-beam",
			reason: "Held fix-tuplet-beam: CPU 91% over 85% target",
			outcome: "acted",
			cpu: 0.91,
			band: "over",
			memory: "normal",
		},
	];
}

function sampleProcesses(): AttributedProcess[] {
	return [
		{
			pid: 4100,
			ppid: 1,
			start: 1000,
			workload: "wl-agent",
			cpu: 12.4,
			memory: 1.6 * 2 ** 30,
		},
		{
			pid: 4105,
			ppid: 4100,
			start: 1005,
			workload: "wl-agent",
			cpu: 4.2,
			memory: 0.8 * 2 ** 30,
		},
	];
}

function sampleHealth(overrides: Partial<HealthState> = {}): HealthState {
	return {
		running: true,
		idle: null,
		paused: false,
		flags: ["admission", "cpuPriority"],
		pattern: "abba",
		current: {
			id: "win-now",
			arm: "governor",
			start: NOW - 2_880_000,
			end: NOW + 4_320_000,
			msLeft: 4_320_000,
		},
		windows: [],
		pairs: { matched: 4, unmatched: 0 },
		dropped: 0,
		verdict: null,
		verdicts: [],
		lockouts: {},
		...overrides,
	};
}

function mockFetch({
	state = sampleState(),
	leases = [],
	unavailable = false,
	onUpdate,
	onCall,
}: {
	state?: GovernorEnvelope;
	leases?: LeaseView[];
	unavailable?: boolean;
	onUpdate?: (body: unknown) => GovernorEnvelope;
	onCall?: (call: { url: string; method: string; body?: unknown }) => void;
} = {}) {
	let current = state;
	const events: BreakerEvent[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		if (unavailable && url.startsWith("/api/governor")) {
			return Response.json(
				{ reason: "no-governor", message: "not sampling" },
				{ status: 404 },
			);
		}
		if (url === "/api/governor" && method === "PUT") {
			const patch = JSON.parse(String(init?.body));
			onCall?.({ url, method, body: patch });
			current = onUpdate ? onUpdate(patch) : current;
			return Response.json(current);
		}
		if (url === "/api/governor/health" && method === "PUT") {
			const body = JSON.parse(String(init?.body)) as { paused: boolean };
			onCall?.({ url, method, body });
			const nextHealth = {
				...(current.health ?? sampleHealth()),
				paused: body.paused,
				running: !body.paused,
			};
			current = { ...current, health: nextHealth };
			return Response.json(nextHealth);
		}
		if (url.startsWith("/api/governor/overrides")) {
			const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
			onCall?.({
				url,
				method,
				...(parsedBody === undefined ? {} : { body: parsedBody }),
			});
			if (method === "DELETE") {
				current = {
					...current,
					overrides: { pauseUntil: null, workloads: {} },
				};
			}
			return Response.json(current);
		}
		if (url === "/api/governor/admit" && method === "POST") {
			const body = JSON.parse(String(init?.body));
			onCall?.({ url, method, body });
			return Response.json({ admitted: true, state: current });
		}
		if (url === "/api/governor/stop" && method === "POST") {
			const body = JSON.parse(String(init?.body));
			onCall?.({ url, method, body });
			return Response.json({ stopped: true, state: current });
		}
		if (url === "/api/governor/leases") {
			return Response.json({ leases });
		}
		if (url === "/api/governor") {
			return Response.json(current);
		}
		if (url.startsWith("/api/governor/telemetry")) {
			return Response.json(sampleTelemetry());
		}
		if (url.startsWith("/api/governor/workloads")) {
			return Response.json(sampleWorkloads());
		}
		if (url.startsWith("/api/governor/processes")) {
			return Response.json(sampleProcesses());
		}
		if (url.startsWith("/api/governor/decisions")) {
			return Response.json(sampleDecisions());
		}
		if (url.startsWith("/api/governor/events")) {
			return Response.json(events);
		}
		if (url.startsWith("/api/governor/bottlenecks/now")) {
			return Response.json(sampleNow());
		}
		if (url.startsWith("/api/governor/bottlenecks")) {
			return Response.json(sampleBottlenecks());
		}
		if (url.startsWith("/api/governor/scorecard")) {
			return Response.json(sampleScorecard());
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
}
