import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { SlotsSnapshot } from "@splates/server/slots";
import { MinusIcon, PlusIcon } from "lucide-react";
import { type JSX, useEffect, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#web/components/ui/popover.tsx";
import { cn } from "#web/lib/utils.ts";
import {
	boostSlots,
	dismissSlotNudge,
	type MachineStatus,
	readSlots,
	revertSlots,
	setBaseSlots,
} from "./api";
import { useWide } from "./app-nav";
import { MachineStats, notifySlots, SLOTS_CHANGED } from "./machine";
import { Refusal, useRefusal } from "./refusal";
import { STATUS_PILL } from "./status-pill";

const BOOST_STEP = 4;

/**
 * Reads the machine-wide slot snapshot on mount and stays in sync with any
 * slot mutation performed elsewhere in the page.
 */
export function useSlots(): SlotsSnapshot | null {
	const [slots, setSlots] = useState<SlotsSnapshot | null>(null);
	useEffect(() => {
		let live = true;
		void readSlots().then(
			(next) => {
				if (live) {
					setSlots(next);
				}
			},
			() => {},
		);
		const updated = (event: Event) => {
			setSlots((event as CustomEvent<SlotsSnapshot>).detail);
		};
		addEventListener(SLOTS_CHANGED, updated);
		return () => {
			live = false;
			removeEventListener(SLOTS_CHANGED, updated);
		};
	}, []);
	return slots;
}

/**
 * Base agent slot limit stepper (`− 8 +`) shared between the top-bar
 * popover/sheet and Settings → Agents.
 */
export function SlotStepper({
	value,
	busy = false,
	onChange,
}: {
	value: number;
	busy?: boolean;
	onChange: (next: number) => void;
}): JSX.Element {
	return (
		<div className="inline-flex shrink-0 items-center rounded-lg border bg-background shadow-2xs">
			<button
				type="button"
				aria-label="Decrease base slot limit"
				disabled={busy || value <= 1}
				onClick={() => onChange(Math.max(1, value - 1))}
				className="flex size-8 items-center justify-center rounded-l-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
			>
				<MinusIcon className="size-3.5" />
			</button>
			<span
				aria-live="polite"
				data-slot="slot-limit-value"
				className="min-w-8 select-none text-center font-medium text-sm tabular-nums"
			>
				{value}
			</span>
			<button
				type="button"
				aria-label="Increase base slot limit"
				disabled={busy}
				onClick={() => onChange(value + 1)}
				className="flex size-8 items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
			>
				<PlusIcon className="size-3.5" />
			</button>
		</div>
	);
}

/**
 * Top-bar slot pill (`X/8 slots`, `X/12 slots · temp` when boosted, warm amber
 * when over limit, subtle blue when headroom is steady). Opens a popover on
 * desktop and a bottom sheet on phone.
 */
export function SlotPill({
	machine,
}: {
	machine: MachineStatus | null;
}): JSX.Element | null {
	const wide = useWide();
	const [open, setOpen] = useState(false);
	const slots = machine?.slots;
	if (slots === undefined) {
		return null;
	}
	const over = slots.active > slots.effectiveLimit;
	const boosted = slots.boost > 0;
	const nudging = slots.nudge !== null;
	const label = wide
		? boosted
			? `${slots.active}/${slots.effectiveLimit} slots · temp`
			: `${slots.active}/${slots.effectiveLimit} slots`
		: boosted
			? `${slots.active}/${slots.effectiveLimit} · temp`
			: `${slots.active}/${slots.effectiveLimit}`;
	const pillClass = cn(
		STATUS_PILL,
		"cursor-pointer tabular-nums transition-colors",
		over
			? "border-amber-500/30 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-400"
			: boosted || nudging
				? "border-blue-500/30 bg-blue-500/10 text-blue-700 hover:bg-blue-500/15 dark:text-blue-400"
				: "border-border bg-card text-foreground/85 hover:bg-muted",
	);
	const dotClass = over
		? "bg-amber-500"
		: boosted || nudging
			? "bg-blue-500"
			: "bg-info";
	const ariaLabel = `Agent slots: ${slots.active} of ${slots.effectiveLimit}${boosted ? ", temporary boost active" : ""}${over ? ", over limit" : ""}`;

	if (wide) {
		return (
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger
					aria-label={ariaLabel}
					data-slot="slot-pill"
					className={pillClass}
				>
					<span aria-hidden className={cn("size-1.5 rounded-full", dotClass)} />
					{label}
				</PopoverTrigger>
				<PopoverContent align="end" className="w-80 p-3.5">
					<SlotPanel machine={machine} slots={slots} />
				</PopoverContent>
			</Popover>
		);
	}

	return (
		<DialogPrimitive.Root open={open} onOpenChange={setOpen}>
			<DialogPrimitive.Trigger
				aria-label={ariaLabel}
				data-slot="slot-pill"
				className={pillClass}
			>
				<span aria-hidden className={cn("size-1.5 rounded-full", dotClass)} />
				{label}
			</DialogPrimitive.Trigger>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[1px] data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
				<DialogPrimitive.Popup
					aria-label="Agent slots"
					className="fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t bg-popover p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-popover-foreground shadow-lg outline-none data-open:animate-in data-open:slide-in-from-bottom data-closed:animate-out data-closed:slide-out-to-bottom"
				>
					<div
						aria-hidden
						className="mx-auto mb-3 h-1 w-9 rounded-full bg-muted-foreground/25"
					/>
					<SlotPanel machine={machine} slots={slots} phone />
				</DialogPrimitive.Popup>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}

/** Shared body of the top-bar slot popover (desktop) and bottom sheet (phone). */
function SlotPanel({
	machine,
	slots,
	phone = false,
}: {
	machine: MachineStatus | null;
	slots: SlotsSnapshot;
	phone?: boolean;
}): JSX.Element {
	const [busy, setBusy] = useState(false);
	const { refusal, attempt } = useRefusal();
	const over = slots.active > slots.effectiveLimit;
	const boosted = slots.boost > 0;
	const nextBoostLimit = slots.effectiveLimit + BOOST_STEP;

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
		<div className="flex flex-col gap-3">
			<div className="relative">
				{slots.nudge !== null && (
					<span className="pointer-events-none absolute top-0 right-0 text-muted-foreground text-xs">
						Calm · 1m+
					</span>
				)}
				<MachineStats reading={machine} />
			</div>

			<div className="border-t pt-3">
				<div className="flex items-center justify-between text-xs">
					<span className="font-medium text-muted-foreground">Agent slots</span>
					<span
						className={cn(
							"font-medium tabular-nums",
							over
								? "text-amber-600 dark:text-amber-400"
								: boosted
									? "text-blue-600 dark:text-blue-400"
									: "text-foreground",
						)}
					>
						{slots.active} / {slots.effectiveLimit} active
					</span>
				</div>

				<div className="mt-2.5 flex items-center justify-between gap-3">
					<div className="min-w-0">
						<div className="font-medium text-sm">Base limit</div>
						<div className="text-muted-foreground text-xs">
							{phone ? "Applies to all projects" : "Saved across all projects"}
						</div>
					</div>
					<SlotStepper
						value={slots.baseLimit}
						busy={busy}
						onChange={(next) =>
							void run("Could not update slot limit", () => setBaseSlots(next))
						}
					/>
				</div>

				{boosted ? (
					<div className="mt-3 rounded-xl border border-blue-500/25 bg-blue-500/8 p-3">
						<div className="font-medium text-blue-700 text-xs dark:text-blue-300">
							Boosted to {slots.effectiveLimit} slots
						</div>
						<p className="mt-0.5 text-muted-foreground text-xs">
							Base {slots.baseLimit} · reverts when queue drains
						</p>
						<div className="mt-2.5 flex items-center gap-2">
							<Button
								size={phone ? "default" : "sm"}
								variant="outline"
								disabled={busy}
								onClick={() =>
									void run("Could not revert boost", () => revertSlots())
								}
								className="flex-1 bg-background"
							>
								Revert to {slots.baseLimit}
							</Button>
							<Button
								size={phone ? "default" : "sm"}
								disabled={busy}
								onClick={() =>
									void run("Could not boost slots", () => boostSlots())
								}
								className="bg-blue-600 text-white hover:bg-blue-700"
							>
								+{BOOST_STEP}
							</Button>
						</div>
					</div>
				) : slots.nudge !== null ? (
					<div className="mt-3 rounded-xl border border-blue-500/25 bg-blue-500/8 p-3">
						<div className="font-medium text-foreground text-xs">
							Headroom available
						</div>
						<p className="mt-0.5 text-muted-foreground text-xs tabular-nums">
							{slots.waiting} waiting · {Math.round(slots.nudge.cpu * 100)}% CPU
							· {Math.round(slots.nudge.memory * 100)}% mem
						</p>
						<Button
							size={phone ? "default" : "sm"}
							disabled={busy}
							onClick={() =>
								void run("Could not boost slots", () => boostSlots())
							}
							className="mt-2.5 w-full bg-blue-600 text-white hover:bg-blue-700"
						>
							Boost to {slots.nudge.suggestedLimit} until queue drains
						</Button>
					</div>
				) : (
					<div className="mt-3">
						<Button
							size={phone ? "default" : "sm"}
							variant="outline"
							disabled={busy}
							onClick={() =>
								void run("Could not boost slots", () => boostSlots())
							}
							className="w-full"
						>
							Boost +{BOOST_STEP} to {nextBoostLimit} until queue drains
						</Button>
					</div>
				)}

				<Refusal refusal={refusal} className="mt-2" />
			</div>
		</div>
	);
}

/**
 * Slim dismissible boost nudge or active-boost status strip rendered directly
 * beneath the Queue controls bar.
 */
export function SlotBoostStrip({
	slots,
}: {
	slots: SlotsSnapshot | null;
}): JSX.Element | null {
	const [busy, setBusy] = useState(false);
	const { refusal, attempt } = useRefusal();

	if (slots === null || (slots.boost === 0 && slots.nudge === null)) {
		return null;
	}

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

	if (slots.boost > 0) {
		return (
			<div
				role="status"
				data-slot="slot-boost-strip"
				data-state="boosted"
				className="mb-2 flex flex-col gap-1.5 rounded-xl border border-blue-500/25 bg-blue-500/8 px-3.5 py-2.5 text-sm"
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<p className="flex min-w-0 items-center gap-2 text-xs sm:text-sm">
						<span
							aria-hidden
							className="size-1.5 shrink-0 rounded-full bg-blue-500"
						/>
						<span>
							<strong className="font-medium text-foreground">
								Boosted to {slots.effectiveLimit} slots
							</strong>{" "}
							<span className="text-muted-foreground">
								(base {slots.baseLimit} · reverts when queue drains)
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
						className="shrink-0 bg-background max-sm:h-9 max-sm:px-3"
					>
						Revert to {slots.baseLimit}
					</Button>
				</div>
				<Refusal refusal={refusal} />
			</div>
		);
	}

	const nudge = slots.nudge;
	if (nudge === null) {
		return null;
	}
	const cpuPct = Math.round(nudge.cpu * 100);

	return (
		<div
			role="status"
			data-slot="slot-boost-strip"
			data-state="nudge"
			className="mb-2 flex w-full min-w-0 flex-col gap-2 rounded-xl border border-blue-500/25 bg-blue-500/6 px-3.5 py-2.5 text-sm"
		>
			<div className="flex min-w-0 items-center justify-between gap-3 max-sm:flex-col max-sm:items-stretch">
				<p className="flex min-w-0 items-baseline gap-2 whitespace-normal text-xs leading-relaxed sm:text-sm">
					<span
						aria-hidden
						className="size-1.5 shrink-0 translate-y-[-1px] rounded-full bg-blue-500"
					/>
					<span className="min-w-0 flex-1">
						<strong className="font-medium text-foreground tabular-nums">
							{slots.waiting} waiting
						</strong>{" "}
						· Mac is calm ({cpuPct}% CPU). Allow{" "}
						<strong className="font-medium text-foreground tabular-nums">
							{nudge.suggestedLimit} slots
						</strong>{" "}
						until queue drains?
					</span>
				</p>
				<div className="flex shrink-0 items-center gap-2">
					<Button
						size="xs"
						disabled={busy}
						onClick={() =>
							void run("Could not boost slots", () => boostSlots())
						}
						className="bg-blue-600 text-white hover:bg-blue-700 max-sm:h-10 max-sm:flex-1 max-sm:text-sm"
					>
						Boost to {nudge.suggestedLimit}
					</Button>
					<Button
						size="xs"
						variant="ghost"
						disabled={busy}
						onClick={() =>
							void run("Could not dismiss nudge", () => dismissSlotNudge())
						}
						className="text-muted-foreground max-sm:h-10 max-sm:border max-sm:bg-background max-sm:px-4 max-sm:text-sm"
					>
						Dismiss
					</Button>
				</div>
			</div>
			<Refusal refusal={refusal} />
		</div>
	);
}
