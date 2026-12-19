import type { Steps } from "@splates/server/plans/browser";
import { useResource } from "core/react";
import { CheckIcon } from "lucide-react";
import { type JSX, useContext, useState } from "react";
import { BoxFiles } from "./box-files";
import { CardBox } from "./card-box";
import { CardFooter } from "./card-footer";
import { ReplyContext } from "./card-reply";
import { doneFrom, type Finished } from "./steps-asked";

const NOTE = "note";

/**
 * The foot of a Steps card: Done tells the agent, once, that the person is
 * finished, checked off or not, with an optional note beside it. Once told,
 * it stays finished and sends nothing more.
 */
export function DoneBar({
	steps,
	done,
	finished,
	onSent,
}: {
	steps: Steps;
	/** How many steps are checked off. */
	done: number;
	/** The Done already sent for this version, read from the thread, or null. */
	finished: Finished | null;
	/** Called once Done is sent. */
	onSent?: () => void;
}): JSX.Element | null {
	const send = useContext(ReplyContext)?.send ?? null;
	const [note, setNote] = useState("");
	const [sending, setSending] = useState(false);
	const files = useResource(() => new BoxFiles(), []);
	// What was sent from here, until the thread holds it.
	const [sent, setSent] = useState<Finished | null>(null);
	const count = steps.steps.length;
	const told = finished ?? sent;
	if (told !== null) {
		const toldNote = (
			<div className="flex w-full flex-col gap-2">
				<div className="flex items-center gap-2.5">
					<span
						role="status"
						className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[min(var(--radius-md),10px)] border border-success/30 bg-success/10 px-2 font-medium text-success text-xs"
					>
						<CheckIcon className="size-3" />
						Done
					</span>
					<span className="text-muted-foreground text-xs tabular-nums">
						{told.checked} of {told.count} checked
					</span>
				</div>
				{told.note !== "" && (
					<div className="whitespace-pre-wrap text-[0.8125rem] text-foreground">
						{told.note}
					</div>
				)}
			</div>
		);
		return (
			<CardFooter fillNote note={toldNote} sheetNote={toldNote} actions={[]} />
		);
	}
	if (send === null) {
		return null;
	}
	const finish = () => {
		if (sending) {
			return;
		}
		setSending(true);
		const out = files.out([{ name: NOTE, text: note }]);
		void send(doneFrom(steps, done, out.texts[0] ?? ""), out.files)
			.then(() => {
				files.clear();
				setSent({
					title: steps.title,
					checked: Math.min(done, count),
					count,
					note: note.trim(),
				});
				onSent?.();
			})
			.finally(() => setSending(false));
	};
	const box = (
		<div className="min-w-0 flex-1">
			<CardBox
				aria-label="Note for the agent"
				placeholder="Add a note (optional)"
				value={note}
				onValue={setNote}
				files={files.of(NOTE)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
						event.preventDefault();
						finish();
					}
				}}
			/>
		</div>
	);
	return (
		<CardFooter
			fillNote
			note={box}
			sheetNote={box}
			actions={[
				{
					label: "Done",
					Icon: CheckIcon,
					primary: true,
					disabled: sending,
					onClick: finish,
				},
			]}
		/>
	);
}
