import { useReactive } from "core/react";

import { type JSX, useEffect, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import {
	Field,
	FieldDescription,
	FieldLabel,
} from "#web/components/ui/field.tsx";
import { Input } from "#web/components/ui/input.tsx";
import { Switch } from "#web/components/ui/switch.tsx";
import { cn } from "#web/lib/utils.ts";
import { LineupsTab } from "./autopick-lineups";
import { RoutesTab } from "./autopick-routes";
import { StackedBlocksSkeleton } from "./loading-skeleton";
import { PageSection } from "./page-section";
import { Refusal, useRefusal } from "./refusal";
import type { RulesEditor } from "./rules-editor";

/**
 * Lineups, route assignments and settings, each applied independently.
 */
export function RulesEditorView({
	editor,
	mark = null,
	counts = {},
	onLog,
	lineup,
	onLineup,
}: {
	editor: RulesEditor;
	/** The lineup being edited, by id, held by a page that offers New lineup itself. */
	lineup?: string | null;
	/** With `lineup`: opens a lineup, or closes them all on null. */
	onLineup?: (id: string | null) => void;
	/** The cell to set the routes on, `bugfix.deep`; null for none. */
	mark?: string | null;
	/** How many picks the log holds for each cell, by `cellKey`. */
	counts?: Readonly<Record<string, number>>;
	/** Lists the picks made for `cell`; without it, no offer. */
	onLog?: (cell: string) => void;
}): JSX.Element {
	const { fileProblem, loadProblem, saved, saving } = useReactive(
		editor,
		(each) => ({
			dirty: each.dirty,
			problem: each.problem,
			fileProblem: each.fileProblem,
			loadProblem: each.loadProblem,
			saved: each.saved,
			saving: each.saving,
		}),
		["changed"],
	);
	const { refusal, attempt } = useRefusal();

	useEffect(() => void editor.load(), [editor]);
	if (loadProblem !== null) {
		return (
			<p role="alert" className="text-destructive text-sm">
				Could not read your Autopick settings: {loadProblem}
			</p>
		);
	}
	if (saved === null) {
		return <StackedBlocksSkeleton label="Reading your Autopick settings" />;
	}
	return (
		<div className="flex flex-col gap-6">
			{fileProblem !== null && (
				<p role="alert" className="text-destructive text-sm">
					{fileProblem} Applying replaces it.
				</p>
			)}
			<fieldset disabled={saving} className="min-w-0">
				<LineupsTab editor={editor} open={lineup} onOpen={onLineup} />
			</fieldset>
			<PageSection
				label="Route assignments"
				title="Routes"
				description="Select cells to assign them to a lineup."
			>
				<RoutesTab
					key={mark ?? ""}
					editor={editor}
					mark={mark}
					counts={counts}
					onLog={onLog}
				/>
			</PageSection>
			<PageSection
				title="Settings"
				description="Confidence, plan limits and the holdout."
			>
				<fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
					<Threshold editor={editor} />
					<PlanLimits editor={editor} />
					<HoldingOut editor={editor} />
					<Button
						className="self-end"
						disabled={
							saving ||
							(editor.draft.threshold === saved.threshold &&
								JSON.stringify(editor.draft.pace) ===
									JSON.stringify(saved.pace) &&
								JSON.stringify(editor.draft.expiring) ===
									JSON.stringify(saved.expiring) &&
								JSON.stringify(editor.draft.holdout) ===
									JSON.stringify(saved.holdout))
						}
						onClick={() =>
							void attempt(editor.apply("settings"), "Settings not applied")
						}
					>
						Apply settings
					</Button>
				</fieldset>
				<Refusal refusal={refusal} />
			</PageSection>
		</div>
	);
}

/** How sure the judge has to be before a kind or depth is not unsure. */
function Threshold({ editor }: { editor: RulesEditor }): JSX.Element {
	const percent = useReactive(editor, (each) => each.percent, ["changed"]);
	return (
		<Card>
			<Field className="p-4">
				<FieldLabel htmlFor="auto-pick-threshold">
					How sure the judge has to be, in percent
				</FieldLabel>
				<div>
					<PercentInput
						id="auto-pick-threshold"
						value={percent}
						onCommit={(value) => editor.setPercent(value)}
					/>
				</div>
				<FieldDescription>
					Below it, the task's kind or difficulty counts as Unsure, and it takes
					that row or column.
				</FieldDescription>
			</Field>
		</Card>
	);
}

const NORMAL_CAP_PRESETS = [75, 85, 90, 95] as const;
const EXPIRING_LEAD_PRESETS = [10, 15, 25] as const;
const EXPIRING_CAP_PRESETS = [90, 95, 100] as const;
const PACE_SLACK_PRESETS = [5, 10, 20] as const;

/** Unified plan limits: normal cap, before-reset burn-down, and ahead-of-pace slack. */
function PlanLimits({ editor }: { editor: RulesEditor }): JSX.Element {
	const { pace, expiring } = useReactive(
		editor,
		(each) => ({ pace: each.pace, expiring: each.expiring }),
		["changed"],
	);
	const normalPercent = Math.round(pace.spent * 100);
	const expiringPercent = Math.round(expiring.spent * 100);
	const leadPercent = Math.round(expiring.lead * 100);
	const slackPercent = Math.round(pace.slack * 100);
	const expiringHeadroom = expiring.on
		? Math.max(0, expiringPercent - normalPercent)
		: 0;
	const keptPercent = Math.max(
		0,
		100 -
			(expiring.on ? Math.max(normalPercent, expiringPercent) : normalPercent),
	);
	const weeklyHours = Math.round((leadPercent / 100) * 168);
	const monthlyDays = ((leadPercent / 100) * 30).toFixed(1).replace(/\.0$/, "");

	return (
		<Card render={<section aria-label="Plan limits" />}>
			<div className="flex flex-col divide-y">
				<div className="flex flex-col gap-2.5 px-4 py-4 sm:px-5">
					<div>
						<h3 className="font-medium text-sm">Plan limits</h3>
						<p className="mt-0.5 text-muted-foreground text-xs">
							How far Autopick uses a plan before falling back to the next pick
							in the lineup.
						</p>
					</div>
					<div
						role="img"
						aria-label={
							expiring.on
								? `Normal cap ${normalPercent}%, before-reset cap ${expiringPercent}%, ${keptPercent}% kept`
								: `Normal cap ${normalPercent}%, ${keptPercent}% kept`
						}
						className="flex h-2 w-full overflow-hidden rounded-full bg-muted"
					>
						<div
							className="h-full bg-foreground transition-[width]"
							style={{ width: `${normalPercent}%` }}
						/>
						{expiringHeadroom > 0 && (
							<div
								className="h-full bg-warning transition-[width]"
								style={{ width: `${expiringHeadroom}%` }}
							/>
						)}
					</div>
					<div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs tabular-nums">
						<span className="flex items-center gap-1.5">
							<span className="size-2 rounded-full bg-foreground" />
							Normal use (0 to {normalPercent}%)
						</span>
						{expiring.on && (
							<span className="flex items-center gap-1.5">
								<span className="size-2 rounded-full bg-warning" />
								{expiringHeadroom > 0
									? `Expiring burn-down (${normalPercent} to ${expiringPercent}%)`
									: `Before reset (${expiringPercent}% cap)`}
							</span>
						)}
						<span className="flex items-center gap-1.5">
							<span className="size-2 rounded-full bg-muted-foreground/35" />
							Always kept ({keptPercent}%)
						</span>
					</div>
				</div>

				<PercentPresetRow
					name="auto-pick-spent"
					label="Normal stopping cap"
					description="Past this share, Autopick passes over the pick. Always applies to 5-hour burst windows."
					presets={NORMAL_CAP_PRESETS}
					enabled
					value={normalPercent}
					onSelect={(percent) => editor.setSpentPercent(percent)}
				/>

				<PercentPresetRow
					name="auto-pick-expiring-lead"
					label="Before-reset window"
					description={
						expiring.on
							? `Final share of a weekly or monthly cycle (~${weeklyHours}h of 7d · ~${monthlyDays}d of 30d). Lifts pacing, holdout, and agent-queue reserve.`
							: "Off: weekly and monthly windows keep normal pacing, holdout, and agent-queue reserves until reset."
					}
					presets={EXPIRING_LEAD_PRESETS}
					enabled={expiring.on}
					value={leadPercent}
					onOff={() => editor.setExpiringOn(false)}
					onSelect={(percent) => {
						editor.setExpiringOn(true);
						editor.setExpiringLeadPercent(percent);
					}}
				/>

				<PercentPresetRow
					name="auto-pick-expiring-spent"
					label="Before-reset stopping cap"
					description="Applies to the expiring weekly or monthly window itself; shorter burst windows stay on the normal cap."
					presets={EXPIRING_CAP_PRESETS}
					enabled
					disabled={!expiring.on}
					value={expiringPercent}
					onSelect={(percent) => editor.setExpiringSpentPercent(percent)}
				/>

				<PercentPresetRow
					name="auto-pick-pace-slack"
					label="Ahead-of-pace slack"
					description="Pass over a pick running this far ahead of elapsed window time. Paused automatically while a plan has an expiring weekly or monthly window."
					presets={PACE_SLACK_PRESETS}
					enabled={pace.on}
					value={slackPercent}
					onOff={() => editor.setPaced(false)}
					onSelect={(percent) => {
						editor.setPaced(true);
						editor.setSlackPercent(percent);
					}}
				/>
			</div>
		</Card>
	);
}

/** One divided row of `PlanLimits`: segmented presets, optional Off, and Custom % input. */
function PercentPresetRow({
	name,
	label,
	description,
	presets,
	enabled,
	disabled = false,
	value,
	onOff,
	onSelect,
}: {
	name: string;
	label: string;
	description: string;
	presets: readonly number[];
	enabled: boolean;
	disabled?: boolean;
	value: number;
	onOff?: () => void;
	onSelect: (percent: number) => void;
}): JSX.Element {
	const [customOpen, setCustomOpen] = useState(false);
	const isPreset = presets.includes(value);
	const showCustom = enabled && (customOpen || !isPreset);

	return (
		<div
			className={cn(
				"flex items-start gap-6 px-4 py-3.5 max-sm:flex-col max-sm:gap-2 sm:px-5 sm:py-4",
				disabled && "opacity-50",
			)}
		>
			<div className="min-w-0 flex-1">
				<div className="font-medium text-sm">{label}</div>
				<p className="mt-0.5 text-muted-foreground text-xs">{description}</p>
			</div>
			<div className="flex shrink-0 flex-col items-end gap-2 max-sm:items-start">
				<fieldset
					aria-label={label}
					disabled={disabled}
					className="flex shrink-0 flex-wrap rounded-md bg-muted p-0.5"
				>
					{onOff !== undefined && (
						<label
							className={cn(
								"cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-ring rounded-[calc(var(--radius)-4px)] px-2.5 py-1 text-muted-foreground text-xs hover:text-foreground sm:px-3",
								!enabled && "bg-card text-foreground shadow-sm",
							)}
						>
							<input
								type="radio"
								name={name}
								value="off"
								checked={!enabled}
								onChange={() => {
									setCustomOpen(false);
									onOff();
								}}
								className="sr-only"
							/>
							Off
						</label>
					)}
					{presets.map((preset) => {
						const checked = enabled && !showCustom && value === preset;
						return (
							<label
								key={preset}
								className={cn(
									"cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-ring rounded-[calc(var(--radius)-4px)] px-2.5 py-1 text-muted-foreground text-xs tabular-nums hover:text-foreground sm:px-3",
									checked && "bg-card text-foreground shadow-sm",
								)}
							>
								<input
									type="radio"
									name={name}
									value={String(preset)}
									checked={checked}
									onChange={() => {
										setCustomOpen(false);
										onSelect(preset);
									}}
									className="sr-only"
								/>
								{preset}%
							</label>
						);
					})}
					<label
						className={cn(
							"cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-ring rounded-[calc(var(--radius)-4px)] px-2.5 py-1 text-muted-foreground text-xs hover:text-foreground sm:px-3",
							showCustom && "bg-card text-foreground shadow-sm",
						)}
					>
						<input
							type="radio"
							name={name}
							value="custom"
							checked={showCustom}
							onChange={() => {
								setCustomOpen(true);
								if (!enabled) {
									onSelect(
										value > 0 ? value : (presets[1] ?? presets[0] ?? 15),
									);
								}
							}}
							className="sr-only"
						/>
						Custom
					</label>
				</fieldset>
				{showCustom && (
					<span className="flex items-center gap-1.5 text-muted-foreground text-xs">
						<PercentInput
							id={`${name}-custom`}
							ariaLabel={`Custom ${label.toLowerCase()}`}
							disabled={disabled}
							value={value}
							onCommit={onSelect}
						/>
						%
					</span>
				)}
			</div>
		</div>
	);
}

/**
 * Whether a share of tasks starts one difficulty easier than judged, as an
 * experiment measuring whether a lineup is stronger than its tasks need.
 */
function HoldingOut({ editor }: { editor: RulesEditor }): JSX.Element {
	const holdout = useReactive(editor, (each) => each.holdout, ["changed"]);
	return (
		<Card
			render={<section aria-label="Holdout" />}
			className="flex flex-col gap-4 p-4"
		>
			<h3 className="font-medium text-sm">Holdout</h3>
			<Field orientation="horizontal">
				<Switch
					id="auto-pick-held-out"
					checked={holdout.on}
					onCheckedChange={(checked) => editor.setHeldOut(checked)}
				/>
				<FieldLabel htmlFor="auto-pick-held-out">
					Start a share of tasks one difficulty easier, as an experiment
				</FieldLabel>
			</Field>
			<Field data-disabled={!holdout.on || undefined}>
				<FieldLabel htmlFor="auto-pick-holdout-share">
					How many tasks to hold out, in percent
				</FieldLabel>
				<div>
					<PercentInput
						id="auto-pick-holdout-share"
						disabled={!holdout.on}
						value={Math.round(holdout.share * 100)}
						onCommit={(value) => editor.setHoldoutPercent(value)}
					/>
				</div>
				<FieldDescription>
					A held-out Deep task starts on its Moderate cell's pick, a Moderate
					one on its Shallow cell's, on the same agent, so their outcomes show
					whether a lineup is stronger than its tasks need. It trades some
					quality for knowing; its conversation says so, with an Undo.
				</FieldDescription>
			</Field>
		</Card>
	);
}

/**
 * A percent field that keeps what is typed, empty included, until it loses
 * focus; each whole number in it is passed on as it is typed, and the
 * field shows the value in force again once it is left.
 */
function PercentInput({
	id,
	ariaLabel,
	value,
	disabled,
	onCommit,
}: {
	id: string;
	ariaLabel?: string;
	value: number;
	disabled?: boolean;
	onCommit: (value: number) => void;
}): JSX.Element {
	const [typed, setTyped] = useState<string | null>(null);
	return (
		<Input
			id={id}
			aria-label={ariaLabel}
			type="number"
			inputMode="numeric"
			min={0}
			max={100}
			step={5}
			className="w-24"
			disabled={disabled}
			value={typed ?? value}
			onChange={(event) => {
				const text = event.currentTarget.value;
				setTyped(text);
				if (text !== "") {
					onCommit(event.currentTarget.valueAsNumber);
				}
			}}
			onBlur={() => setTyped(null)}
		/>
	);
}
