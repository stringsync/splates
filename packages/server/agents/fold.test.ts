import { describe, expect, it } from "bun:test";
import type * as acp from "@agentclientprotocol/sdk";
import type { ConversationState } from "../conversations";
import { unused } from "../conversations/testing";
import { type AsyncTaskUpdate, foldBackground } from "./acp-extensions";
import { fold } from "./fold";
import { backgroundEnded, backgroundStarted } from "./testing";

describe("fold", () => {
	const state = (): ConversationState => ({
		id: "c",
		agent: "claude",
		task: null,
		lastTask: null,
		lastBase: null,
		lastCaller: null,
		title: null,
		name: null,
		status: "running",
		error: null,
		stoppedIdle: null,
		queue: null,
		messages: [],
		events: [],
		ask: null,
		settings: [],
		commands: [],
		createdAt: "2026-10-11T10:00:00.000Z",
		archived: false,
		archivedAt: null,
		archivedWith: null,
		pinned: false,
		parent: null,
		startedBy: null,
		skill: null,
		assigned: false,
		picking: false,
		autoPick: null,
		automatic: false,
		heldForTask: null,
		queuedTask: null,
		unread: false,
		seen: 0,
		read: null,
		visited: null,
		reminders: [],
		checkpoint: null,
		pausing: false,
		budgetStop: null,
		taking: "start",
		usage: unused(),
		background: [],
		signals: [],
		probes: [],
		artifacts: [],
	});
	const at = (secs: number) =>
		new Date(Date.parse("2026-10-11T10:00:00Z") + secs * 1000).toISOString();
	/** Folds each update into `into` in order, each at the time beside it. */
	const foldAll = (
		into: ConversationState,
		updates: [acp.SessionUpdate, string][],
	) => {
		for (const [update, when] of updates) {
			fold(into, update, when);
		}
	};

	it("keeps how full the context is, but not a subagent's", () => {
		const into = state();

		fold(into, { sessionUpdate: "usage_update", used: 10, size: 100 });
		fold(into, {
			sessionUpdate: "usage_update",
			used: 90,
			size: 100,
			_meta: { claudeCode: { parentToolUseId: "t1" } },
		});

		expect(into.usage).toEqual({
			...unused(),
			context: { used: 10, size: 100 },
		});
	});

	it("marks an agent that says its turn ended as one that comes back for what it leaves", () => {
		const into = state();

		fold(into, { sessionUpdate: "usage_update", used: 10, size: 100 });
		expect(into.wakes).toBeUndefined();

		fold(into, {
			sessionUpdate: "usage_update",
			used: 10,
			size: 100,
			_meta: { "_claude/origin": { kind: "human" } },
		});
		expect(into.wakes).toBe(true);
	});

	it("keeps each window of the plan Claude says, from any turn", () => {
		const into = state();
		const limited = (info: object, parent?: string): acp.SessionUpdate => ({
			sessionUpdate: "usage_update",
			used: 10,
			size: 100,
			_meta: {
				"_claude/rateLimit": info,
				...(parent === undefined
					? {}
					: { claudeCode: { parentToolUseId: parent } }),
			},
		});

		fold(
			into,
			limited({
				status: "allowed",
				unifiedWindows: {
					five_hour: { utilization: 0.42, resetsAt: 1_791_730_800 },
					seven_day: { utilization: 0.18, resetsAt: 1_792_000_000 },
				},
			}),
			at(0),
		);
		// Older CLIs name one window; a subagent's turn uses the same plan.
		fold(
			into,
			limited(
				{
					status: "allowed_warning",
					rateLimitType: "five_hour",
					utilization: 0.85,
					resetsAt: 1_791_730_800,
				},
				"t1",
			),
			at(60),
		);
		fold(into, limited({ status: "allowed" }), at(120));

		expect(into.usage.limits).toEqual([
			{
				window: "seven_day",
				used: 0.18,
				resets: "2026-10-14T17:46:40.000Z",
				at: at(0),
			},
			{
				window: "five_hour",
				used: 0.85,
				resets: "2026-10-11T15:00:00.000Z",
				at: at(60),
			},
		]);
	});

	it("keeps the skills and commands the agent last said it has", () => {
		const into = state();

		fold(into, {
			sessionUpdate: "available_commands_update",
			availableCommands: [{ name: "init", description: "Write a CLAUDE.md" }],
		});
		fold(into, {
			sessionUpdate: "available_commands_update",
			availableCommands: [
				{ name: "splates", description: "Land work on trunk" },
				{
					name: "code-review",
					description: "Review the diff",
					input: { hint: "low|medium|high" },
				},
			],
		});

		expect(into.commands).toEqual([
			{ name: "splates", description: "Land work on trunk", hint: null },
			{
				name: "code-review",
				description: "Review the diff",
				hint: "low|medium|high",
			},
		]);
	});

	it("keeps a command, its output, and how long it ran, as Claude sends them", () => {
		const into = state();
		const updates: acp.SessionUpdate[] = [
			{
				sessionUpdate: "tool_call",
				toolCallId: "t1",
				title: "Terminal",
				kind: "execute",
				status: "pending",
				content: [],
				rawInput: {},
			},
			{
				sessionUpdate: "tool_call_update",
				toolCallId: "t1",
				title: "bun test",
				rawInput: { command: "bun test" },
			},
			{
				sessionUpdate: "tool_call_update",
				toolCallId: "t1",
				content: [
					{ type: "content", content: { type: "text", text: "Run the tests" } },
				],
			},
			{
				sessionUpdate: "tool_call_update",
				toolCallId: "t1",
				status: "failed",
				content: [
					{
						type: "content",
						content: { type: "text", text: "```console\n1 fail\n```" },
					},
				],
			},
		];
		foldAll(
			into,
			updates.map((update, index) => [update, at(index * 10)]),
		);

		expect(into.messages[0]?.parts).toEqual([
			{
				type: "tool",
				id: "t1",
				title: "bun test",
				status: "failed",
				kind: "execute",
				command: "bun test",
				target: null,
				output: "1 fail",
				edits: [],
				paths: [],
				parent: null,
				at: at(0),
				until: at(30),
				flags: [],
				decision: null,
			},
		]);
		expect(into.messages[0]).toMatchObject({ at: at(0), until: at(30) });
	});

	it("folds Claude's compaction call into a part of its own, with the counts it says after it ends", () => {
		const into = state();
		const air = {
			jetbrains: { air: { version: 1, contextCompaction: { version: 1 } } },
		};
		foldAll(into, [
			[
				{
					sessionUpdate: "tool_call",
					toolCallId: "c1",
					title: "Compact conversation",
					kind: "think",
					status: "in_progress",
					_meta: air,
				},
				at(1),
			],
			[
				{
					sessionUpdate: "tool_call_update",
					toolCallId: "c1",
					status: "completed",
				},
				at(75),
			],
			[
				{
					sessionUpdate: "tool_call_update",
					toolCallId: "c1",
					_meta: {
						jetbrains: {
							air: {
								contextCompaction: {
									version: 1,
									trigger: "automatic",
									preTokens: 317_025,
									postTokens: 8_589,
									durationMs: 74_223,
								},
							},
						},
					},
				},
				at(76),
			],
		]);

		expect(into.messages[0]?.parts).toEqual([
			{
				type: "compaction",
				id: "c1",
				status: "completed",
				trigger: "automatic",
				before: 317_025,
				after: 8_589,
				summary: null,
				at: at(1),
				until: at(75),
			},
		]);
	});

	it("folds ACP's compaction updates into the same part, keeping the summary", () => {
		const into = state();
		const text = (value: string) => ({ type: "text" as const, text: value });
		foldAll(into, [
			[
				{
					sessionUpdate: "compaction_update",
					compactionId: "k1",
					status: "in_progress",
				},
				at(1),
			],
			[
				{
					sessionUpdate: "compaction_summary_chunk",
					compactionId: "k1",
					content: text("We fixed "),
				},
				at(2),
			],
			[
				{
					sessionUpdate: "compaction_summary_chunk",
					compactionId: "k1",
					content: text("the bug."),
				},
				at(3),
			],
			[
				{
					sessionUpdate: "compaction_update",
					compactionId: "k1",
					status: "completed",
				},
				at(4),
			],
		]);

		expect(into.messages[0]?.parts).toEqual([
			{
				type: "compaction",
				id: "k1",
				status: "completed",
				trigger: null,
				before: null,
				after: null,
				summary: "We fixed the bug.",
				at: at(1),
				until: at(4),
			},
		]);
	});

	it("streams a command's output and fails it on a nonzero exit, as Codex sends them", () => {
		const into = state();
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "x1",
			title: "wc -l note.txt",
			kind: "execute",
			status: "in_progress",
			rawInput: { command: ["wc", "-l", "note.txt"] },
		});
		fold(into, {
			sessionUpdate: "tool_call_update",
			toolCallId: "x1",
			_meta: { terminal_output_delta: { data: "no such file\n" } },
		});
		fold(into, {
			sessionUpdate: "tool_call_update",
			toolCallId: "x1",
			status: "completed",
			_meta: { terminal_exit: { exit_code: 1 } },
		});

		expect(into.messages[0]?.parts[0]).toMatchObject({
			command: "wc -l note.txt",
			output: "no such file\n",
			exitCode: 1,
			status: "failed",
		});
	});

	it("keeps a command from CommandLine, as Antigravity sends it", () => {
		const into = state();
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "x1",
			title: "run_command",
			kind: "execute",
			status: "in_progress",
			rawInput: { CommandLine: "splates task list", WaitMsBeforeAsync: 5000 },
		});
		fold(into, {
			sessionUpdate: "tool_call_update",
			toolCallId: "x1",
			status: "completed",
			rawOutput: "ok\n",
		});

		expect(into.messages[0]?.parts[0]).toMatchObject({
			command: "splates task list",
			output: "ok\n",
			status: "completed",
		});
	});

	it("ignores a blank CommandLine", () => {
		const into = state();
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "x1",
			title: "run_command",
			kind: "execute",
			status: "in_progress",
			rawInput: { CommandLine: "   " },
		});

		expect(into.messages[0]?.parts[0]).toMatchObject({
			command: null,
		});
	});

	it("keeps streamed output and a successful exit through later updates", () => {
		const into = state();
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "x1",
			title: "bun test",
			kind: "execute",
			status: "in_progress",
		});
		fold(into, {
			sessionUpdate: "tool_call_update",
			toolCallId: "x1",
			_meta: { terminal_output_delta: { data: "Starting\n" } },
		});
		fold(into, {
			sessionUpdate: "tool_call_update",
			toolCallId: "x1",
			_meta: { terminal_output_delta: { data: "1 pass\n" } },
		});
		expect(into.messages[0]?.parts[0]).toMatchObject({
			output: "Starting\n1 pass\n",
			status: "in_progress",
		});
		fold(into, {
			sessionUpdate: "tool_call_update",
			toolCallId: "x1",
			_meta: { terminal_exit: { exit_code: 0 } },
		});
		fold(into, {
			sessionUpdate: "tool_call_update",
			toolCallId: "x1",
			status: "completed",
		});
		expect(into.messages[0]?.parts[0]).toMatchObject({
			output: "Starting\n1 pass\n",
			exitCode: 0,
			status: "completed",
		});
	});

	it("keeps the type and model a subagent call asks for, as Claude's Agent tool sends them", () => {
		const into = state();
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "a1",
			title: "Map the cards",
			kind: "think",
			status: "in_progress",
			rawInput: {
				description: "Map the cards",
				prompt: "Find the cards",
				subagent_type: "Explore",
				model: "haiku",
			},
		});
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "a2",
			title: "Fix it",
			kind: "think",
			status: "in_progress",
			rawInput: { description: "Fix it", prompt: "Fix the bug" },
		});

		expect(into.messages[0]?.parts).toMatchObject([
			{ subagent: { type: "Explore", model: "haiku" } },
			{ subagent: { type: null, model: null } },
		]);
	});

	it("keeps what a call searches for or fetches, as its input names it", () => {
		const into = state();
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "g1",
			title: "grep",
			kind: "search",
			rawInput: { pattern: "fold\\(" },
		});
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "f1",
			title: "Fetch",
			kind: "fetch",
			rawInput: { url: "https://example.com" },
		});

		expect(
			into.messages[0]?.parts.map((part) =>
				part.type === "tool" ? part.target : null,
			),
		).toEqual(["fold\\(", "https://example.com"]);
	});

	it("keeps an edit's file and its change", () => {
		const into = state();
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "w1",
			title: "Write note.txt",
			kind: "edit",
			locations: [{ path: "/repo/note.txt" }],
		});
		fold(into, {
			sessionUpdate: "tool_call_update",
			toolCallId: "w1",
			status: "completed",
			content: [
				{ type: "diff", path: "/repo/note.txt", oldText: "hi", newText: "HI" },
			],
		});

		expect(into.messages[0]?.parts[0]).toMatchObject({
			paths: ["/repo/note.txt"],
			edits: [{ path: "/repo/note.txt", old: "hi", new: "HI" }],
		});
	});

	it("files a subagent's tool calls under its own, and leaves out its words", () => {
		const into = state();
		const under = { claudeCode: { parentToolUseId: "a1" } };
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "a1",
			title: "Find the callers",
			kind: "think",
		});
		fold(into, {
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "Searching." },
			_meta: under,
		});
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "g1",
			title: "grep fold",
			kind: "search",
			_meta: under,
		});

		expect(
			into.messages[0]?.parts.map((part) =>
				part.type === "tool" ? [part.id, part.parent] : part.type,
			),
		).toEqual([
			["a1", null],
			["g1", "a1"],
		]);
	});

	it("files a subagent's calls under its own after the agent replied, and in a later turn", () => {
		const into = state();
		const under = { claudeCode: { parentToolUseId: "a1" } };
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "a1",
			title: "Find the callers",
			kind: "think",
		});
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "g1",
			title: "grep fold",
			kind: "search",
			_meta: under,
		});
		fold(into, {
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "Started it." },
		});
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "g2",
			title: "grep agentTurn",
			kind: "search",
			_meta: under,
		});
		into.messages.push({
			role: "user",
			parts: [{ type: "text", text: "Anything yet?" }],
			plan: null,
			at: null,
			until: null,
		});
		fold(into, {
			sessionUpdate: "tool_call",
			toolCallId: "r1",
			title: "Read conversations.ts",
			kind: "read",
			_meta: under,
		});

		expect(
			into.messages.map((message) =>
				message.parts.map((part) =>
					part.type === "tool" ? part.id : part.type,
				),
			),
		).toEqual([["a1", "g1", "g2", "r1", "text"], ["text"]]);
	});

	it("keeps when the agent began saying something, not when it went on", () => {
		const into = state();
		foldAll(into, [
			[
				{
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "Now " },
				},
				at(0),
			],
			[
				{
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "the fix." },
				},
				at(3),
			],
		]);

		expect(into.messages[0]?.parts).toEqual([
			{ type: "text", text: "Now the fix.", at: at(0) },
		]);
	});

	it("starts new words after a command it waited on in the background finishes", () => {
		const into = state();
		const said = (text: string): acp.SessionUpdate => ({
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text },
		});
		const background = (update: acp.SessionUpdate, when: string) =>
			foldBackground(into, update as unknown as AsyncTaskUpdate, when);
		background(backgroundStarted("b1", "splates merge", "t1"), at(0));
		fold(into, said("Merging."), at(1));
		background(backgroundEnded("b1", "completed"), at(5));
		fold(into, said("## Merged "), at(7));
		// Said again, it ended long ago: the words after it run on.
		background(backgroundEnded("b1", "completed"), at(7));
		fold(into, said("task onto main"), at(8));

		expect(
			into.messages[0]?.parts.flatMap((part) =>
				part.type === "text" ? [{ text: part.text, at: part.at }] : [],
			),
		).toEqual([
			{ text: "Merging.", at: at(1) },
			{ text: "## Merged task onto main", at: at(7) },
		]);
	});

	it("starts a paragraph for each new message, as Codex says them back to back", () => {
		const into = state();
		const chunk = (text: string, messageId: string): acp.SessionUpdate => ({
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text },
			messageId,
		});
		foldAll(into, [
			[chunk("Checking the ", "m1"), at(0)],
			[chunk("tests.", "m1"), at(1)],
			[chunk("They pass.", "m2"), at(2)],
		]);

		expect(into.messages[0]?.parts).toEqual([
			{
				type: "text",
				text: "Checking the tests.\n\nThey pass.",
				at: at(0),
				message: "m2",
			},
		]);
	});

	it("keeps the plan as last sent, and when a thought began", () => {
		const into = state();
		fold(
			into,
			{
				sessionUpdate: "agent_thought_chunk",
				content: { type: "text", text: "Hmm" },
			},
			at(0),
		);
		fold(
			into,
			{
				sessionUpdate: "plan",
				entries: [
					{ content: "Read", priority: "high", status: "completed" },
					{ content: "Write", priority: "high", status: "in_progress" },
				],
			},
			at(5),
		);

		expect(into.messages[0]).toMatchObject({
			parts: [{ type: "thought", text: "Hmm", at: at(0) }],
			plan: [
				{ text: "Read", status: "completed" },
				{ text: "Write", status: "in_progress" },
			],
			until: at(5),
		});
	});
});
