import "./register-dom";
import { describe, expect, it } from "bun:test";
import type { Need, Needing } from "@splates/server/plans/browser";
import { questions } from "@splates/server/plans/testing";
import {
	automated,
	isHostOf,
	nestRows,
	nextNeedingYou,
	nextWaiting,
	rowsOf,
	shownIn,
	waitsOnYou,
} from "./conversation-rows";
import { nest } from "./parts";
import { conversation, details } from "./testing";

describe("conversation rows", () => {
	const asking: Need = {
		kind: "waiting",
		why: "questions",
		subject: "Which way?",
		since: null,
		questions: questions("# t\n\n## Blocked\n\n- [ ] 1. Which way?\n"),
	};
	const row = (id: string | null, task: string | null = null): Needing => ({
		conversation: id === null ? null : conversation({ id }),
		task: task === null ? null : details({ task }),
		need: { kind: "idle" },
	});
	const host = row("c1");
	const external = row(null, "beta");
	const part = row("c2");

	it("lists an automation's run among the rest by recency, started by hand or not", () => {
		const scheduled = conversation({
			id: "g",
			automation: "2",
			createdAt: "2026-10-23T09:00:00.000Z",
		});
		const hooked = conversation({
			id: "h",
			automation: "3",
			createdAt: "2026-10-23T10:00:00.000Z",
		});
		const mine = conversation({
			id: "m",
			createdAt: "2026-10-23T11:00:00.000Z",
		});
		expect([scheduled, hooked, mine].map(automated)).toEqual([
			true,
			true,
			false,
		]);
		expect(
			rowsOf([], [mine, scheduled, hooked]).map(
				(each) => each.conversation?.id,
			),
		).toEqual(["m", "h", "g"]);
	});

	it("waits on you for no task an agent outside the page asks on, which asks in its own session", () => {
		expect(waitsOnYou({ ...external, need: asking })).toBe(false);
		expect(waitsOnYou({ ...host, need: asking })).toBe(true);
	});

	it("leaves out an external agent's task, the rows it holds in its place", () => {
		expect(
			shownIn([
				{
					row: host,
					parts: [{ row: external, parts: [{ row: part, parts: [] }] }],
				},
			]),
		).toEqual([{ row: host, parts: [{ row: part, parts: [] }] }]);
	});

	it("leaves out an agent handed out once it has exited, unless it asks or hosts one", () => {
		// each row made once: a conversation is stamped with when it was made,
		// so the same row made twice can differ by a millisecond
		const gone = (id: string, need: Need = { kind: "idle" }): Needing => ({
			...row(id),
			conversation: conversation({ id, status: "stopped" }),
			need,
		});
		const [top, idle, asks, hosts] = [
			gone("top"),
			gone("a"),
			gone("b", asking),
			gone("c"),
		];
		expect(
			shownIn([
				{
					row: top,
					parts: [
						{ row: idle, parts: [] },
						{ row: asks, parts: [] },
						{ row: hosts, parts: [{ row: part, parts: [] }] },
					],
				},
			]),
		).toEqual([
			{
				row: top,
				parts: [
					{ row: asks, parts: [] },
					{ row: hosts, parts: [{ row: part, parts: [] }] },
				],
			},
		]);
	});
	it("preserves first-host precedence, explicit roots and cycle recovery", () => {
		const tasks = [
			details({ task: "alpha" }),
			details({ task: "beta", base: "task/alpha", caller: "other" }),
		];
		const rows = rowsOf(tasks, [
			conversation({ id: "other", lastTask: "other" }),
			conversation({ id: "host", task: "alpha", lastTask: "alpha" }),
			conversation({ id: "part", task: "beta", lastTask: "beta" }),
			conversation({ id: "root", lastTask: "beta", parent: { id: null } }),
			conversation({ id: "cycle-one", parent: { id: "cycle-two" } }),
			conversation({ id: "cycle-two", parent: { id: "cycle-one" } }),
		]);
		expect(nestRows(tasks, rows)).toEqual(
			nest(rows, (host, part) => isHostOf(tasks, host, part)),
		);
	});

	const at = (id: string, task: string | null, need: Need): Needing => ({
		conversation: conversation({ id, task }),
		task: null,
		need,
	});
	const done: Need = { kind: "idle" };
	const rows = [
		at("open", "lane-a", done),
		at("other", "fix-b", asking),
		at("mate", "lane-a-more", asking),
		at("loose", null, asking),
	];
	const taken = { "lane-a": 1, "lane-a-more": 1 };

	it("opens next, on ⌥⌘M, one waiting on the open one's lane before those ahead of it", () => {
		expect(nextWaiting(rows, "open", taken)?.conversation?.id).toBe("mate");
	});

	it("keeps the list's order for ⌥⌘M off a lane, or with none of its lane waiting", () => {
		expect(nextWaiting(rows, "open", {})?.conversation?.id).toBe("other");
		expect(nextWaiting(rows, "loose", taken)?.conversation?.id).toBe("other");
		const waitless = rows.map((row) =>
			row.conversation?.id === "mate" ? { ...row, need: done } : row,
		);
		expect(nextWaiting(waitless, "open", taken)?.conversation?.id).toBe(
			"other",
		);
	});

	it("offers the next conversation waiting on you only once the open one needs nothing", () => {
		const waiting = (id: string): Needing => ({ ...row(id), need: asking });
		const rows = [row("open"), row("idle"), waiting("next")];
		expect(nextNeedingYou(rows, "open", {})?.conversation?.id).toBe("next");
		const stillAsking = [waiting("open"), waiting("next")];
		expect(nextNeedingYou(stillAsking, "open", {})).toBeUndefined();
		expect(
			nextNeedingYou([row("open"), row("idle")], "open", {}),
		).toBeUndefined();
	});
});
