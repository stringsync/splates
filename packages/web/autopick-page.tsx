import type { AutopickRulesView } from "@splates/server/autopick";
import type { TaskRecord } from "@splates/server/board/browser";
import type { Details } from "@splates/server/tasks";
import { Scroll } from "core/browser";
import { useReactive } from "core/react";
import { ChevronRightIcon, ListIcon, PlusIcon } from "lucide-react";
import { type JSX, useEffect, useRef, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#web/components/ui/collapsible.tsx";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#web/components/ui/dialog.tsx";
import { AutopickAvoided } from "./autopick-avoided";
import { AutopickImprovements } from "./autopick-improvements";
import { AutopickLog } from "./autopick-log";
import { RulesEditorView } from "./autopick-rules-editor";
import { autopickRuns } from "./autopick-runs";
import { AutopickScorecard } from "./autopick-scorecard";
import { IconBadge } from "./gallery-card";
import { guardNavigation } from "./navigation-guard";
import { PageHeaderCta } from "./page-header";
import { useReading } from "./page-readings";
import { PageSection } from "./page-section";
import { cellKeyLabel, pickedCell, RulesEditor } from "./rules-editor";
import { TopBar } from "./top-bar";

/**
 * The Autopick page: edit its routes and lineups and see what they picked.
 * Pass `mark` to open the routes on a cell, as the log's Edit route does.
 */
export function AutopickPage({
	mark,
	tasks,
	todos,
	opens,
}: {
	/** The cell to set the routes on, `bugfix.deep`, or null. */
	mark: string | null;
	tasks: readonly Details[];
	todos: readonly TaskRecord[];
	opens: { todo: (id: number) => void; task: (task: string) => void };
}): JSX.Element {
	const last = useReading("autopick-rules", () => ({
		view: null as AutopickRulesView | null,
	}));
	const [editor] = useState(() => new RulesEditor(undefined, last));
	// Leaving with edits unsaved asks first, here and on a reload.
	const [leaving, setLeaving] = useState<(() => void) | null>(null);
	const pending = useReactive(editor, (each) => each.dirty || each.saving, [
		"changed",
	]);
	useEffect(
		() =>
			guardNavigation((proceed) => {
				if (!editor.dirty && !editor.saving) {
					return true;
				}
				setLeaving(() => proceed);
				return false;
			}),
		[editor],
	);
	useEffect(() => {
		if (!pending) {
			return;
		}
		const ask = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", ask);
		return () => window.removeEventListener("beforeunload", ask);
	}, [pending]);
	// The cell whose picks the log lists, `bugfix.deep`; null for all of them.
	const [only, setOnly] = useState<string | null>(null);
	const [logOpen, setLogOpen] = useState(false);
	const saved = useReactive(editor, (each) => each.saved, ["changed"]);
	const saving = useReactive(editor, (each) => each.saving, ["changed"]);
	// The lineup being edited, so the header's New lineup can open one.
	const [lineup, setLineup] = useState<string | null>(null);
	const history = useRef<HTMLElement>(null);

	const showLog = (cell: string) => {
		setOnly(cell);
		setLogOpen(true);
		Scroll.reveal(
			() =>
				history.current?.querySelector<HTMLElement>(
					"[data-slot=collapsible-trigger]",
				) ?? null,
			{ block: "start" },
		);
	};
	const runs = autopickRuns(tasks, todos);
	const counts = runs.reduce<Record<string, number>>((all, run) => {
		const cell = pickedCell(run.picked);
		all[cell] = (all[cell] ?? 0) + 1;
		return all;
	}, {});
	return (
		<>
			<section aria-label="Autopick" className="flex min-w-0 flex-col gap-6">
				<TopBar
					title="Autopick"
					primaryAction={
						<PageHeaderCta
							disabled={saved === null || saving || lineup !== null}
							onClick={() => setLineup(editor.addLineup())}
						>
							<PlusIcon aria-hidden />
							New lineup
						</PageHeaderCta>
					}
				/>
				<AutopickImprovements />
				<AutopickAvoided />
				<RulesEditorView
					editor={editor}
					mark={mark}
					counts={counts}
					onLog={showLog}
					lineup={lineup}
					onLineup={setLineup}
				/>
				<PageSection ref={history} title="Pick history">
					<Collapsible
						open={logOpen}
						onOpenChange={setLogOpen}
						className="flex flex-col gap-2"
					>
						<CollapsibleTrigger
							render={
								<button
									type="button"
									className="group interactive-surface flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-3 text-left text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
								/>
							}
						>
							<IconBadge>
								<ListIcon />
							</IconBadge>
							<span className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span className="truncate font-medium text-[14px] leading-[1.3]">
									Log of picks ({runs.length})
									{only !== null && ` · ${cellKeyLabel(only)} only`}
								</span>
								<span className="truncate text-[12.5px] text-muted-foreground leading-[1.35]">
									Every pick Autopick made, newest first
								</span>
							</span>
							{/* Turns at once, with no animation, as the page's tabs switch. */}
							<ChevronRightIcon
								aria-hidden
								className="size-4 shrink-0 text-muted-foreground group-aria-expanded:rotate-90"
							/>
						</CollapsibleTrigger>
						<CollapsibleContent className="flex flex-col gap-2 pt-2">
							{only !== null && (
								<button
									type="button"
									className="self-start text-muted-foreground text-xs underline"
									onClick={() => setOnly(null)}
								>
									Show every pick
								</button>
							)}
							<AutopickLog
								tasks={tasks}
								todos={todos}
								opens={opens}
								only={only}
							/>
						</CollapsibleContent>
					</Collapsible>
				</PageSection>
				<AutopickScorecard rules={saved ?? editor.draft} onCell={showLog} />
			</section>
			<Dialog
				open={leaving !== null}
				onOpenChange={(open) => {
					if (!open) {
						setLeaving(null);
					}
				}}
			>
				<DialogContent showCloseButton={false}>
					<DialogHeader>
						<DialogTitle>Leave without saving?</DialogTitle>
						<DialogDescription>
							{editor.saving
								? "Your Autopick changes have not finished saving. Leave anyway?"
								: "Your Autopick changes are not saved. Leaving drops them."}
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<DialogClose render={<Button variant="outline" />}>
							Keep editing
						</DialogClose>
						<Button
							variant="destructive"
							onClick={() => {
								const proceed = leaving;
								setLeaving(null);
								if (!editor.saving) {
									editor.discard();
								}
								proceed?.();
							}}
						>
							Leave without saving
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
