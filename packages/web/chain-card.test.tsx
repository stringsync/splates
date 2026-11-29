import { afterEach, describe, expect, it } from "bun:test";
import type { ChainView } from "@splates/server/queue/browser";
import type { Event } from "@splates/server/records";
import { AgentQueuedCard, QueuedCommandRail } from "./agent-queued-card";
import { consumeQueuedTarget, useQueuedTarget } from "./arrivals";
import { Board, NO_BOARD } from "./board";
import { ChainBanner, ChainProvider } from "./chain-card";
import { tierOf } from "./event-tier";
import {
	act,
	cleanup,
	fireEvent,
	render,
	todo,
	waitFor,
	within,
} from "./testing";

describe("ChainBanner", () => {
	const chain: ChainView = {
		name: "root-slug",
		root: {
			conversation: "c-root",
			title: "Fix upload retries",
			ended: "merged",
			endedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
		},
		spent: 1_800_000,
		budget: 5_000_000,
		stopped: false,
		nodes: [
			{
				id: 821,
				title: "Fix flaky test",
				status: "running",
				parent: null,
				parentConversation: "c-root",
				queuedByAgent: "claude",
				why: "Merge gate failed on `merge-place.test.ts` twice; one test file.",
				conversation: "c-821",
				tokens: 900_000,
			},
			{
				id: 825,
				title: "Test the retry path",
				status: "queued",
				parent: 821,
				parentConversation: "c-821",
				queuedByAgent: "claude",
				conversation: null,
				tokens: 0,
			},
			{
				id: 822,
				title: "Note the setting",
				status: "held",
				parent: null,
				parentConversation: "c-root",
				queuedByAgent: "claude",
				conversation: null,
				tokens: 0,
			},
		],
	};

	const originalFetch = globalThis.fetch;
	const serve = (view: ChainView | null) => {
		const calls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			calls.push(String(input));
			return Response.json(view);
		}) as unknown as typeof fetch;
		return calls;
	};

	afterEach(() => {
		cleanup();
		globalThis.fetch = originalFetch;
	});

	it("omits the duplicate top bar on the root conversation", async () => {
		const calls = serve(chain);
		const view = render(
			<ChainBanner conversation="c-root" onOpen={() => {}} />,
		);
		await waitFor(() => expect(calls.length).toBeGreaterThan(0));
		expect(view.container.textContent).toBe("");
	});

	it("renders the branch-in handoff card with parent, Why, siblings, and direct Open navigation", async () => {
		serve(chain);
		const opened: string[] = [];
		function TargetProbe({ conversation }: { conversation: string }) {
			const target = useQueuedTarget(conversation);
			return <output data-testid="target">{target ?? "none"}</output>;
		}
		const view = render(
			<>
				<ChainBanner
					conversation="c-821"
					onOpen={(address) => opened.push(address)}
				/>
				<TargetProbe conversation="c-root" />
			</>,
		);
		const banner = await view.findByRole("status", { name: "task chain" });
		expect(banner.textContent).toContain("From");
		expect(banner.textContent).toContain("Fix upload retries");
		expect(banner.textContent).toContain("Auto-queued #821");
		expect(banner.textContent).toContain("by Claude");
		expect(banner.textContent).toContain("merge-place.test.ts");
		expect(banner.textContent).toContain("Also queued:");
		expect(banner.textContent).toContain("#822 Note the setting");

		fireEvent.click(
			within(banner).getByRole("button", { name: "Open Fix upload retries" }),
		);
		expect(opened).toEqual(["c-root"]);
		expect(view.getByTestId("target").textContent).toBe("821");
		act(() => consumeQueuedTarget("c-root", 821));

		fireEvent.click(
			within(banner).getByRole("button", { name: /#822 Note the setting/ }),
		);
		expect(opened).toEqual(["c-root", "queued/822"]);
	});

	it("opens the tree and the budget in a dialog from the Chain button, whose rows open", async () => {
		serve(chain);
		const opened: string[] = [];
		const view = render(
			<ChainBanner
				conversation="c-821"
				onOpen={(address) => opened.push(address)}
			/>,
		);
		const [chainBtn] = await view.findAllByRole("button", {
			name: /Chain \(4\)/,
		});
		fireEvent.click(chainBtn as HTMLElement);
		await waitFor(() => {
			expect(view.getByText("of 5.0M tokens")).toBeTruthy();
		});
		expect(view.getByText("3.2M left")).toBeTruthy();
		expect(view.getByText("Connected conversations")).toBeTruthy();
		fireEvent.click(view.getByText("#825 Test the retry path"));
		expect(opened).toEqual(["queued/825"]);
	});

	it("shows nothing for a conversation in no chain", async () => {
		const calls = serve(null);
		const view = render(
			<ChainBanner conversation="c-loner" onOpen={() => {}} />,
		);
		await waitFor(() => expect(calls.length).toBeGreaterThan(0));
		expect(view.container.textContent).toBe("");
	});

	it("renders the origin branch-out rail with Why notes, Chain button, and arrival ring", async () => {
		serve(chain);
		const opened: string[] = [];
		const view = render(
			<ChainProvider
				conversation="c-root"
				arrivedTask={821}
				onOpen={(address) => opened.push(address)}
			>
				<AgentQueuedCard
					queued={{
						tasks: [
							{
								id: 821,
								subject: "Fix flaky test",
								why: "Merge gate failed twice.",
							},
							{
								id: 822,
								subject: "Note the setting",
								why: "Docs only.",
							},
						],
					}}
				/>
			</ChainProvider>,
		);
		const section = view.getByRole("region", { name: "auto-queued tasks" });
		expect(section.dataset.queuedTasks).toBe("821,822");
		expect(section.textContent).toContain("Auto-queued 2 tasks");
		expect(section.textContent).toContain("Why: Merge gate failed twice.");
		expect(section.textContent).toContain("Why: Docs only.");
		const arrivedRow = section.querySelector('[data-queued-task="821"]');
		expect(arrivedRow?.querySelector(".ring-2")).toBeTruthy();
		const otherRow = section.querySelector('[data-queued-task="822"]');
		expect(otherRow?.querySelector(".ring-2")).toBeNull();

		const chainBtn = await within(section).findByRole("button", {
			name: /Chain \(4\)/,
		});
		fireEvent.click(chainBtn);
		const dialog = await view.findByRole("dialog");
		expect(dialog.textContent).toContain("Connected conversations");
		fireEvent.click(within(dialog).getByText("#821 Fix flaky test"));
		expect(opened).toEqual(["c-821"]);
		expect(section.innerHTML).toContain("stroke-rail");
		expect(section.innerHTML).not.toContain("stroke-foreground/25");
		expect(section.innerHTML).not.toContain("border-foreground/15");
	});

	it("combines adjacent queued lanes onto one continuous rail with one Chain button and lane labels", async () => {
		serve(chain);
		const openedLanes: number[] = [];
		const boardValue = {
			...NO_BOARD,
			todos: [
				todo({
					id: 821,
					subject: "Fix flaky test",
					lane: 417,
					stage: "running",
					takenBy: "fix-flaky",
				}),
				todo({
					id: 822,
					subject: "Note the setting",
					lane: 418,
					stage: "queued",
				}),
			],
			lanes: [
				{ id: 417, name: "Behind Bars pp. 479–510" },
				{ id: 418, name: "Behind Bars pp. 511–538" },
				{ id: 419, name: "Behind Bars pp. 539–561" },
			],
			openLane: (id: number) => openedLanes.push(id),
		};
		const view = render(
			<Board value={boardValue}>
				<ChainProvider
					conversation="c-root"
					arrivedTask={822}
					onOpen={() => {}}
				>
					<AgentQueuedCard
						queued={{
							tasks: [],
							lanes: [
								{ id: 417, name: "Behind Bars pp. 479–510", why: "" },
								{ id: 418, name: "Behind Bars pp. 511–538", why: "" },
								{ id: 419, name: "Behind Bars pp. 539–561", why: "" },
							],
						}}
					/>
				</ChainProvider>
			</Board>,
		);
		const section = view.getByRole("region", {
			name: "auto-queued lanes 417,418,419",
		});
		expect(section.dataset.queuedTasks).toBe("821,822");
		expect(section.textContent).toContain("Auto-queued 3 lanes");
		expect(section.querySelectorAll("ul")).toHaveLength(1);
		expect(section.querySelectorAll("[data-queued-lane]")).toHaveLength(3);
		expect(
			await within(section).findAllByRole("button", { name: /Chain \(4\)/ }),
		).toHaveLength(1);
		expect(section.textContent).toContain("No open tasks left in this lane.");

		const arrivedRow = section.querySelector('[data-queued-task="822"]');
		expect(arrivedRow?.querySelector(".ring-2")).toBeTruthy();

		const boardButtons = within(section).getAllByRole("button", {
			name: "Board",
		});
		expect(boardButtons).toHaveLength(3);
		fireEvent.click(boardButtons[1] as HTMLElement);
		expect(openedLanes).toEqual([418]);
	});

	it("draws a queue add command as the branch-out rail with arrival ring, not a bar", async () => {
		serve(chain);
		const opened: string[] = [];
		const view = render(
			<ChainProvider
				conversation="c-root"
				arrivedTask={821}
				onOpen={(address) => opened.push(address)}
			>
				<QueuedCommandRail
					tasks={[
						{ id: 821, subject: "Fix flaky test" },
						{ id: 822, subject: "Note the setting" },
					]}
				/>
			</ChainProvider>,
		);
		const section = view.getByRole("region", { name: "auto-queued tasks" });
		expect(section.dataset.queuedTasks).toBe("821,822");
		expect(section.textContent).toContain("Auto-queued 2 tasks");
		expect(section.textContent).not.toContain("Why:");
		expect(section.innerHTML).toContain("stroke-rail");
		expect(section.querySelector("[data-thread-bar]")).toBeNull();
		const arrivedRow = section.querySelector('[data-queued-task="821"]');
		expect(arrivedRow?.querySelector(".ring-2")).toBeTruthy();
		fireEvent.click(
			await within(section).findByRole("button", { name: /Chain \(4\)/ }),
		);
		const dialog = await view.findByRole("dialog");
		fireEvent.click(within(dialog).getByText("#822 Note the setting"));
		expect(opened).toEqual(["queued/822"]);
	});

	it("makes successful queue add events loud and keeps refused ones quiet", () => {
		const ok = {
			id: "e1",
			at: "2026-11-26T18:00:00Z",
			action: "queue add",
			reason: null,
			task: null,
			conversation: "c-root",
			tasks: [{ id: 821, subject: "Fix flaky test" }],
		} as Event;
		const refused = { ...ok, reason: "cap" } as Event;
		expect(tierOf(ok)).toBe("loud");
		expect(tierOf(refused)).toBe("quiet");
	});
});
