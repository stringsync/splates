import type {
	Answer,
	Ask,
	ConversationState,
	Field,
} from "@splates/server/conversations";
import type {
	Answer as CardAnswer,
	Question as PlanQuestion,
} from "@splates/server/plans";
import { CheckIcon, KeyRoundIcon } from "lucide-react";
import { type JSX, useEffect } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Kbd } from "#web/components/ui/kbd.tsx";
import { useTouch } from "#web/hooks/use-touch.ts";
import { cn } from "#web/lib/utils.ts";
import { CardFooter } from "./card-footer";
import { ReplyContext } from "./card-reply";
import { CardShell } from "./card-shell";
import { answerConversation } from "./conversation-api";
import type { Drafts } from "./drafts";
import { useExpect, usePendingConversation } from "./expecting";
import { pendingRow, useShowPending } from "./pending";
import { Sheeted, useSheeted } from "./phone-sheets";
import { QuestionCards } from "./question-cards";
import { questionHeading } from "./question-heading";
import { Refusal } from "./refusal";
import { useRowRefusal } from "./row-refusal";

/** What the agent is waiting on, answered in place or skipped. */
export function AskPanel({
	drafts,
	conversation,
	agent,
	ask,
	keys = true,
}: {
	/** What was typed and not sent, by conversation. */
	drafts: Drafts;
	conversation: ConversationState;
	agent: string;
	ask: Ask;
	/**
	 * Whether 1, 2 and 3 answer it, as for the one ask of the conversation
	 * open; off where several show, so one key answers one.
	 */
	keys?: boolean;
}): JSX.Element {
	// Its own draft beside the composer's: what is typed into its boxes.
	const key = `${conversation.id}:${ask.id}`;
	// Kept by conversation, since a refused answer is said under the row too.
	const { refusal, refuse } = useRowRefusal(conversation.id);
	const expect = useExpect();
	const pending = usePendingConversation(conversation.id);
	const showPending = useShowPending(pending);
	// The card stays until the server shows the answer, so a second key or tap sends nothing.
	const send = (answer: Answer) =>
		pending
			? Promise.resolve()
			: expect(
					conversation.id,
					{ ask: null },
					answerConversation(conversation.id, ask.id, answer),
				).then(
					() => drafts.write(key, ""),
					(error: unknown) => refuse("Not answered", error),
				);
	return (
		<div {...pendingRow(pending, showPending)}>
			{ask.type === "permission" ? (
				<Permission
					ask={ask}
					command={commandOf(conversation, ask.id)}
					agent={agent}
					where={conversation.task ?? "the main tree"}
					send={send}
					keys={keys}
				/>
			) : (
				<Question ask={ask} send={send} drafts={drafts} draft={key} />
			)}
			<Refusal refusal={refusal} className="-mt-2 px-2" />
		</div>
	);
}

/** The command the tool call `id` runs, for one that runs one. */
function commandOf(conversation: ConversationState, id: string): string | null {
	for (const message of conversation.messages) {
		for (const part of message.parts) {
			if (part.type === "tool" && part.id === id) {
				return part.command;
			}
		}
	}
	return null;
}

/**
 * A tool permission prompt on the standard warning `CardShell` + `CardFooter`:
 * Deny, This session, and Always stand for ACP's reject, allow once, and allow
 * always, and digits 1 to 3 pick them in that order.
 */
function Permission({
	ask,
	command,
	agent,
	where,
	send,
	keys,
}: {
	ask: Extract<Ask, { type: "permission" }>;
	command: string | null;
	agent: string;
	where: string;
	send: (answer: Answer) => Promise<unknown>;
	keys: boolean;
}): JSX.Element {
	const touch = useTouch();
	const grant = (scope: "denied" | "session" | "always") => {
		const kinds = {
			denied: ["reject_once", "reject_always"],
			session: ["allow_once", "allow_always"],
			always: ["allow_always", "allow_once"],
		}[scope];
		const option = kinds
			.map((kind) => ask.options.find((each) => each.kind === kind))
			.find((each) => each !== undefined);
		if (option !== undefined) {
			void send({ type: "permission", option: option.id });
		}
	};
	useEffect(() => {
		if (!keys) {
			return;
		}
		const pick = (event: KeyboardEvent) => {
			const scope = (["denied", "session", "always"] as const)[
				Number(event.key) - 1
			];
			const typing =
				event.target instanceof HTMLElement &&
				event.target.closest("input, textarea, select, [contenteditable]") !==
					null;
			if (scope !== undefined && !typing) {
				event.preventDefault();
				grant(scope);
			}
		};
		addEventListener("keydown", pick);
		return () => removeEventListener("keydown", pick);
	});
	return (
		<CardShell
			label="permission"
			Icon={KeyRoundIcon}
			title="Permission requested"
			tone="warning"
			aside={
				<span className="text-muted-foreground text-xs">
					{agent} · in {where}
				</span>
			}
		>
			{command == null ? (
				<p className="mx-4 mt-3 mb-2 max-h-48 overflow-y-auto whitespace-pre-wrap font-medium text-sm [overflow-wrap:anywhere]">
					{ask.title}
				</p>
			) : (
				<pre className="mx-4 mt-3 mb-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted px-3 py-2 font-mono text-sm">
					<code>{command}</code>
				</pre>
			)}
			<p className="px-4 pb-3 text-muted-foreground text-xs">
				Grants access in {where}.
			</p>
			<CardFooter
				note={
					keys && !touch ? (
						<span className="flex items-center gap-1">
							<Kbd>1</Kbd>
							<Kbd>2</Kbd>
							<Kbd>3</Kbd>
						</span>
					) : undefined
				}
				actions={[
					{
						label: "Deny",
						tone: "destructive",
						onClick: () => grant("denied"),
					},
					{
						label: "This session",
						onClick: () => grant("session"),
					},
					{
						label: "Always",
						Icon: CheckIcon,
						primary: true,
						onClick: () => grant("always"),
					},
				]}
			/>
		</CardShell>
	);
}

/**
 * A question form, as the questions card an agent's own questions show in:
 * each field with choices is a question, the field beside it answered in
 * words, such as Claude's "Other", its words; any other field a question
 * answered in words alone.
 */
function Question({
	ask,
	send,
	drafts,
	draft,
}: {
	ask: Extract<Ask, { type: "question" }>;
	send: (answer: Answer) => Promise<unknown>;
	drafts: Drafts;
	/** Where what is written in it and not yet sent is kept. */
	draft: string;
}): JSX.Element {
	const sheeted = useSheeted();
	const asked = formQuestions(ask.fields);
	const answer = async (answers: (CardAnswer | null)[]) => {
		await send({
			type: "question",
			values: Object.fromEntries(
				asked.flatMap(({ field, words }, at) => {
					const { picks = [], words: said = "" } = answers[at] ?? {};
					const picked = field.choices?.find(
						(_, index) => letter(index) === picks[0],
					);
					return [
						[field.key, field.choices === null ? said : (picked?.value ?? "")],
						...(words === null ? [] : [[words.key, said]]),
					];
				}),
			),
		});
	};
	const count = `${asked.length} ${asked.length === 1 ? "question" : "questions"}`;
	const form = (
		<form
			aria-label="question"
			className="flex flex-col gap-2"
			onSubmit={(event) => event.preventDefault()}
		>
			{!sheeted && <p className="font-medium text-sm">{ask.message}</p>}
			<ReplyContext.Provider value={{ send: null, drafts }}>
				<QuestionCards
					questions={asked.map(({ question }) => question)}
					draft={draft}
					paged={sheeted}
					answer={answer}
				/>
			</ReplyContext.Provider>
			<Button
				type="button"
				size="sm"
				variant="ghost"
				className={cn("self-start", sheeted && "mx-4 mb-3")}
				onClick={() => void send({ type: "dismiss" })}
			>
				Skip
			</Button>
		</form>
	);
	return (
		<Sheeted
			{...questionHeading(asked.length, null, count)}
			subtitle={ask.message}
			always
			waiting={false}
		>
			{form}
		</Sheeted>
	);
}

/** A form field as a question of the card, with the field its words go to. */
interface FormQuestion {
	question: PlanQuestion;
	field: Field;
	/** The field answered in words beside one with choices; null for none. */
	words: Field | null;
}

/** Turns `fields` into the card's questions, numbered from 1. */
export function formQuestions(fields: Field[]): FormQuestion[] {
	const found: FormQuestion[] = [];
	for (const field of fields) {
		const last = found.at(-1);
		if (
			field.choices === null &&
			last !== undefined &&
			last.field.choices !== null &&
			last.words === null &&
			field.key.startsWith(last.field.key)
		) {
			last.words = field;
			continue;
		}
		found.push({
			question: {
				number: String(found.length + 1),
				done: false,
				text: field.title,
				size: null,
				body: field.description ?? "",
				reply: null,
				followUps: [],
				choices: (field.choices ?? []).map((choice, index) => ({
					key: letter(index),
					text: choice.title,
					body: choice.description ?? "",
					why: "",
					chosen: false,
				})),
				pick: field.choices === null ? null : "one",
			},
			field,
			words: null,
		});
	}
	return found;
}

/** The letter the card gives the choice at `index`: a, b, c. */
function letter(index: number): string {
	return String.fromCharCode(97 + index);
}
