import { describe, expect, it } from "bun:test";
import type { Entry } from "../conversations";
import type { Log } from "../storage";
import { taskLog } from "./task-log";

describe("taskLog", () => {
	it("parses (chosen) picks, amendments, and option or custom-text overturns from conversation replies", async () => {
		const log = fakeLog([
			start(),
			{ kind: "prompt", text: "build alpha", at: at(1) },
			agentText(
				[
					"1. Which name?",
					"   - (a) gain (chosen)",
					"   - (b) level",
					"2. Which unit?",
					"   - (a) decibels (chosen)",
					"   - (b) ratio",
					"3. Which curve?",
					"   - (a) linear (chosen)",
					"   - (b) log",
					"4. Which color?",
					"   - (a) slate (chosen)",
					"   - (b) indigo",
					"5. Any other notes?",
				].join("\n"),
				2,
			),
			{
				kind: "prompt",
				at: at(3),
				text: [
					"> **Which name?**",
					"",
					"- (a) gain",
					"",
					"> **Which unit?**",
					"",
					"- (a) decibels",
					"",
					"keep it lowercase",
					"",
					"> **Which curve?**",
					"",
					"- (b) log",
					"",
					"> **Which color?**",
					"",
					"use warm gray instead",
					"",
					"> **Any other notes?**",
					"",
					"none",
				].join("\n"),
			},
			agentText("Done.", 4),
		]);

		const result = await taskLog(log, at(0), at(10));

		expect(result).toMatchObject({
			questionsAsked: 5,
			picksAsked: 4,
			picksOverturned: 2,
			picksAmended: 1,
			decisions: [
				{ number: "1", text: "Which name?", size: null, ended: "kept" },
				{ number: "2", text: "Which unit?", size: null, ended: "amended" },
				{ number: "3", text: "Which curve?", size: null, ended: "overturned" },
				{ number: "4", text: "Which color?", size: null, ended: "overturned" },
				{ number: "5", text: "Any other notes?", size: null, ended: null },
			],
		});
	});

	it("parses Plan approvals with quoted answers and detects first-try Plan rubber-stamps", async () => {
		const cleanLog = fakeLog([
			start(),
			{ kind: "prompt", text: "plan alpha", at: at(1) },
			agentText(
				[
					"## 📝 Plan: Add gain control",
					"",
					"Adds a gain slider.",
					"",
					"1. Which default?",
					"   - (a) 0 dB (chosen)",
					"   - (b) -6 dB",
				].join("\n"),
				2,
			),
			{
				kind: "prompt",
				at: at(3),
				text: [
					"Approve: Add gain control",
					`Plan from ${at(2)}`,
					"",
					"> **Which default?**",
					"",
					"- (a) 0 dB",
				].join("\n"),
			},
			agentText("Built it.", 4),
		]);

		const clean = await taskLog(cleanLog, at(0), at(10));
		expect(clean).toMatchObject({
			questionsAsked: 1,
			picksAsked: 1,
			picksOverturned: 0,
			picksAmended: 0,
			planApprovedFirstTry: true,
		});

		const revisedLog = fakeLog([
			start(),
			{ kind: "prompt", text: "plan alpha", at: at(1) },
			agentText("## 📝 Plan: Add gain control\n\nAdds a gain slider.", 2),
			{
				kind: "prompt",
				at: at(3),
				text: `Not yet: Add gain control\nPlan from ${at(2)}\n\nMake it a knob instead.`,
			},
			agentText("## 📝 Plan: Add gain knob\n\nAdds a gain knob.", 4),
			{
				kind: "prompt",
				at: at(5),
				text: `Approve: Add gain knob\nPlan from ${at(4)}`,
			},
			agentText("Built it.", 6),
		]);

		const revised = await taskLog(revisedLog, at(0), at(10));
		expect(revised).toMatchObject({
			planApprovedFirstTry: false,
		});
	});

	it("marks a Plan with an overturned or amended pick as not first-try rubber-stamped, and ignores bounced turns", async () => {
		const log = fakeLog([
			start(),
			{ kind: "prompt", text: "plan alpha", at: at(1) },
			agentText(
				"## 📝 Plan: Bad card\n\n1. Which?\n   - (a) one (chosen)\n   - (b) two",
				2,
			),
			{
				kind: "prompt",
				at: at(3),
				text: "[SPLATES CARD CHECK] fix formatting",
			},
			agentText(
				"## 📝 Plan: Good card\n\n1. Which?\n   - (a) one (chosen)\n   - (b) two",
				4,
			),
			{
				kind: "prompt",
				at: at(5),
				text: [
					"Approve: Good card",
					`Plan from ${at(4)}`,
					"",
					"> **Which?**",
					"",
					"- (b) two",
				].join("\n"),
			},
			agentText("Built it.", 6),
		]);

		const result = await taskLog(log, at(0), at(10));
		expect(result).toMatchObject({
			questionsAsked: 1,
			picksAsked: 1,
			picksOverturned: 1,
			planApprovedFirstTry: false,
		});
	});

	it("detects first-try Ready to merge rubber-stamps versus requested changes", async () => {
		const cleanLog = fakeLog([
			start(),
			{ kind: "prompt", text: "build alpha", at: at(1) },
			agentText("## 🔍 Ready to merge alpha onto main\n\nAdds gain.", 2),
			{ kind: "prompt", text: "[SPLATES MERGE]", at: at(3) },
			agentText("## ✅ Merged alpha onto main", 4),
		]);
		expect(await taskLog(cleanLog, at(0), at(10))).toMatchObject({
			reviewRounds: 1,
			reviewApprovedFirstTry: true,
		});

		const changedLog = fakeLog([
			start(),
			{ kind: "prompt", text: "build alpha", at: at(1) },
			agentText("## 🔍 Ready to merge alpha onto main\n\nAdds gain.", 2),
			{ kind: "prompt", text: "Rename the label to Volume first.", at: at(3) },
			agentText(
				"## 🔍 Ready to merge alpha onto main\n\nRenamed to Volume.",
				4,
			),
			{ kind: "prompt", text: "[SPLATES MERGE]", at: at(5) },
			agentText("## ✅ Merged alpha onto main", 6),
		]);
		expect(await taskLog(changedLog, at(0), at(10))).toMatchObject({
			reviewRounds: 2,
			reviewApprovedFirstTry: false,
		});
	});

	it("counts only changed lines on full-file edit payloads instead of full-file length", async () => {
		const lines = Array.from(
			{ length: 200 },
			(_, i) => `const line${i} = ${i};`,
		);
		const singleEdit = [...lines];
		singleEdit[40] = "const line40 = 400;";
		singleEdit[41] = "const line41 = 410;";

		const multiEdit = [...lines];
		multiEdit[5] = "const line5 = 50;";
		multiEdit[180] = "const line180 = 1800;";

		const log = fakeLog([
			start("antigravity"),
			{ kind: "prompt", text: "edit alpha", at: at(1) },
			editTool("/repo/a.ts", lines.join("\n"), singleEdit.join("\n"), 2),
			editTool("/repo/b.ts", lines.join("\n"), multiEdit.join("\n"), 3),
			editTool("/repo/new.ts", null, "a\nb\nc", 4),
			editTool("/repo/SPLATES.md", "old\nplan", "new\nplan", 5),
		]);

		const result = await taskLog(log, at(0), at(10));
		// singleEdit: 2 old + 2 new = 4; multiEdit: 2 old + 2 new = 4; new.ts: 3; SPLATES.md: ignored.
		expect(result?.editedLines).toBe(11);
	});
});

function fakeLog(entries: Entry[]): Log<Entry> {
	return {
		key: "test.jsonl",
		exists: async () => true,
		append: async () => {},
		replay: async () => entries,
		first: async () => entries[0] ?? null,
		compact: async () => {},
		rotate: async () => null,
		segments: async () => [],
		replaySegment: async () => [],
		dropSegment: async () => {},
		remove: async () => {},
	};
}

function at(seconds: number): string {
	return new Date(
		Date.parse("2026-12-08T10:00:00.000Z") + seconds * 1000,
	).toISOString();
}

function start(agent = "antigravity"): Entry {
	return {
		kind: "start",
		id: "c1",
		agent,
		task: "alpha",
		createdAt: at(0),
	};
}

function agentText(text: string, seconds: number): Entry {
	return {
		kind: "update",
		at: at(seconds),
		update: {
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text },
		},
	};
}

function editTool(
	path: string,
	oldText: string | null,
	newText: string,
	seconds: number,
): Entry {
	return {
		kind: "update",
		at: at(seconds),
		update: {
			sessionUpdate: "tool_call",
			toolCallId: `edit-${seconds}`,
			title: "edit_file",
			kind: "edit",
			status: "completed",
			content: [{ type: "diff", path, oldText, newText }],
		},
	};
}
