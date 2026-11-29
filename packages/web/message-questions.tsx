import { makeAssistantDataUI, useAuiState } from "@assistant-ui/react";
import type { PlanCard, Question, TaskReport } from "@splates/server/plans";
import { isUpdate } from "@splates/server/plans/browser";
import type { Event } from "@splates/server/records";
import { isEscalation } from "@splates/server/records/browser";
import type { JSX } from "react";
import { InMessage, textOf, useCardReply } from "./card-reply";
import { Sheeted, useSheeted } from "./phone-sheets";
import { QuestionCards } from "./question-cards";
import { questionHeading } from "./question-heading";

/**
 * The data a `data-questions` part carries: one message's questions, in
 * order, the escalation they end, when they do, and the task they are asked
 * in.
 */
export interface QuestionsData {
	questions: Question[];
	escalation: TaskReport | null;
	task: string | null;
	/** The plan they decide, which heads them; null or unset for none. */
	plan?: PlanCard | null;
}

/**
 * Renders a `data-questions` part as the questions' panel while it is
 * mounted in a thread, answered and sent from the panel itself.
 */
export const QuestionsUI = makeAssistantDataUI<QuestionsData>({
	name: "questions",
	render: ({ data }) => (
		<InMessage>
			<MessageQuestions {...data} />
		</InMessage>
	),
});

/**
 * The questions of the message it is in, kept as a draft under that message.
 */
export function MessageQuestions({
	questions,
	escalation,
	plan = null,
}: QuestionsData): JSX.Element {
	const message = useAuiState((state) => state.message.id);
	// The drafts of the questions asked before these since the person last
	// replied, newest first, which these take over, as when splates told the
	// agent of a task's end meanwhile and it asked them again.
	const before = useAuiState((state) => {
		const names: string[] = [];
		for (const earlier of state.thread.messages
			.slice(0, state.message.index)
			.toReversed()) {
			if (earlier.role === "user" && !isUpdate(textOf(earlier))) {
				break;
			}
			for (const part of earlier.content) {
				const asked =
					part.type !== "data"
						? null
						: part.name === "questions"
							? (part.data as QuestionsData).questions
							: part.name === "event"
								? escalatedQuestions((part.data as { event: Event }).event)
								: null;
				if (asked !== null && asked.length > 0) {
					names.push(draftName(earlier.id, asked));
				}
			}
		}
		return names.join("\n");
	});
	const stamp = useAuiState((state) => state.message.metadata.custom.at);
	const sheeted = useSheeted();
	const { reply, sent, askedAgain } = useCardReply();
	// Carried on past: anything after the plan once the turn has ended shows
	// the agent went ahead without waiting for the person's word.
	const wentAhead = useAuiState((state) => {
		if (plan === null || state.thread.isRunning) {
			return false;
		}
		const content = state.message.content;
		const at = content.findLastIndex(
			(part) => part.type === "data" && part.name === "questions",
		);
		return (
			at < content.length - 1 ||
			state.message.index < state.thread.messages.length - 1
		);
	});
	const awaitingPlan =
		plan !== null &&
		sent === null &&
		!askedAgain &&
		reply !== null &&
		!wentAhead;
	const count = `${questions.length} ${questions.length === 1 ? "question" : "questions"}`;
	const cards = (paged: boolean) => (
		<QuestionCards
			questions={questions}
			escalation={escalation}
			plan={plan}
			planAt={typeof stamp === "string" ? stamp : null}
			draft={draftName(message, questions)}
			earlier={before === "" ? [] : before.split("\n")}
			paged={paged}
			stepped
			wentAhead={wentAhead}
		/>
	);
	// Carried on past the plan, it waits on nobody: its line stays in the thread,
	// with no sheet or bar above the composer, on a phone too.
	if (wentAhead) {
		return cards(false);
	}
	return (
		<Sheeted
			{...questionHeading(questions.length, escalation, count, plan)}
			subtitle={awaitingPlan ? "Awaiting approval" : undefined}
		>
			{cards(sheeted)}
		</Sheeted>
	);
}

/**
 * What the questions `message` asks keep what is written under: by its first
 * question too, as a message can ask more than one list.
 */
function draftName(message: string, questions: Question[]): string {
	return `questions:${message}:${questions[0]?.text ?? "questions"}`;
}

/** The questions an escalation it records asks; null for any other event. */
function escalatedQuestions(event: Event): Question[] | null {
	return isEscalation(event) && !event.review ? event.questions : null;
}
