import {
	answerIn,
	besides,
	isEmpty,
	overruleMatches,
	overruleOf,
	type Question,
	stretches,
} from "../plans";
import type { DecisionOutcome, DecisionRecord } from "./types";

/**
 * Matches plan decision reply headers (mirrors `conversations/decision.ts`
 * locally so `decisions/` never forms a circular import with `conversations/`).
 */
const PLAN_DECISION =
	/^(Approve & review|Approve & start|Approve plan|Approve|Not yet|Request changes)(?:: *([^\n]*))?(?:\nPlan from ([^\n]+))?(?:\n\n|$)/i;

/** Matches explicit `- Decision: ...` or `Decision: ...` bullets in SPLATES.md. */
const TASK_DECISION_LINE =
	/^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?Decision:(?:\*\*)?[ \t]+(.+)$/i;

/** Matches inline markdown images/HTML embeds (`![alt](/path/to/file)`). */
const INLINE_MEDIA = /!\[[^\]]*\]\(([^)\s]+)\)/g;

/** Input to `extractConversationReplyDecisions`. */
interface ReplyExtractionInput {
	conversationId: string;
	project: string;
	task: string | null;
	at: string;
	agentText: string;
	userText: string;
	messageIndex: number;
}

/** Input to `extractFinishedTaskDecisions`. */
interface FinishedExtractionInput {
	project: string;
	key: string;
	task: string | null;
	endedAt: string;
	planText: string;
}

/** Input to `extractConversationLogDecisions`. */
interface LogExtractionInput {
	project: string;
	conversationId: string;
	lines: readonly string[];
}

/**
 * Extracts question-card and plan-card decisions from one user reply paired
 * with the preceding agent turn. Returns an empty array when the reply does
 * not answer any question or plan card.
 */
export function extractConversationReplyDecisions(
	input: ReplyExtractionInput,
): DecisionRecord[] {
	const userText = input.userText.replace(/\r\n/g, "\n").trim();
	const agentText = input.agentText.replace(/\r\n/g, "\n").trim();
	if (userText === "" || agentText === "") {
		return [];
	}

	const atMs = parseTimestampMs(input.at);
	const visualRefs = extractVisualRefs(agentText);
	const results: DecisionRecord[] = [];
	const parts = stretches(agentText);

	const overrule = overruleOf(userText);
	if (overrule !== null) {
		const decidedCards = parts.flatMap((part) =>
			part.type === "decided" ? [part.decided] : [],
		);
		let cardIndex = 0;
		for (const card of decidedCards) {
			if (!overruleMatches(card, userText)) {
				cardIndex += 1;
				continue;
			}
			const extraNote = besides(overrule.body, card.questions).trim();
			card.questions.forEach((question, qIndex) => {
				const answer = answerIn(overrule.body, question);
				const chosenKeys = question.choices
					.filter((choice) => choice.chosen)
					.map((choice) => choice.key);
				const chosenText = formatPicks(question, chosenKeys);
				const pickedText =
					answer === null ? "" : formatPicks(question, answer.picks);
				const words =
					answer !== null && answer.words.trim() !== ""
						? answer.words.trim()
						: extraNote !== ""
							? extraNote
							: answer === null
								? overrule.body
								: "";
				const userAnswer = [pickedText, words]
					.filter((piece) => piece !== "")
					.join("\n")
					.trim();
				if (userAnswer === "") {
					return;
				}
				results.push({
					id: `overrule:${input.conversationId}:${input.messageIndex}:c${cardIndex}:q${qIndex}`,
					at: input.at,
					atMs,
					project: input.project,
					task: input.task,
					kind: "question",
					source: "conversation",
					outcome: "overturned",
					question: question.text.trim(),
					agentPick: chosenText === "" ? null : chosenText,
					userAnswer,
					visualRefs,
				});
			});
			cardIndex += 1;
		}
		return results;
	}

	const questions: Question[] = [];
	let planTitle: string | null = null;
	let planGoal: string | null = null;
	for (const part of parts) {
		if (part.type === "questions") {
			questions.push(...part.questions);
		} else if (part.type === "plan") {
			planTitle = part.plan.title;
			planGoal = extractPlanGoal(part.plan.body);
			for (const nested of stretches(part.plan.body)) {
				if (nested.type === "questions") {
					questions.push(...nested.questions);
				}
			}
		}
	}

	const planHeader = parsePlanHeader(userText);
	const replyBody =
		planHeader === null
			? userText
			: userText.slice(planHeader.headerLength).trim();

	if (questions.length > 0 && replyBody !== "") {
		questions.forEach((question, qIndex) => {
			const answer = answerIn(replyBody, question);
			if (answer === null || isEmpty(answer)) {
				return;
			}
			const chosenKeys = question.choices
				.filter((choice) => choice.chosen)
				.map((choice) => choice.key);
			const chosenText = formatPicks(question, chosenKeys);
			const pickedText = formatPicks(question, answer.picks);
			const userAnswer = [pickedText, answer.words.trim()]
				.filter((piece) => piece !== "")
				.join("\n")
				.trim();
			if (userAnswer === "") {
				return;
			}
			const outcome = classifyQuestionOutcome(
				chosenKeys,
				answer.picks,
				answer.words,
			);
			results.push({
				id: `conv:${input.conversationId}:${input.messageIndex}:q${qIndex}`,
				at: input.at,
				atMs,
				project: input.project,
				task: input.task,
				kind: "question",
				source: "conversation",
				outcome,
				question: question.text.trim(),
				agentPick: chosenText === "" ? null : chosenText,
				userAnswer,
				visualRefs,
			});
		});
	}

	if (
		planHeader !== null &&
		(planTitle !== null || planHeader.title !== null)
	) {
		const extra = besides(replyBody, questions).trim();
		const note = extra !== "" ? extra : questions.length === 0 ? replyBody : "";
		const label =
			planHeader.action === "revise"
				? "Not yet"
				: planHeader.action === "review"
					? "Approve & review"
					: "Approve";
		const userAnswer = note !== "" ? `${label}: ${note}` : label;
		const outcome: DecisionOutcome =
			planHeader.action === "revise"
				? "revised"
				: planHeader.action === "review"
					? "review"
					: note !== ""
						? "amended"
						: "approved";
		results.push({
			id: `plan:${input.conversationId}:${input.messageIndex}`,
			at: input.at,
			atMs,
			project: input.project,
			task: input.task,
			kind: "plan",
			source: "conversation",
			outcome,
			question: `Plan: ${planHeader.title ?? planTitle ?? ""}`.trim(),
			agentPick: planGoal,
			userAnswer,
			visualRefs,
		});
	}

	return results;
}

/**
 * Extracts explicit `- Decision: ...` bullets from a finished task's
 * `SPLATES.md` text so task-level choices become searchable prior art.
 */
export function extractFinishedTaskDecisions(
	input: FinishedExtractionInput,
): DecisionRecord[] {
	const atMs = parseTimestampMs(input.endedAt);
	const results: DecisionRecord[] = [];
	const lines = input.planText.replace(/\r\n/g, "\n").split("\n");
	let heading: string | null = null;
	let index = 0;

	for (const line of lines) {
		if (heading === null) {
			const h1 = /^#\s+(.+)$/.exec(line.trim());
			if (h1 !== null) {
				heading = (h1[1] as string).trim();
			}
		}
		const match = TASK_DECISION_LINE.exec(line);
		if (match === null) {
			continue;
		}
		const body = (match[1] as string).trim();
		if (body === "") {
			continue;
		}
		const taskName = input.task ?? heading;
		results.push({
			id: `finished:${input.project}:${input.key}:${index}`,
			at: input.endedAt,
			atMs,
			project: input.project,
			task: taskName,
			kind: "task-decision",
			source: "finished",
			outcome: "recorded",
			question:
				taskName !== null
					? `${taskName}: ${decisionSubject(body)}`
					: decisionSubject(body),
			agentPick: null,
			userAnswer: body,
			visualRefs: [],
		});
		index += 1;
	}
	return results;
}

/**
 * Parses one JSONL line from `~/.splates/trust-decisions.jsonl` (read-only)
 * into a permanent `DecisionRecord`, or null for malformed/empty lines.
 */
export function parseTrustDecisionLine(line: string): DecisionRecord | null {
	const trimmed = line.trim();
	if (trimmed === "") {
		return null;
	}
	let raw: Record<string, unknown>;
	try {
		const parsed = JSON.parse(trimmed) as unknown;
		if (typeof parsed !== "object" || parsed === null) {
			return null;
		}
		raw = parsed as Record<string, unknown>;
	} catch {
		return null;
	}

	const origId = asString(raw.id);
	const subject = asString(raw.subject);
	if (origId === null || subject === null) {
		return null;
	}
	const at = asString(raw.at) ?? "";
	const project = asString(raw.project) ?? "unknown";
	const task = asString(raw.task);
	const picked = asString(raw.picked);
	const instead = asString(raw.instead);
	const rawOutcome = asString(raw.outcome);
	const rawSource = asString(raw.source);

	const outcome: DecisionOutcome =
		rawOutcome === "overturned"
			? "overturned"
			: rawOutcome === "amended"
				? "amended"
				: "kept";
	const kind = rawSource === "plan" ? "plan" : "question";
	const userAnswer =
		instead !== null && instead !== ""
			? instead
			: picked !== null && picked !== ""
				? picked
				: outcome;

	return {
		id: `trust:${origId}`,
		at,
		atMs: parseTimestampMs(at),
		project,
		task,
		kind,
		source: "trust-decisions",
		outcome,
		question: subject,
		agentPick: picked,
		userAnswer,
		visualRefs: [],
	};
}

/**
 * Replays a conversation's JSONL log entries and extracts all answered
 * question-card and plan-card decisions.
 */
export function extractConversationLogDecisions(
	input: LogExtractionInput,
): DecisionRecord[] {
	let task: string | null = null;
	const turns: { role: "agent" | "user"; text: string; at: string }[] = [];

	for (const line of input.lines) {
		const trimmed = line.trim();
		if (trimmed === "") {
			continue;
		}
		let entry: Record<string, unknown>;
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (typeof parsed !== "object" || parsed === null) {
				continue;
			}
			entry = parsed as Record<string, unknown>;
		} catch {
			continue;
		}
		const kind = asString(entry.kind);
		if (kind === "task") {
			const slug = asString(entry.task);
			if (slug !== null) {
				task = slug;
			}
		} else if (kind === "prompt") {
			const text = asString(entry.text);
			const at = asString(entry.at) ?? "";
			const told = entry.told;
			if (text !== null && told === undefined) {
				turns.push({ role: "user", text, at });
			}
		} else if (kind === "update") {
			const update = entry.update as Record<string, unknown> | undefined;
			if (update?.sessionUpdate !== "agent_message_chunk") {
				continue;
			}
			const content = update.content as Record<string, unknown> | undefined;
			const chunk = asString(content?.text);
			if (chunk === null) {
				continue;
			}
			const at = asString(entry.at) ?? "";
			const last = turns.at(-1);
			if (last?.role === "agent") {
				last.text += chunk;
			} else {
				turns.push({ role: "agent", text: chunk, at });
			}
		}
	}

	const results: DecisionRecord[] = [];
	for (let i = 1; i < turns.length; i += 1) {
		const current = turns[i];
		const previous = turns[i - 1];
		if (current?.role !== "user") {
			continue;
		}
		if (overruleOf(current.text) !== null) {
			for (let j = i - 1; j >= 0; j -= 1) {
				const candidate = turns[j];
				if (candidate?.role !== "agent") {
					continue;
				}
				const matched = stretches(candidate.text).some(
					(part) =>
						part.type === "decided" &&
						overruleMatches(part.decided, current.text),
				);
				if (!matched) {
					continue;
				}
				results.push(
					...extractConversationReplyDecisions({
						conversationId: input.conversationId,
						project: input.project,
						task,
						at: current.at,
						agentText: candidate.text,
						userText: current.text,
						messageIndex: i,
					}),
				);
				break;
			}
			continue;
		}
		if (previous?.role !== "agent") {
			continue;
		}
		results.push(
			...extractConversationReplyDecisions({
				conversationId: input.conversationId,
				project: input.project,
				task,
				at: current.at,
				agentText: previous.text,
				userText: current.text,
				messageIndex: i,
			}),
		);
	}
	return results;
}

function classifyQuestionOutcome(
	chosenKeys: readonly string[],
	pickedKeys: readonly string[],
	words: string,
): DecisionOutcome {
	const hasWords = words.trim() !== "";
	if (chosenKeys.length === 0) {
		return hasWords ? "amended" : "kept";
	}
	const samePicks =
		chosenKeys.length === pickedKeys.length &&
		chosenKeys.every((key, i) => pickedKeys[i] === key);
	if (!samePicks) {
		return "overturned";
	}
	return hasWords ? "amended" : "kept";
}

function formatPicks(question: Question, keys: readonly string[]): string {
	return keys
		.map((key) => {
			const choice = question.choices.find((each) => each.key === key);
			return choice !== undefined
				? `(${key}) ${choice.text.trim()}`
				: `(${key})`;
		})
		.join("; ");
}

function parsePlanHeader(text: string): {
	action: "approve" | "review" | "revise";
	title: string | null;
	headerLength: number;
} | null {
	const match = PLAN_DECISION.exec(text);
	if (match === null) {
		return null;
	}
	const said = (match[1] ?? "").toLowerCase();
	const title = match[2]?.trim() || null;
	const action =
		said === "not yet" || said === "request changes"
			? "revise"
			: said === "approve & review"
				? "review"
				: "approve";
	return { action, title, headerLength: match[0].length };
}

function extractPlanGoal(body: string): string | null {
	const match = /\*\*Goal:\*\*[ \t]*([^\n]+)/.exec(body);
	return match?.[1]?.trim() || null;
}

function extractVisualRefs(text: string): string[] {
	const refs: string[] = [];
	for (const match of text.matchAll(INLINE_MEDIA)) {
		const path = match[1]?.trim();
		if (path !== undefined && path !== "" && !refs.includes(path)) {
			refs.push(path);
		}
	}
	return refs;
}

function decisionSubject(body: string): string {
	const bold = /^\*\*([^*]+)\*\*/.exec(body);
	if (bold?.[1] !== undefined) {
		return bold[1].replace(/\.$/, "").trim();
	}
	const sentence = body.split(/[.;\n]/)[0] ?? body;
	return sentence.trim().slice(0, 140);
}

function parseTimestampMs(at: string): number {
	const ms = Date.parse(at);
	return Number.isFinite(ms) ? ms : 0;
}

function asString(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
