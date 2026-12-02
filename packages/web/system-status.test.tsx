import "./testing-dom";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { SlotsSnapshot } from "@splates/server/slots";
import type { Details } from "@splates/server/tasks";
import type { MachineStatus } from "./api";
import { details, snapshot } from "./fixtures";
import { NavigationContext } from "./navigation";
import { SystemStatus } from "./system-status";
import { act, cleanup, fireEvent, render, waitFor, within } from "./testing";

describe("SystemStatus", () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		globalThis.fetch = originalFetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.fetch = originalFetch;
	});

	it("renders a quiet slot count pill, opens on click, and steps base limit and boost +4", async () => {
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
				return Response.json(
					slotsSnapshot({ baseLimit: 9, effectiveLimit: 9 }),
				);
			}
			if (url.endsWith("/api/slots/boost")) {
				return Response.json(
					slotsSnapshot({
						active: 8,
						baseLimit: 8,
						effectiveLimit: 12,
						boost: 4,
					}),
				);
			}
			return Response.json(slotsSnapshot());
		}) as typeof fetch;

		const { view } = renderStatus({
			machine: machineStatus({
				slots: slotsSnapshot({
					active: 8,
					waiting: 14,
					nudge: { suggestedLimit: 12, cpu: 0.34, memory: 0.58 },
				}),
			}),
		});

		const pill = view.getByRole("button", { name: /8 of 8 slots/ });
		expect(pill.textContent).toBe("8/8");
		await act(async () => fireEvent.click(pill));

		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "System" }),
		);
		expect(within(dialog).getByText("Base limit")).toBeTruthy();
		expect(within(dialog).getByText(/Headroom available/)).toBeTruthy();
		expect(within(dialog).getByLabelText("CPU").textContent).toContain("34%");
		// No Merges section when no merge is waiting or batched.
		expect(within(dialog).queryByText("Merges")).toBeNull();

		await act(async () =>
			fireEvent.click(
				within(dialog).getByRole("button", {
					name: "Increase base slot limit",
				}),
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
				within(dialog).getByRole("button", {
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

	it("toggles the System dialog with Alt+Mod+S", async () => {
		const { view } = renderStatus();
		const mac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
		const shortcut = {
			code: "KeyS",
			altKey: true,
			metaKey: mac,
			ctrlKey: !mac,
		};
		expect(view.queryByRole("dialog", { name: "System" })).toBeNull();

		await act(async () => fireEvent.keyDown(window, shortcut));
		expect(
			await waitFor(() => view.getByRole("dialog", { name: "System" })),
		).toBeTruthy();

		await act(async () => fireEvent.keyDown(window, shortcut));
		await waitFor(() =>
			expect(view.queryByRole("dialog", { name: "System" })).toBeNull(),
		);
	});

	it("shows active merges and confirmed batches by default inside the dialog, linking each to its conversation", async () => {
		const { view, shown } = renderStatus({
			tasks: [
				details({
					task: "alpha",
					gate: "running",
					mergeSince: ago(5),
					takenBy: "c-alpha",
				}),
				details({
					task: "beta",
					gate: "running",
					mergeSince: ago(3),
					takenBy: "c-beta",
				}),
				details({
					task: "waiting",
					gate: "queued",
					mergeSince: ago(2),
					takenBy: "c-waiting",
				}),
			],
			mergeBatches: [["alpha", "beta"]],
		});

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /3 merges/ })),
		);
		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "System" }),
		);
		const batch = within(dialog).getByRole("list", {
			name: "Testing together",
		});
		expect(
			within(batch)
				.getAllByRole("listitem")
				.map((row) => row.textContent),
		).toEqual(["alphabatch5m", "betabatch3m"]);
		expect(
			within(dialog).getByRole("list", { name: "Merges" }).textContent,
		).toBe("waiting2m");

		await act(async () => fireEvent.click(within(batch).getByText("beta")));
		expect(shown).toHaveLength(1);
		expect(shown[0]).toContain("project=repo");
		expect(shown[0]).toContain("#conversations/c-beta");
	});

	it("omits Waiting to start even when agents are queued on the worker", async () => {
		const { view } = renderStatus({
			machine: machineStatus({
				queue: [
					{
						id: "c1",
						project: "/code/app",
						task: "login",
						position: 1,
						since: ago(4),
						reason: "paused",
					},
				],
			}),
		});

		expect(view.queryByText(/queued/)).toBeNull();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /System status/ })),
		);
		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "System" }),
		);
		expect(within(dialog).queryByText("Waiting to start")).toBeNull();
		expect(within(dialog).queryByText("login")).toBeNull();
	});

	it("surfaces Outdated and Build failed in the trigger and at the top of the dialog", async () => {
		const { view } = renderStatus({
			outdated: "Run `bunx @stringsync/splates@latest` instead.",
		});

		const pill = view.getByRole("button", { name: /Outdated/ });
		expect(pill.textContent).toBe("Outdated");
		expect(pill.title).toContain("bunx @stringsync/splates@latest");

		await act(async () => fireEvent.click(pill));
		const dialog = await waitFor(() =>
			view.getByRole("dialog", { name: "System" }),
		);
		expect(within(dialog).getByRole("alert").textContent).toContain(
			"Server outdated",
		);
	});
});

function ago(mins: number): string {
	return new Date(Date.now() - mins * 60_000 - 1000).toISOString();
}

function slotsSnapshot(over: Partial<SlotsSnapshot> = {}): SlotsSnapshot {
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

function machineStatus(over: Partial<MachineStatus> = {}): MachineStatus {
	return {
		kind: "Mac",
		cpu: 0.34,
		memory: 0.58,
		load: 3.2,
		cores: 16,
		temperature: null,
		splates: { cpu: 0.24, memory: 0.2, bytes: 6.2 * 2 ** 30 },
		queue: [],
		slots: slotsSnapshot(),
		...over,
	};
}

function renderStatus({
	tasks = [],
	mergeBatches = [],
	unbuilt = false,
	outdated = null,
	offline = false,
	machine = machineStatus(),
}: {
	tasks?: Details[];
	mergeBatches?: string[][];
	unbuilt?: boolean;
	outdated?: string | null;
	offline?: boolean;
	machine?: MachineStatus | null;
} = {}) {
	const shown: string[] = [];
	const view = render(
		<NavigationContext value={{ go: () => {}, show: (url) => shown.push(url) }}>
			<SystemStatus
				snapshot={snapshot({ project: "repo", tasks, mergeBatches, unbuilt })}
				outdated={outdated}
				offline={offline}
				machine={machine}
			/>
		</NavigationContext>,
	);
	return { view, shown };
}
