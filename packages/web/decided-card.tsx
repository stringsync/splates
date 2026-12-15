import {
	makeAssistantDataUI,
	type ThreadMessage,
	useAuiState,
} from "@assistant-ui/react";
import type { Question } from "@splates/server/plans";
import {
	type Answer,
	answerIn,
	besides,
	type DecidedCard,
	decidedSummaryOf,
	formatOverruleReply,
	overruleMatches,
	overruleOf,
	takenOf,
} from "@splates/server/plans/browser";
import { CheckIcon, CompassIcon, RotateCcwIcon } from "lucide-react";
import { type JSX, useContext, useMemo, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { cn } from "#web/lib/utils.ts";
import { ReplyContext } from "./card-reply";
import { CARD_SPACE } from "./card-shell";
import { Markdown } from "./markdown";
import { Sheeted, useInSheet, useSheeted } from "./phone-sheets";
import { ThreadBar } from "./thread-bar";

/**
 * Renders a non-blocking `data-decided` card when an agent skipped asking a
 * question using a prior decision. Starts collapsed as a single-line bar,
 * expanding inline (or in a mobile sheet) to inspect the precedent or overrule.
 */
export const DecidedUI = makeAssistantDataUI<{ decided: DecidedCard }>({
	name: "decided",
	render: ({ data }) => <DecidedPart decided={data.decided} />,
});

/** Variant A Decided card: collapsed single-line bar with inline/sheet details and overrule form. */
export function DecidedCardView({
	decided,
	overruledReply,
}: {
	decided: DecidedCard;
	/** The matching `Overrule:` reply sent later in the thread, or null if untouched. */
	overruledReply: string | null;
}): JSX.Element {
	const reply = useContext(ReplyContext);
	const sheeted = useSheeted();
	const inSheet = useInSheet();
	const [expanded, setExpanded] = useState(false);
	const [overruling, setOverruling] = useState(false);
	const [sending, setSending] = useState(false);
	const [note, setNote] = useState("");
	const [answers, setAnswers] = useState<Answer[]>(() =>
		defaultOverruleAnswers(decided.questions),
	);

	const overruledSummary = useMemo(
		() =>
			overruledReply === null
				? null
				: summarizeOverrule(decided, overruledReply),
		[decided, overruledReply],
	);
	const overruled = overruledSummary !== null;
	const canOverrule = !overruled && reply?.send != null;
	const title = decided.title || decidedSummaryOf(decided);
	const shortPrecedent = shortPrecedentLabel(decided.precedent);

	const canSubmit = useMemo(() => {
		if (sending) {
			return false;
		}
		if (note.trim() !== "") {
			return true;
		}
		return decided.questions.some((question, index) => {
			const current = answers[index];
			if (current === undefined) {
				return false;
			}
			const chosen = question.choices
				.filter((choice) => choice.chosen)
				.map((choice) => choice.key);
			return (
				current.picks.length > 0 &&
				(current.picks.length !== chosen.length ||
					current.picks.some((key, i) => key !== chosen[i]))
			);
		});
	}, [answers, decided.questions, note, sending]);

	const toggleChoice = (qIndex: number, question: Question, key: string) => {
		setAnswers((prev) =>
			prev.map((each, index) => {
				if (index !== qIndex) {
					return each;
				}
				const on = each.picks.includes(key);
				const picks =
					question.pick === "any"
						? on
							? each.picks.filter((item) => item !== key)
							: [...each.picks, key].sort()
						: [key];
				return { ...each, picks };
			}),
		);
	};

	const submitOverrule = async () => {
		if (!reply?.send || !canSubmit) {
			return;
		}
		setSending(true);
		try {
			await reply.send(formatOverruleReply(decided, answers, note));
			setOverruling(false);
			setExpanded(false);
			setNote("");
		} finally {
			setSending(false);
		}
	};

	const tray = (
		<div className="flex flex-col">
			<div className="flex flex-col gap-3 px-4 py-3.5 text-sm">
				{decided.note !== "" && (
					<div className="text-muted-foreground text-xs">
						<Markdown text={decided.note} />
					</div>
				)}
				{overruling ? (
					<>
						{decided.questions.map((question, qIndex) => {
							const answer = answers[qIndex] ?? { picks: [], words: "" };
							return (
								<div key={question.number} className="flex flex-col gap-2">
									<p className="font-medium text-foreground">{question.text}</p>
									{qIndex === 0 && decided.precedent !== "" && (
										<div className="border-border border-l-2 pl-2.5 text-muted-foreground text-xs">
											<span className="font-medium text-foreground">
												Precedent ·{" "}
											</span>
											<Markdown text={decided.precedent} inline />
										</div>
									)}
									{question.choices.length > 0 && (
										<div className="flex flex-col gap-1.5">
											{question.choices.map((choice) => {
												const selected = answer.picks.includes(choice.key);
												return (
													<button
														key={choice.key}
														type="button"
														aria-pressed={selected}
														onClick={() =>
															toggleChoice(qIndex, question, choice.key)
														}
														className={cn(
															"flex w-full cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
															selected
																? "border-foreground bg-surface-hover"
																: "border-border bg-card hover:bg-surface-hover/60",
														)}
													>
														<span
															aria-hidden
															className={cn(
																"mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
																selected
																	? "border-foreground"
																	: "border-muted-foreground/60",
															)}
														>
															{selected && (
																<span className="size-2 rounded-full bg-foreground" />
															)}
														</span>
														<span className="min-w-0 flex-1">
															<span className="mr-1.5 font-medium">
																{choice.key}
															</span>
															{choice.text}
															{choice.chosen && (
																<span className="ml-1.5 inline-block rounded bg-muted px-1.5 py-px text-[11px] text-muted-foreground">
																	agent followed
																</span>
															)}
														</span>
													</button>
												);
											})}
										</div>
									)}
								</div>
							);
						})}
						<textarea
							value={note}
							onChange={(event) => setNote(event.target.value)}
							rows={2}
							placeholder="Optional note for the agent and future decisions…"
							className="w-full resize-y rounded-lg border border-input bg-card px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
						/>
					</>
				) : (
					<>
						{decided.questions.map((question) => {
							const chosenText = question.choices
								.filter((choice) => choice.chosen)
								.map((choice) => choice.text)
								.join(", ");
							return (
								<div key={question.number} className="flex flex-col gap-2">
									<p className="font-medium text-foreground">{question.text}</p>
									{chosenText !== "" && (
										<div className="flex items-start gap-2 rounded-lg border border-border bg-surface-hover px-3 py-2 text-sm">
											<CheckIcon
												aria-hidden
												className="mt-0.5 size-4 shrink-0 text-success"
											/>
											<span>{chosenText}</span>
										</div>
									)}
								</div>
							);
						})}
						{decided.precedent !== "" && (
							<div className="border-border border-l-2 pl-2.5 text-muted-foreground text-xs">
								<span className="font-medium text-foreground">
									Precedent ·{" "}
								</span>
								<Markdown text={decided.precedent} inline />
							</div>
						)}
						{overruled && (
							<div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-sm">
								<RotateCcwIcon
									aria-hidden
									className="mt-0.5 size-4 shrink-0 text-warning"
								/>
								<span>
									<strong className="font-medium">Overruled:</strong>{" "}
									{overruledSummary}
								</span>
							</div>
						)}
					</>
				)}
			</div>
			{(overruling || canOverrule) && (
				<div className="flex items-center justify-end gap-2 border-t px-4 py-2.5">
					{overruling ? (
						<>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={sending}
								onClick={() => setOverruling(false)}
							>
								Cancel
							</Button>
							<Button
								type="button"
								size="sm"
								disabled={!canSubmit}
								onClick={() => void submitOverrule()}
							>
								{sending ? "Sending…" : "Send overrule"}
							</Button>
						</>
					) : (
						<Button
							type="button"
							variant="outline"
							size="sm"
							className={inSheet ? "h-11 flex-1" : undefined}
							onClick={() => {
								setAnswers(defaultOverruleAnswers(decided.questions));
								setOverruling(true);
							}}
						>
							Overrule
						</Button>
					)}
				</div>
			)}
		</div>
	);

	const label = overruled ? (
		<>
			<strong className="font-medium">Overruled:</strong> {overruledSummary}
			<span className="hidden text-muted-foreground sm:inline">
				{" "}
				· sent to agent &amp; saved to decisions
			</span>
		</>
	) : (
		<>
			<strong className="font-medium">Decided:</strong> {title}
			{shortPrecedent !== "" && (
				<span className="hidden text-muted-foreground sm:inline">
					{" "}
					· {shortPrecedent}
				</span>
			)}
		</>
	);

	if (sheeted && !inSheet) {
		return (
			<Sheeted
				title={
					overruled ? `Overruled: ${overruledSummary}` : `Decided: ${title}`
				}
				subtitle={shortPrecedent === "" ? undefined : shortPrecedent}
				Icon={overruled ? RotateCcwIcon : CompassIcon}
				tone={overruled ? "warning" : "info"}
				action={overruled ? "Show" : "Review"}
				always={true}
				waiting={false}
			>
				{tray}
			</Sheeted>
		);
	}

	return (
		<div className={CARD_SPACE} data-decided-card>
			<ThreadBar
				Icon={overruled ? RotateCcwIcon : CompassIcon}
				iconTone={overruled ? "warning" : "info"}
				label={label}
				cta={expanded ? "Hide" : overruled ? "Show" : "Details"}
				ctaKind="toggle"
				expanded={expanded}
				onPress={() => {
					setExpanded((was) => !was);
					if (expanded) {
						setOverruling(false);
					}
				}}
			>
				{tray}
			</ThreadBar>
		</div>
	);
}

function DecidedPart({ decided }: { decided: DecidedCard }): JSX.Element {
	const overruledReply = useAuiState((state) => {
		const later = state.thread.messages.slice(state.message.index + 1);
		for (let i = later.length - 1; i >= 0; i -= 1) {
			const message = later[i];
			if (message?.role !== "user") {
				continue;
			}
			const text = messageText(message);
			if (overruleMatches(decided, text)) {
				return text;
			}
		}
		return null;
	});
	return <DecidedCardView decided={decided} overruledReply={overruledReply} />;
}

function defaultOverruleAnswers(questions: Question[]): Answer[] {
	return questions.map((question) => {
		const other = question.choices.find((choice) => !choice.chosen);
		if (question.pick === "one" && question.choices.length === 2 && other) {
			return { picks: [other.key], words: "" };
		}
		return takenOf(question);
	});
}

function summarizeOverrule(decided: DecidedCard, replyText: string): string {
	const parsed = overruleOf(replyText);
	if (parsed === null) {
		return decided.title;
	}
	const parts: string[] = [];
	for (const question of decided.questions) {
		const answer = answerIn(parsed.body, question);
		if (answer === null) {
			continue;
		}
		for (const key of answer.picks) {
			const choice = question.choices.find((each) => each.key === key);
			if (choice !== undefined) {
				parts.push(choice.text);
			}
		}
		if (answer.words.trim() !== "") {
			parts.push(answer.words.trim());
		}
	}
	const extra = besides(parsed.body, decided.questions).trim();
	if (extra !== "") {
		parts.push(extra);
	}
	if (parts.length > 0) {
		return parts.join(" · ");
	}
	return parsed.body !== "" ? parsed.body : decided.title;
}

function shortPrecedentLabel(precedent: string): string {
	const plain = precedent.replace(/`/g, "").trim();
	if (plain === "") {
		return "";
	}
	const split = plain.search(/\s*[:\u2014]\s+|\s+-\s+/);
	const head = (split === -1 ? plain : plain.slice(0, split)).trim();
	return head.length > 52 ? `${head.slice(0, 51)}…` : head;
}

function messageText(message: ThreadMessage): string {
	return message.content
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n")
		.trim();
}
