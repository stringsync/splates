import {
	AGENT_QUEUE_BUDGET_PRESETS,
	AGENT_QUEUE_CAP_PRESETS,
	AGENT_QUEUE_RESERVE_PRESETS,
	type AgentQueueLevel,
} from "@splates/server/queue/browser";
import type { SlotsSnapshot } from "@splates/server/slots";
import { useReactive, useResource } from "core/react";
import { CloudIcon, MonitorIcon } from "lucide-react";
import { type JSX, useEffect, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import { Input } from "#web/components/ui/input.tsx";
import { cn } from "#web/lib/utils.ts";
import { AgentSettingsController } from "./agent-settings-controller";
import { SlotStepper, useSlots } from "./agent-slots";
import { revertSlots, setBaseSlots } from "./api";
import { notifySlots } from "./machine";
import { Refusal, useRefusal } from "./refusal";
import type { Category } from "./settings";

const LEVELS: readonly {
	value: AgentQueueLevel;
	title: string;
	description: string;
}[] = [
	{
		value: "never",
		title: "Never",
		description: "Agents ask with a queue card, as today.",
	},
	{
		value: "safe",
		title: "Safe tasks only",
		description:
			"Small, revertible work in the same project that spends nothing outside it. Anything else still gets a queue card.",
	},
	{
		value: "any",
		title: "Any task",
		description:
			"Agents queue anything. The task still asks before costly or irreversible work.",
	},
];

const SEARCH_TEXT = [
	"agents",
	"agent slot limit base slot limit slots this mac all projects boost revert re-engaging",
	"agents may queue tasks themselves",
	"without asking you first within the limits below",
	"never safe tasks only any task queue card",
	"most an agent queues per conversation cap limit",
	"quota reserve plan window left held waiting",
	"budget tokens chain spend 2M 5M 10M",
].join(" ");

/** Whether the Settings category `category` is Agents and a search for `query` finds it. */
export function matchesAgentSettings(
	category: Category,
	query: string,
): boolean {
	if (category !== "Agents") {
		return false;
	}
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	return words.every((word) => SEARCH_TEXT.includes(word));
}

/**
 * Per-project server settings for agent auto-queue, shown in the Agents
 * section of the Settings dialog.
 */
export function AgentSettings({
	project = "this project",
}: {
	project?: string;
}): JSX.Element {
	const controller = useResource(() => new AgentSettingsController(), []);
	useEffect(() => {
		void controller.load();
	}, [controller]);
	const { value, loaded, customOpen, customText, refusal } = useReactive(
		controller,
		(each) => ({
			value: each.value,
			loaded: each.loaded,
			customOpen: each.customOpen,
			customText: each.customText,
			refusal: each.refusal,
		}),
		["changed"],
	);

	const isPreset = (AGENT_QUEUE_CAP_PRESETS as readonly number[]).includes(
		value.perConversationCap,
	);
	const showCustom = customOpen || !isPreset;

	return (
		<div className="flex flex-col">
			<MachineSlotSection />

			<p className="mb-4 flex items-center gap-1.5 text-muted-foreground text-xs">
				<CloudIcon className="size-3.5 shrink-0" aria-hidden="true" />
				<span>
					Saved on the server for{" "}
					<strong className="font-medium text-foreground">{project}</strong>, on
					every device. Agents can’t change these.
				</span>
			</p>

			<Refusal refusal={refusal} className="mb-3" />

			<fieldset disabled={!loaded} className="flex flex-col">
				<legend className="font-medium text-sm">
					Agents may queue tasks themselves
				</legend>
				<p className="mt-0.5 text-muted-foreground text-xs">
					Without asking you first, within the limits below.
				</p>
				<div className="mt-2.5 flex flex-col gap-1.5">
					{LEVELS.map((option) => {
						const checked = value.level === option.value;
						return (
							<label
								key={option.value}
								className={cn(
									"flex cursor-pointer items-start gap-2.5 rounded-2xl border px-4 py-3 transition-colors hover:bg-muted/50",
									checked
										? "border-primary bg-accent hover:bg-accent"
										: "border-border bg-card",
								)}
							>
								<input
									type="radio"
									name="agent-queue-level"
									value={option.value}
									checked={checked}
									onChange={() =>
										void controller.update({ level: option.value })
									}
									className="sr-only"
								/>
								<span
									aria-hidden="true"
									className={cn(
										"mt-0.5 size-4 shrink-0 rounded-full border",
										checked
											? "border-[5px] border-primary"
											: "border-[1.5px] border-input",
									)}
								/>
								<span className="min-w-0 flex-1">
									<span className="block text-sm leading-snug">
										{option.title}
									</span>
									<span className="mt-0.5 block text-muted-foreground text-xs leading-relaxed">
										{option.description}
									</span>
								</span>
							</label>
						);
					})}
				</div>
			</fieldset>

			<Card className="mt-5 rounded-2xl">
				<div className="flex flex-col divide-y">
					<div className="flex items-start gap-6 px-4 py-3.5 max-sm:flex-col max-sm:gap-2 sm:px-5 sm:py-4">
						<div className="min-w-0 flex-1">
							<div className="font-medium text-sm">
								Most an agent queues per conversation
							</div>
							<p className="mt-0.5 text-muted-foreground text-xs">
								After this, the agent asks with a queue card.
							</p>
						</div>
						<div className="flex shrink-0 flex-col items-end gap-2 max-sm:items-start">
							<fieldset
								aria-label="Most an agent queues per conversation"
								disabled={!loaded}
								className="flex shrink-0 rounded-md bg-muted p-0.5"
							>
								{AGENT_QUEUE_CAP_PRESETS.map((preset) => {
									const checked =
										!showCustom && value.perConversationCap === preset;
									return (
										<label
											key={preset}
											className={cn(
												"cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-ring rounded-[calc(var(--radius)-4px)] px-3 py-1 text-muted-foreground text-xs hover:text-foreground",
												checked && "bg-card text-foreground shadow-sm",
											)}
										>
											<input
												type="radio"
												name="agent-queue-cap"
												value={String(preset)}
												checked={checked}
												onChange={() => controller.selectPreset(preset)}
												className="sr-only"
											/>
											{preset}
										</label>
									);
								})}
								<label
									className={cn(
										"cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-ring rounded-[calc(var(--radius)-4px)] px-3 py-1 text-muted-foreground text-xs hover:text-foreground",
										showCustom && "bg-card text-foreground shadow-sm",
									)}
								>
									<input
										type="radio"
										name="agent-queue-cap"
										value="custom"
										checked={showCustom}
										onChange={() => controller.openCustom()}
										className="sr-only"
									/>
									Custom
								</label>
							</fieldset>
							{showCustom && (
								<span className="flex items-center gap-2 text-muted-foreground text-xs">
									<Input
										type="number"
										inputMode="numeric"
										min={1}
										aria-label="Custom per-conversation cap"
										value={customText}
										disabled={!loaded}
										aria-invalid={
											customText === "" ||
											!Number.isInteger(Number(customText)) ||
											Number(customText) < 1
												? true
												: undefined
										}
										onChange={(event) =>
											controller.setCustomText(event.target.value)
										}
										onBlur={() => controller.resetCustomText()}
										className="w-20 text-right tabular-nums"
									/>
									tasks
								</span>
							)}
						</div>
					</div>

					<div className="flex items-start gap-6 px-4 py-3.5 max-sm:flex-col max-sm:gap-2 sm:px-5 sm:py-4">
						<div className="min-w-0 flex-1">
							<div className="font-medium text-sm">Quota reserve</div>
							<p className="mt-0.5 text-muted-foreground text-xs">
								A task an agent queued waits while every agent it could go to
								has less than this left in some plan window. Tasks you start or
								queue are never held.
							</p>
						</div>
						<fieldset
							aria-label="Quota reserve"
							disabled={!loaded}
							className="flex shrink-0 rounded-md bg-muted p-0.5"
						>
							{AGENT_QUEUE_RESERVE_PRESETS.map((preset) => {
								const checked = Math.abs(value.quotaReserve - preset) < 1e-9;
								return (
									<label
										key={preset}
										className={cn(
											"cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-ring rounded-[calc(var(--radius)-4px)] px-3 py-1 text-muted-foreground text-xs hover:text-foreground",
											checked && "bg-card text-foreground shadow-sm",
										)}
									>
										<input
											type="radio"
											name="agent-queue-reserve"
											value={String(preset)}
											checked={checked}
											onChange={() =>
												void controller.update({ quotaReserve: preset })
											}
											className="sr-only"
										/>
										{Math.round(preset * 100)}%
									</label>
								);
							})}
						</fieldset>
					</div>
					<div className="flex items-start gap-6 px-4 py-3.5 max-sm:flex-col max-sm:gap-2 sm:px-5 sm:py-4">
						<div className="min-w-0 flex-1">
							<div className="font-medium text-sm">Budget per task chain</div>
							<p className="mt-0.5 text-muted-foreground text-xs">
								Tokens the tasks an agent queued may spend, fresh input and
								output, cache reads left out. Past it, the chain’s agents queue
								nothing and ask you before starting work.
							</p>
						</div>
						<fieldset
							aria-label="Budget per task chain"
							disabled={!loaded}
							className="flex shrink-0 rounded-md bg-muted p-0.5"
						>
							{AGENT_QUEUE_BUDGET_PRESETS.map((preset) => {
								const checked = value.chainBudget === preset;
								return (
									<label
										key={preset}
										className={cn(
											"cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-ring rounded-[calc(var(--radius)-4px)] px-3 py-1 text-muted-foreground text-xs hover:text-foreground",
											checked && "bg-card text-foreground shadow-sm",
										)}
									>
										<input
											type="radio"
											name="agent-queue-budget"
											value={String(preset)}
											checked={checked}
											onChange={() =>
												void controller.update({ chainBudget: preset })
											}
											className="sr-only"
										/>
										{preset / 1_000_000}M
									</label>
								);
							})}
						</fieldset>
					</div>
				</div>
			</Card>
		</div>
	);
}

/**
 * Machine-wide `This Mac · all projects` slot limit section at the top of
 * Settings → Agents, visually separated from the per-project settings below.
 */
function MachineSlotSection(): JSX.Element | null {
	const slots = useSlots();
	const [busy, setBusy] = useState(false);
	const { refusal, attempt } = useRefusal();
	if (slots === null) {
		return null;
	}
	const boosted = slots.boost > 0;
	const over = slots.active > slots.effectiveLimit;

	const run = async (title: string, action: () => Promise<SlotsSnapshot>) => {
		setBusy(true);
		try {
			await attempt(
				action().then((next) => {
					notifySlots(next);
				}),
				title,
			);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section aria-label="Agent slot limit" className="mb-7 flex flex-col">
			<div className="mb-2.5 flex items-center justify-between gap-2 text-xs">
				<span className="flex items-center gap-1.5 text-muted-foreground">
					<MonitorIcon className="size-3.5 shrink-0" aria-hidden="true" />
					<span>This Mac · all projects</span>
				</span>
				<span
					className={cn(
						"tabular-nums",
						over
							? "font-medium text-amber-600 dark:text-amber-400"
							: boosted
								? "font-medium text-blue-600 dark:text-blue-400"
								: "text-muted-foreground",
					)}
				>
					{slots.active} / {slots.effectiveLimit}
					<span className="max-sm:hidden"> slots</span> active
					<span className="max-sm:hidden"> now</span>
				</span>
			</div>

			<Refusal refusal={refusal} className="mb-2.5" />

			<Card className="overflow-hidden rounded-2xl">
				<div className="flex items-start justify-between gap-4 px-4 py-3.5 sm:items-center sm:px-5 sm:py-4">
					<div className="min-w-0 flex-1">
						<div className="font-medium text-sm">
							{boosted ? "Base slot limit" : "Agent slot limit"}
						</div>
						<p className="mt-0.5 text-muted-foreground text-xs leading-relaxed">
							{boosted
								? "Default 8 · saved across all projects."
								: "Soft cap on active conversations across every project before queued tasks wait. Re-engaging an older thread can temporarily go over."}
						</p>
					</div>
					<SlotStepper
						value={slots.baseLimit}
						busy={busy}
						onChange={(next) =>
							void run("Could not update slot limit", () => setBaseSlots(next))
						}
					/>
				</div>

				{boosted && (
					<div
						data-slot="settings-slot-boost-footer"
						className="flex flex-wrap items-center justify-between gap-2 border-t bg-blue-500/8 px-4 py-3 sm:px-5"
					>
						<p className="flex items-center gap-2 text-xs">
							<span
								aria-hidden
								className="size-1.5 shrink-0 rounded-full bg-blue-500"
							/>
							<span>
								<strong className="font-medium text-blue-700 dark:text-blue-300">
									Boosted to {slots.effectiveLimit}
								</strong>{" "}
								<span className="text-muted-foreground">
									· reverts when queue drains
								</span>
							</span>
						</p>
						<Button
							size="xs"
							variant="outline"
							disabled={busy}
							onClick={() =>
								void run("Could not revert boost", () => revertSlots())
							}
							className="bg-background"
						>
							Revert to {slots.baseLimit}
						</Button>
					</div>
				)}
			</Card>
		</section>
	);
}
