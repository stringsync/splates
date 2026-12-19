import { describe, expect, it } from "bun:test";
import {
	conversationHandOffReference,
	eventReference,
	handOffReference,
	quotaHandOffReference,
	scheduleReference,
	taskReference,
} from "@splates/server/plans";
import {
	handOffLines,
	serverToldLines,
	workflowPromptLines,
} from "./server-messages";

const board: Parameters<typeof serverToldLines>[1] = {
	lanes: [],
	todos: [
		{ id: 7, subject: "Fix upload" } as never,
		{ id: 8, subject: "Sort events" } as never,
	],
};

function words(text: string) {
	return serverToldLines(text, board, null)[0]?.words;
}

describe("server-authored message lines", () => {
	it("names an automation's event or schedule, keeping its full prompt on hover", () => {
		const event = `${eventReference("task.created", [7], null)}\n\nCheck the new task.`;
		expect(words(event)).toEqual([
			"Automation",
			{ kind: "automation", name: "task.created #7" },
		]);
		expect(serverToldLines(event, board, null)[0]?.title).toBe(event);

		expect(words(`${scheduleReference("3")}\n\nReview the week.`)).toEqual([
			"Scheduled run",
			{ kind: "automation", name: "automation 3", scheduled: true },
		]);
	});

	it("names the todos a sort an older server asked about", () => {
		expect(words("[SPLATES SORT #7 #8]")).toEqual([
			"Sort",
			{
				kind: "todos",
				todos: [
					{ id: 7, subject: "Fix upload" },
					{ id: 8, subject: "Sort events" },
				],
			},
		]);
	});

	it("collapses only unedited manual handoffs into a conversation link", () => {
		const id = "550e8400-e29b-41d4-a716-446655440000";

		const prompts = [
			conversationHandOffReference(id, null),
			conversationHandOffReference(id, "login"),
			conversationHandOffReference(id, "login").replaceAll("\n", "\r\n"),
		];
		const link = [["Handed off from", { kind: "conversation" as const, id }]];
		expect(
			prompts.map((prompt) =>
				handOffLines(prompt, null)?.map((line) => line.words),
			),
		).toEqual([link, link, link]);
		expect(
			prompts.map((prompt) => handOffLines(`${prompt} Check the tests.`, null)),
		).toEqual([null, null, null]);
	});

	it("names a dispatched, restarted or handed-off task", () => {
		expect(words(`${taskReference("fix-it")}\n\nTake it from here.`)).toEqual([
			"Started",
			{ kind: "task", task: "fix-it" },
		]);
		expect(words("[SPLATES TASK #7]")).toEqual([
			"Resumed",
			{ kind: "todo", id: 7, subject: "Fix upload" },
		]);
		const handoff = handOffReference(
			"fix-it",
			"/tmp/with spaces/conversations/c-2/transcript.md",
		);
		expect(words(handoff)).toEqual([
			"Restarted",
			{ kind: "task", task: "fix-it" },
		]);
		expect(handOffLines(handoff, null)?.[0]?.words).toEqual([
			"Handed off from",
			{ kind: "conversation", id: "c-2" },
		]);
		expect(handOffLines(handoff, null)?.[0]?.title).toBe(handoff);

		const legacy = (path: string) =>
			`This conversation continues one handed off from another agent. What was said and done last is in ${path}: read its end before going on.`;
		const chatHandoff = legacy(
			"/home/me/.splates/conversations/c-1/transcript.md",
		);
		expect(handOffLines(chatHandoff, null)?.[0]?.words).toEqual([
			"Handed off from",
			{ kind: "conversation", id: "c-1" },
		]);
		expect(handOffLines(chatHandoff, null)?.[0]?.title).toBe(chatHandoff);

		const bare = legacy("/tmp/transcript.md");
		expect(handOffLines(bare, null)?.[0]?.words).toEqual(["Handoff"]);
		expect(
			handOffLines(handOffReference("fix-it", "transcript.md"), null)?.[0]
				?.words,
		).toEqual(["Handoff", { kind: "task", task: "fix-it" }]);

		const quotaTask = quotaHandOffReference(
			"fix-it",
			"/repo/.git/splates/conversations/c-3/transcript.md",
			"Claude",
		);
		expect(words(quotaTask)).toEqual([
			"Handed off from",
			{ kind: "conversation", id: "c-3" },
			"(Claude out of quota)",
		]);

		const quotaChat = quotaHandOffReference(
			null,
			"/repo/.git/splates/conversations/c-4/transcript.md",
			"Codex",
		);
		expect(words(quotaChat)).toEqual([
			"Handed off from",
			{ kind: "conversation", id: "c-4" },
			"(Codex out of quota)",
		]);
	});

	it("shows a historical wait completion as a plain told line", () => {
		expect(words("[SPLATES WAIT COMPLETE]")).toEqual([
			"Told agent “[SPLATES WAIT COMPLETE]”",
		]);
	});

	it("gives an unrecognized server prompt a line rather than a user bubble", () => {
		const text = "A server prompt the page does not know yet.";
		expect(words(text)).toEqual([
			"Told agent “A server prompt the page does not know yet”",
		]);
		expect(words(`${"word ".repeat(30)}\nsecond line`)?.[0]).toMatch(
			/^Told agent “word .*…”$/u,
		);
		expect(serverToldLines(text, board, null)[0]?.title).toBe(text);
	});

	it("formats workflow start and manual step completion prompts without raw UUIDs", () => {
		const runId = "550e8400-e29b-41d4-a716-446655440000";
		const startPrompt = `Start workflow run \`${runId}\` (beta-graduation). Inspect the active step with \`splates workflow current --run ${runId}\` and begin.`;
		expect(words(startPrompt)).toEqual(["Started workflow beta-graduation"]);
		expect(serverToldLines(startPrompt, board, null)[0]?.title).toBe(
			startPrompt,
		);

		const wakePrompt = `[SPLATES WORKFLOW ${runId}] Marked step 3 (Human sign-off) done. Note: Approved in dashboard Continue with step 4 (Record verification & merge) via \`splates workflow current --run ${runId}\`.`;
		expect(words(wakePrompt)).toEqual(["Marked step 3 (Human sign-off) done"]);
		expect(serverToldLines(wakePrompt, board, null)[0]?.title).toBe(wakePrompt);

		const donePrompt = `[SPLATES WORKFLOW ${runId}] Marked the active external step done. The workflow run is now complete.`;
		expect(words(donePrompt)).toEqual(["Marked the active external step done"]);

		expect(workflowPromptLines(startPrompt, null)?.[0]?.words).toEqual([
			"Started workflow beta-graduation",
		]);
		expect(workflowPromptLines(wakePrompt, null)?.[0]?.words).toEqual([
			"Marked step 3 (Human sign-off) done",
		]);
		expect(workflowPromptLines("Just a normal user message", null)).toBeNull();
	});
});
