import { makeAssistantDataUI, useAuiState } from "@assistant-ui/react";
import type { Review } from "@splates/server/plans";
import {
	changesOf,
	directive,
	MERGE,
	replyOf,
} from "@splates/server/plans/browser";
import { useReactive, useResource } from "core/react";
import { GitMergeIcon, SendHorizontalIcon } from "lucide-react";
import { type JSX, useContext, useEffect, useRef, useState } from "react";
import { Kbd } from "#web/components/ui/kbd.tsx";
import { useTouch } from "#web/hooks/use-touch.ts";
import { BeforeAfter, cardRecord } from "./before-after";
import { BoxFiles } from "./box-files";
import { CardBox, useBoxTaking, useCardDictationTurn } from "./card-box";
import { CardFooter } from "./card-footer";
import { InMessage, useArrival, useCardReply, useKept } from "./card-reply";
import { CardSection } from "./card-section";
import { CardBody, CardShell } from "./card-shell";
import { useEnterWhileTaking } from "./enter-while-taking";
import { Markdown } from "./markdown";
import { MergeCardContext } from "./merge-card";
import { useRefusal } from "./refusal";
import { ReviewChanges } from "./review-changes";
import { SplatesEvent } from "./splates-event";

/** The name of a review's changes box among its boxes. */
const CHANGES = "changes";

/** What a reply typed by hand says to merge, as the review's last line asks. */
const TYPED_MERGE = "merge";

/**
 * A review for the person to merge or ask changes of. Pass the review and a
 * way to send the reply; the panel keeps what is typed until it is sent.
 */
export function ReviewPanel({
	review,
	draft = null,
}: {
	review: Review;
	/** The name it keeps what is written under in the conversation's drafts. */
	draft?: string | null;
}): JSX.Element {
	const { reply, sent } = useCardReply();
	const send = sent === null ? (reply?.send ?? null) : null;
	const kept = useKept(draft, sent);
	const touch = useTouch();
	// Kept as it is written, so leaving and coming back loses nothing.
	const [changes, setWritten] = useState(() => kept.read());
	const setChanges = (text: string) => {
		setWritten(text);
		kept.write(text);
	};
	const asked = replyOf([], [], changes);
	const { refusal, attempt } = useRefusal();
	// What is attached to the changes, which go with them.
	const files = useResource(() => new BoxFiles(), []);
	const attached = useReactive(files, (each) => each.any, ["changed"]);
	const ask = () => {
		if ((asked !== "" || attached) && send !== null) {
			const out = files.out([{ name: CHANGES, text: asked }]);
			void attempt(
				send(out.texts[0] ?? "", out.files).then(() => files.clear()),
				"Not sent",
			);
		}
	};
	const box = useRef<HTMLDivElement>(null);
	const footer = useRef<HTMLDivElement>(null);
	const finishThen = useCardDictationTurn(footer);
	const taking = useBoxTaking();
	// A take under way sends once it is done, from the render that holds its
	// words: the click's own `ask` reads the box from before them.
	const [sendTaken, setSendTaken] = useState(false);
	useEffect(() => {
		if (sendTaken) {
			setSendTaken(false);
			ask();
		}
	});
	// Enter mid-dictation lands on the bare page: finish the take, then send.
	useEnterWhileTaking(send !== null, () => {
		if (footer.current?.querySelector("[data-dictation-owner]") == null) {
			return false;
		}
		finishThen(() => setSendTaken(true));
		return true;
	});
	useArrival(send !== null, () => box.current);
	const approved =
		(typeof sent === "string" && directive(sent) === MERGE) ||
		sent?.trim().toLowerCase() === TYPED_MERGE;
	// Approved, it is history: a line of splates's, the Merged report below
	// it the one card that says how the task ended. Show opens it again.
	const [shown, setShown] = useState(false);
	const live = useContext(MergeCardContext)?.tasks.find(
		(each) => each.task === review.task,
	);
	const record = cardRecord(live?.plan);
	// What it built, as the card lists it; an older card without the list
	// keeps its Before, After and Notes.
	const built = changesOf(review.details);
	// A record's After already says what the summary would.
	const summary = record === null ? review.summary : "";
	const notes = notesOf(review.details, record?.after ?? "");
	const prose = [summary, notes].filter(Boolean).join("\n\n");
	const card = (
		<CardShell
			label={`review ${review.task}`}
			Icon={GitMergeIcon}
			title="Ready to merge"
			tone={approved ? "neutral" : "success"}
			task={review.task}
			base={review.base}
			folded={sent !== null && !approved}
			sheet={
				approved
					? false
					: {
							title: "Ready to merge",
							action: send !== null ? "Answer" : "Open",
							waiting: send !== null,
						}
			}
			aside={
				sent === null || approved ? undefined : (
					<span className="text-muted-foreground text-xs">Changes asked</span>
				)
			}
		>
			{/* What deciding to merge takes: what was built, change by change;
			an older card without that list shows its record with the agent's
			Notes, or without a record, the summary and what follows it as one
			body. */}
			<div>
				{built.length > 0 ? (
					<ReviewChanges
						record={record}
						summary={review.summary}
						changes={built}
					/>
				) : record !== null ? (
					<BeforeAfter record={record} className={PADDED}>
						{notes !== "" && <Notes text={notes} />}
					</BeforeAfter>
				) : (
					prose !== "" && <CardBody text={prose} />
				)}
			</div>
			{sent !== null && !approved && (
				// What the person replied, as it was sent: the card keeps it.
				<CardFooter
					note={
						<span className="flex items-start gap-2 text-foreground text-sm">
							<span className="shrink-0 text-muted-foreground">Asked for</span>
							<Markdown
								text={sent}
								className="min-w-0 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
							/>
						</span>
					}
					sheetNote={
						<span className="flex items-start gap-2 text-foreground text-sm">
							<span className="shrink-0 text-muted-foreground">Asked for</span>
							<Markdown
								text={sent}
								className="min-w-0 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
							/>
						</span>
					}
					actions={[]}
				/>
			)}
			{send !== null && (
				<>
					<div ref={footer} className="border-t px-4 py-3">
						<CardBox
							ref={box}
							aria-label={`Changes to ${review.task}`}
							value={changes}
							placeholder="Say what to change…"
							onValue={setChanges}
							files={files.of(CHANGES)}
							onKeyDown={(event) => {
								// Enter sends, as in the composer; Shift+Enter is a new line.
								if (event.key === "Enter" && !event.shiftKey) {
									event.preventDefault();
									ask();
								}
							}}
							className="min-h-9 pointer-coarse:min-h-11"
						/>
					</div>
					<CardFooter
						note={
							!touch ? (
								asked === "" ? (
									<span>
										<Kbd>Tab</Kbd> to merge
									</span>
								) : (
									<span>
										<Kbd>↵</Kbd> sends changes
									</span>
								)
							) : undefined
						}
						actions={
							asked === "" && !attached && !taking
								? [
										{
											label: "Merge",
											Icon: GitMergeIcon,
											tone: "success",
											primary: true,
											onClick: () => void attempt(send(MERGE), "Not sent"),
										},
									]
								: [
										{
											label: "Send",
											Icon: SendHorizontalIcon,
											primary: true,
											onClick: () => finishThen(() => setSendTaken(true)),
										},
									]
						}
						refusal={refusal}
					/>
				</>
			)}
		</CardShell>
	);
	if (!approved) {
		return card;
	}
	return (
		<div className="my-6">
			<SplatesEvent
				event={{
					words: ["Review approved", { kind: "task", task: review.task }],
					act: { label: shown ? "Hide" : "Show", run: () => setShown(!shown) },
				}}
			/>
			{shown && card}
		</div>
	);
}

/**
 * Shows a `data-review` part in a thread as a review panel, apart from
 * questions. Merge, or what to change, is sent from the panel itself.
 */
export const ReviewUI = makeAssistantDataUI<{ review: Review }>({
	name: "review",
	render: ({ data }) => (
		<InMessage>
			<MessageReview review={data.review} />
		</InMessage>
	),
});

/** The review of the message it is in, kept as a draft under that message. */
export function MessageReview({ review }: { review: Review }): JSX.Element {
	const message = useAuiState((state) => state.message.id);
	return <ReviewPanel review={review} draft={`review:${message}`} />;
}

/** The padding a card's own text keeps from its edges. */
const PADDED = "px-4 py-3.5 @max-md:py-2.5";

/** A card's markdown, with no margin above its first paragraph or below its last. */
const TIGHT =
	"text-sm [&_img]:rounded-lg [&_img]:ring-1 [&_img]:ring-border [&_p:first-child]:mt-0 [&_p:last-child]:mb-0";

/** What the agent says beyond the task record, under its own label. */
function Notes({
	text,
	ruled = true,
}: {
	text: string;
	ruled?: boolean;
}): JSX.Element {
	return (
		<CardSection label="notes" title="Notes" ruled={ruled}>
			<Markdown text={text} className={TIGHT} />
		</CardSection>
	);
}

/** A markdown image, its address in group 1, bare or in angle brackets. */
const IMAGE = /!\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)[^)]*\)/g;

/**
 * A review's `details` as its Notes show them: each picture `after` already
 * shows taken out, and "" when nothing else is left.
 */
export function notesOf(details: string, after: string): string {
	const shown = new Set(
		Array.from(after.matchAll(IMAGE), (each) => address(each[1] ?? "")),
	);
	return details
		.replace(IMAGE, (image, at: string) =>
			shown.has(address(at)) ? "" : image,
		)
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function address(written: string): string {
	return written.replace(/^<|>$/g, "").trim();
}
