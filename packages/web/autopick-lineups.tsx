import type { Lineup } from "@splates/server/autopick";
import { LINEUP_COLORS } from "@splates/server/autopick/browser";
import { useReactive } from "core/react";
import { LayersIcon, PlusIcon } from "lucide-react";
import { type JSX, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import { Input } from "#web/components/ui/input.tsx";
import { cn } from "#web/lib/utils.ts";
import { useWide } from "./app-nav";
import { LineupPicks } from "./autopick-lineup-picks";
import { LINEUP_LOOKS, pickNames } from "./autopick-looks";
import type { RulesEditor } from "./autopick-rules";
import { GalleryCardAction, GalleryGrid, IconBadge } from "./gallery-card";
import { PageSection } from "./page-section";
import { Refusal, useRefusal } from "./refusal";

/**
 * Edit Autopick lineups, each a calm gallery card; Apply saves one lineup and
 * Cancel drops its edits. Pass `open` and `onOpen` to hold which lineup is
 * open from outside, as the Autopick page does to put New lineup in its
 * header; without them it keeps its own and offers New lineup itself.
 */
export function LineupsTab({
	editor,
	open: held,
	onOpen,
}: {
	editor: RulesEditor;
	/** The lineup being edited, by id, or null. */
	open?: string | null;
	onOpen?: (id: string | null) => void;
}): JSX.Element {
	const lineups = useReactive(editor, (each) => each.draft.lineups, [
		"changed",
	]);
	const [own, setOwn] = useState<string | null>(null);
	const controlled = onOpen !== undefined;
	const open = controlled ? (held ?? null) : own;
	const setOpen = controlled ? onOpen : setOwn;
	const { refusal, attempt } = useRefusal();
	const wide = useWide();
	const finish = async (id: string) => {
		await editor.apply({ lineup: id });
		setOpen(null);
	};
	const remove = async (id: string) => {
		await editor.deleteLineup(id);
		setOpen(null);
	};
	return (
		<PageSection
			title="Lineups"
			count={lineups.length}
			aside={
				!controlled && (
					<Button
						variant="outline"
						size="sm"
						disabled={open !== null}
						onClick={() => setOpen(editor.addLineup())}
					>
						<PlusIcon data-icon="inline-start" />
						New lineup
					</Button>
				)
			}
			description="First choice first. The next pick steps in when a plan runs low."
		>
			<GalleryGrid as="ul">
				{lineups.map((lineup) => {
					const routes = editor.uses(lineup.id).length;
					const editing = open === lineup.id;
					return (
						<li
							key={lineup.id}
							className={cn(
								"min-w-0",
								// Open, it takes the grid's whole row, so its editor has room.
								editing && "sm:col-span-2",
							)}
						>
							<Card
								render={<section />}
								aria-label={`Lineup ${lineup.name}`}
								className="interactive-surface flex min-w-0 flex-col shadow-none"
							>
								<div className="flex min-w-0 items-center gap-3 px-3.5 py-3">
									<IconBadge className={LINEUP_LOOKS[lineup.color].badge}>
										<LayersIcon />
									</IconBadge>
									<div className="flex min-w-0 flex-1 flex-col gap-0.5">
										<span className="flex min-w-0 items-baseline gap-1.5">
											<span className="truncate font-medium text-[14px] leading-[1.3]">
												{lineup.name || "Untitled"}
											</span>
											<span className="shrink-0 text-[12px] text-muted-foreground">
												· {routes} {routes === 1 ? "route" : "routes"}
											</span>
										</span>
										<span className="truncate text-[12.5px] text-muted-foreground leading-[1.35]">
											{lineup.picks
												.map((pick) => {
													const names = pickNames(editor.agents, pick);
													return `${names.agent} · ${names.model}`;
												})
												.join(" → ")}
										</span>
									</div>
									<GalleryCardAction
										aria-label={`Edit ${lineup.name}`}
										disabled={open !== null && !editing}
										onClick={() => setOpen(lineup.id)}
									>
										Edit
									</GalleryCardAction>
								</div>
								{editing && (
									<div className="flex flex-col gap-4 border-t bg-muted/20 p-4">
										<LineupEditor
											editor={editor}
											lineup={lineup}
											phone={!wide}
											onDeleted={() =>
												void attempt(remove(lineup.id), "Lineup not deleted")
											}
										/>
										<div className="flex justify-end gap-2">
											<Button
												variant="outline"
												onClick={() => {
													editor.discardLineup(lineup.id);
													setOpen(null);
												}}
											>
												Cancel
											</Button>
											<Button
												onClick={() =>
													void attempt(finish(lineup.id), "Lineup not applied")
												}
											>
												Apply
											</Button>
										</div>
									</div>
								)}
							</Card>
						</li>
					);
				})}
			</GalleryGrid>
			<Refusal refusal={refusal} />
		</PageSection>
	);
}

/** A lineup's name, color and picks, and Delete while no cell sends it tasks. */
function LineupEditor({
	editor,
	lineup,
	phone = false,
	onDeleted,
}: {
	editor: RulesEditor;
	lineup: Lineup;
	phone?: boolean;
	onDeleted: () => void;
}): JSX.Element {
	const used = editor.uses(lineup.id).length > 0;
	const remove = (
		<Button
			type="button"
			variant="outline"
			size={phone ? "default" : "sm"}
			disabled={used}
			onClick={() => {
				onDeleted();
			}}
			className={cn(phone && "w-full")}
		>
			{phone ? (used ? "Delete lineup · in use" : "Delete lineup") : "Delete"}
		</Button>
	);
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-1.5">
				<div className="flex flex-wrap items-center gap-3">
					<Input
						aria-label="Lineup name"
						value={lineup.name}
						onChange={(event) =>
							editor.rename(lineup.id, event.currentTarget.value)
						}
						className={cn("font-semibold", phone ? "w-full" : "w-64")}
					/>
					<div role="radiogroup" aria-label="Color" className="flex gap-1.5">
						{LINEUP_COLORS.map((color) => (
							// biome-ignore lint/a11y/useSemanticElements: a color swatch as a radio
							<button
								key={color}
								type="button"
								role="radio"
								aria-checked={lineup.color === color}
								aria-label={color}
								onClick={() => editor.recolor(lineup.id, color)}
								className={cn(
									"size-7 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
									LINEUP_LOOKS[color].dot,
									lineup.color === color &&
										"ring-2 ring-foreground ring-offset-2 ring-offset-card",
								)}
							/>
						))}
					</div>
					{!phone && <span className="ml-auto">{remove}</span>}
				</div>
				{!phone && used && (
					<p className="text-muted-foreground text-xs">
						Delete is off while cells use this lineup.
					</p>
				)}
			</div>
			<span className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
				Tried in order
			</span>
			<LineupPicks editor={editor} lineup={lineup} phone={phone} />
			{phone && remove}
		</div>
	);
}
