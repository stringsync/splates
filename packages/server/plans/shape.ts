import { stretches } from "./asked";
import { planFields, planTags } from "./body";

/**
 * What in an agent's reply was plainly meant as a card but will not draw as
 * one, each as a line saying how to write it. Empty when every card in it
 * draws, or it holds none. Only near misses are named: a reply with no card
 * in mind is never told to add one.
 *
 * ```ts
 * shapeProblems("### Plan: Retry uploads\n...");
 * // ['"### Plan: Retry uploads" draws as plain text: title it `## 📝 Plan: <title>`.']
 * ```
 */
export function shapeProblems(text: string): string[] {
	const problems: string[] = [];
	const found = stretches(text);
	for (let i = 0; i < found.length; i += 1) {
		const stretch = found[i];
		if (stretch === undefined) {
			continue;
		}
		if (stretch.type === "text") {
			problems.push(
				...proseProblems(stretch.text, {
					inCard: false,
					atEnd: i === found.length - 1,
				}),
			);
		} else if (stretch.type === "plan") {
			problems.push(...planProblems(stretch.plan.body));
		} else if (stretch.type === "questions") {
			for (const question of stretch.questions) {
				if (
					question.pick === "one" &&
					question.reply === null &&
					!question.choices.some((choice) => choice.chosen)
				) {
					problems.push(
						`Question "${question.text}" marks no pick: end one choice with \`(chosen)\`.`,
					);
				}
			}
		} else if (stretch.type === "decided") {
			if (stretch.decided.precedent === "") {
				problems.push(
					`Decided card "${stretch.decided.title || "(untitled)"}" cites no precedent: add a \`**Precedent:** <date> · <task>: <evidence>\` line before the question.`,
				);
			}
			for (const question of stretch.decided.questions) {
				if (
					question.choices.length > 0 &&
					!question.choices.some((choice) => choice.chosen)
				) {
					problems.push(
						`Decided card "${question.text}" marks no pick: end the followed choice with \`(chosen)\`.`,
					);
				}
			}
		}
	}
	return problems;
}

/** The exact title each card takes, by the word an agent leads it with. */
const TITLES: { word: RegExp; title: string }[] = [
	{ word: /^plan\b/i, title: "`## 📝 Plan: <title>`" },
	{ word: /^decided\b/i, title: "`## 🧭 Decided: <summary>`" },
	{ word: /^steps\b/i, title: "`## 📋 Steps: <what it gets done>`" },
	{ word: /^merged\b/i, title: "`## ✅ Merged <task> onto <base>`" },
	{ word: /^done\b/i, title: "`## ✅ Done: <what came of it>`" },
	{ word: /^removed\b/i, title: "`## 🧹 Removed <task>: <why>`" },
	{ word: /^blocked\b/i, title: "`## ⏸ Blocked <task>: <what it waits on>`" },
	{
		word: /^ready to merge\b/i,
		title: "`## 🔍 Ready to merge <task> onto <base>`",
	},
	{
		word: /^permission\b/i,
		title:
			"`## 🔐 Permission: run command: <what>` (or `## 🔐 Permission: queue ...`)",
	},
];

/** The marks that show a heading was meant as a card title. */
const CARD_EMOJI = /[📝📋✅🧹⏸🔍🔐🧭]/u;

const HEADING_LINE = /^(#{1,6})[ \t]+(.*)$/;
const BOLD_LINE = /^\*\*([^*]+)\*\*:?[ \t]*$/;
const FENCE = /^[ \t]*(```|~~~)/;
const CHOICE = /^[ \t]*[-*][ \t]+[([][a-z][)\]][ \t]+\S/;
const BOLD_QUESTION =
	/^(?:#{1,6}[ \t]+|\*\*)(?:Q?\d+[.):]?[ \t]+)?.*\?(?:\*\*)?[ \t]*$/;
const QUEUE_COMMAND = /`splates queue add [^`]*`/;
/** A bullet that recommends one option among several, which a question card asks. */
const RECOMMENDED = /^[ \t]*[-*][ \t]+.*\((?:recommended|my pick)\)/i;
const LOOSE_FIELD =
	/^(?:\*\*(Goal|Details|Tags|Timeline|Precedent)\*\*:|(Goal|Details|Tags|Timeline|Precedent):)/;

function proseProblems(text: string, opts: ProseProblemsOptions): string[] {
	const problems: string[] = [];
	const lines = text.split("\n");
	let fenced = false;
	let choicesFlagged = false;
	let inCard = opts.inCard;
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i] ?? "";
		if (FENCE.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (fenced) {
			continue;
		}
		const title = titleProblem(line);
		if (title !== null) {
			inCard = true;
			problems.push(title);
			continue;
		}
		if (inCard) {
			const field = LOOSE_FIELD.exec(line);
			if (field !== null) {
				const label = field[1] ?? field[2];
				problems.push(
					`"${line.trim()}": write the label as \`**${label}:**\`, colon inside the bold.`,
				);
				continue;
			}
		}
		if (!choicesFlagged && CHOICE.test(line)) {
			choicesFlagged = true;
			problems.push(
				`"${line.trim()}" is a choice outside a question card: put choices indented under a numbered question at the margin, \`1. <question>?\`, with a one-line why under it.`,
			);
			continue;
		}
		if (QUEUE_COMMAND.test(line)) {
			problems.push(
				`"${line.trim()}" asks to queue in prose: ask with the queue card, titled \`## 🔐 Permission: queue lane <n>: <name>\` (or \`queue #<n>, #<m>: <what>\`), with the \`splates queue add <ids>\` command alone on a backticked line and a \`Why not auto-queued:\` line.`,
			);
			continue;
		}
		if (RECOMMENDED.test(line)) {
			problems.push(
				`"${line.trim()}" offers options in prose: ask it as a numbered question at the margin, \`1. <question>?\`, with a one-line why and \`- (a)\` choices under it, \`(chosen)\` on your pick in place.`,
			);
			continue;
		}
		if (
			BOLD_QUESTION.test(line) &&
			!HEADING_LINE.exec(line)?.[2]?.match(CARD_EMOJI) &&
			isAskedQuestion(lines, i, opts.atEnd)
		) {
			problems.push(
				`"${line.trim()}" draws as plain text: ask it as a numbered item at the margin, \`1. <question>?\`, with a one-line why and \`- (a)\` choices under it.`,
			);
		}
	}
	return problems;
}

interface ProseProblemsOptions {
	inCard: boolean;
	atEnd: boolean;
}

/**
 * Whether a heading or bold line ending in `?` is actually asking the user a
 * question (followed by option bullets, or ending the reply with no answer
 * prose) rather than serving as a section heading over an answer.
 */
function isAskedQuestion(
	lines: readonly string[],
	index: number,
	atEnd: boolean,
): boolean {
	let first: string | null = null;
	let seen = 0;
	let onlyQuestions = true;
	for (let i = index + 1; i < lines.length; i += 1) {
		const next = lines[i] ?? "";
		if (next.trim() === "") {
			continue;
		}
		seen += 1;
		if (seen === 1) {
			first = next;
			if (CHOICE.test(next) || RECOMMENDED.test(next)) {
				return true;
			}
		} else if (seen === 2 && (CHOICE.test(next) || RECOMMENDED.test(next))) {
			return first !== null && !FENCE.test(first) && !HEADING_LINE.test(first);
		}
		if (!BOLD_QUESTION.test(next)) {
			onlyQuestions = false;
			if (seen >= 2) {
				return false;
			}
		}
	}
	return atEnd && onlyQuestions;
}

/** A heading or bold line meant as a card title that the page did not read as one. */
function titleProblem(line: string): string | null {
	const heading = HEADING_LINE.exec(line);
	const bold = heading === null ? BOLD_LINE.exec(line) : null;
	const inner = heading?.[2] ?? bold?.[1];
	if (inner === undefined) {
		return null;
	}
	const emoji = CARD_EMOJI.test(inner);
	const words = inner
		.replace(/[^\p{L}\p{N}\s:#<>`'-]/gu, "")
		.replace(/^[\s:]+/, "");
	for (const each of TITLES) {
		if (!each.word.test(words)) {
			continue;
		}
		const keyword = words.match(each.word)?.[0] ?? "";
		const after = words.slice(keyword.length);
		// "## Plan" or "## Steps:" mean the card, "## Steps to reproduce" does not;
		// "Merged" and the other outcome words lead no ordinary heading.
		const meant =
			emoji ||
			bold !== null ||
			after.trim() === "" ||
			/^[ \t]*:/.test(after) ||
			!/^(plan|steps|done|permission|decided)$/i.test(keyword);
		if (!meant) {
			continue;
		}
		return `"${line.trim()}" draws as plain text: title it ${each.title}.`;
	}
	return null;
}

/** The labels a Plan card needs, in order. */
const PLAN_FIELDS = ["Goal", "Details", "Tags"];

/** Every tag name a Plan card may carry. */
const TAGS = new Set([
	"reversible",
	"cleanup",
	"one-way",
	"small",
	"medium",
	"complex",
	"self-contained",
	"targeted",
	"invasive",
	"ui",
	"cli",
	"server",
	"database",
	"fullstack",
	"devops",
	"evals",
	"skill",
	"library",
	"breaking",
	"security",
	"paid",
]);

function planProblems(body: string): string[] {
	const problems = proseProblems(body, { inCard: true, atEnd: true }).filter(
		(problem) => !problem.includes("is a choice outside"),
	);
	const parsed = planFields(body);
	const labels = new Set(
		(parsed?.fields ?? []).map((field) => field.label.toLowerCase()),
	);
	for (const label of PLAN_FIELDS) {
		if (!labels.has(label.toLowerCase())) {
			problems.push(
				`The Plan card has no \`**${label}:**\` line: add it at the margin, colon inside the bold.`,
			);
		}
	}
	for (const field of parsed?.fields ?? []) {
		if (/^details$/i.test(field.label)) {
			for (const line of field.body.split("\n")) {
				if (/^[-*][ \t]+/.test(line) && !/^[-*][ \t]+\*\*/.test(line)) {
					problems.push(
						`Details bullet "${line.trim()}": lead it with its action in bold, \`- **Do the thing:** why\`.`,
					);
				}
			}
		}
		if (/^tags$/i.test(field.label)) {
			if (!/^[ \t]*[-*][ \t]+/m.test(field.body) && field.body.trim() !== "") {
				problems.push(
					"Tags are on one line: put each on its own `- <Tag>: <why>` bullet.",
				);
				continue;
			}
			for (const tag of planTags(field.body)) {
				const name = tag.name.replace(/\*\*/g, "").trim();
				if (name !== tag.name) {
					problems.push(
						`Tag "${tag.name}": write it plain, \`- ${name}: <why>\`, with no bold.`,
					);
				} else if (!TAGS.has(name.toLowerCase())) {
					problems.push(
						`Tag "${name}" is not a tag name: use one of Reversible, Cleanup, One-way; Small, Medium, Complex; Self-contained, Targeted, Invasive; UI, CLI, Server, Database, Fullstack, DevOps, Evals, Skill, Library; Breaking, Security, Paid. No \`Undo:\` or \`Size:\` prefix.`,
					);
				}
			}
		}
	}
	return problems;
}

/**
 * The `[SPLATES CARD CHECK]` text that tells an agent what in its reply will
 * not draw as a card, or null when nothing will go wrong.
 */
export function shapeBounce(text: string, directive: string): string | null {
	const problems = shapeProblems(text);
	if (problems.length === 0) {
		return null;
	}
	return [
		directive,
		"",
		"Some card Markdown in your last reply will not draw as a card on the page:",
		...problems.map((problem) => `- ${problem}`),
		"",
		"Fix those lines and post the whole reply again, changing nothing else.",
	].join("\n");
}
