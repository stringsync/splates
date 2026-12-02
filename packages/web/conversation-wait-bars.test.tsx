import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import { WatchBackground } from "./background";
import { activeBlockedTask } from "./blocker-wait-bar";
import type { BoardContext } from "./board";
import { boardOfTask } from "./board-chip";
import { BackgroundWaitBar, MergeWaitBar } from "./conversation-wait-bars";
import { DirectiveLine } from "./directives";
import {
	cleanup,
	conversation,
	details,
	fireEvent,
	message,
	render,
	todo,
} from "./testing";

afterEach(cleanup);

describe("conversation wait bars", () => {
	it("shows a pinned bar for awaited background commands and opens output on View", () => {
		const opened: [string, string][] = [];
		const conv = conversation({
			id: "c1",
			wakes: true,
			background: [
				{
					id: "bg-1",
					name: "bun test",
					command: "bun test",
					state: "running",
					output: null,
					subagent: null,
				},
			],
		});
		const view = render(
			<WatchBackground value={(cid, bid) => opened.push([cid, bid])}>
				<BackgroundWaitBar conversation={conv} />
			</WatchBackground>,
		);
		const bar = view.getByRole("complementary", {
			name: "Waiting on background commands",
		});
		expect(bar.textContent).toContain("Waiting for");
		expect(bar.textContent).toContain("bun test");
		fireEvent.click(
			view.getByRole("button", { name: "View background command bun test" }),
		);
		expect(opened).toEqual([["c1", "bg-1"]]);
	});

	it("shows a pinned bar while a task waits in the merge queue", () => {
		const view = render(
			<MergeWaitBar
				task={details({
					task: "unify-waiting-ui",
					gate: "queued",
					mergePlace: 2,
				})}
			/>,
		);
		const bar = view.getByRole("complementary", { name: "Waiting to merge" });
		expect(bar.textContent).toContain("Waiting for merge");
		expect(bar.textContent).toContain("unify-waiting-ui");
		expect(bar.textContent).toContain("2nd in line");
	});

	it("keeps the board chip for a deferred task whose worktree was removed", () => {
		const board: Pick<BoardContext, "todos" | "lanes" | "boards"> = {
			todos: [
				todo({
					id: 4790,
					subject: "Checkpoint B",
					lane: 10,
					takenBy: null,
					deferred: {
						why: "Needs 6 trial pairs.",
						at: "2026-11-29T02:40:00.000Z",
						task: "governor-validate-and-tune",
						tasks: [{ id: 4889, subject: "Trial timer" }],
					},
				}),
			],
			lanes: [{ id: 10, name: "Governor", board: 3 }],
			boards: [{ id: 3, name: "splates", position: 1 }],
		};
		expect(boardOfTask(board, "governor-validate-and-tune")).toMatchObject({
			id: 3,
			name: "splates",
		});
	});

	it("ignores live taken tasks in activeBlockedTask and only tracks deferred ones", () => {
		const blocker = todo({ id: 2, subject: "Build client", stage: "queued" });
		const live = todo({
			id: 1,
			subject: "Retry on 413",
			takenBy: "alpha",
			blockedBy: [2],
		});
		const deferred = todo({
			id: 3,
			subject: "Upload retry",
			takenBy: null,
			blockedBy: [2],
			deferred: {
				why: "Needs the client.",
				at: "2026-12-02T00:00:00.000Z",
				task: "beta",
				tasks: [{ id: 2, subject: "Build client" }],
			},
		});
		const board = { todos: [live, blocker, deferred], elsewhere: undefined };

		expect(
			activeBlockedTask(conversation({ task: "alpha", messages: [] }), board),
		).toBeNull();
		expect(
			activeBlockedTask(
				conversation({
					task: null,
					messages: [
						message(
							"agent",
							"## ⏸ Blocked beta: waiting on #2\n\nNeeds the client.",
						),
					],
				}),
				board,
			)?.id,
		).toBe(3);
	});

	it("renders historical [SPLATES BLOCKERS CLEARED] directives cleanly", () => {
		const view = render(
			<DirectiveLine directive="[SPLATES BLOCKERS CLEARED]" />,
		);
		expect(view.container.textContent).toContain(
			"Blockers cleared: merge is open again",
		);
	});
});
