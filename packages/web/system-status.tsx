import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { SlotsSnapshot } from "@splates/server/slots";
import type { Snapshot } from "@splates/server/tasks";
import { strained } from "@splates/server/workers/browser";
import { Duration } from "core/time";
import { ChevronRightIcon, XIcon } from "lucide-react";
import { type JSX, useContext, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Kbd } from "#web/components/ui/kbd.tsx";
import { useShortcut, useShortcutLabel } from "#web/hooks/use-shortcut.ts";
import { cn } from "#web/lib/utils.ts";
import { SlotStepper } from "./agent-slots";
import {
	boostSlots,
	type MachineStatus,
	revertSlots,
	setBaseSlots,
} from "./api";
import { useWide } from "./app-nav";
import { useNow } from "./hooks/use-now";
import { MachineStats, notifySlots } from "./machine";
import { MergeQueue, type QueuedMerge } from "./merge-queue";
import { NavigationContext } from "./navigation";
import { newConversationUrl } from "./new-conversation-project";
import { Refusal, useRefusal } from "./refusal";
import { STATUS_PILL } from "./status-pill";

const BOOST_STEP = 4;

const UNBUILT_DETAIL =
	"Building this page failed as splates server started, so it may be out of date: the terminal running splates server says why.";

/**
 * Quiet top-bar system indicator (`● X/Y`, or amber `Outdated` / `Build failed`
 * for server alerts) that opens a calm single-column System dialog on desktop
 * and a bottom sheet on phone, also toggleable via `shortcuts.system`.
 */
export function SystemStatus({
	snapshot,
	outdated,
	offline,
	machine,
}: {
	snapshot: Snapshot | null;
	/** Why a newer splates has the server refusing, or null. */
	outdated: string | null;
	offline: boolean;
	machine: MachineStatus | null;
}): JSX.Element | null {
	const wide = useWide();
	const navigation = useContext(NavigationContext);
	const [open, setOpen] = useState(false);
	const shortcut = useShortcutLabel("shortcuts.system");

	const merges = new MergeQueue(snapshot);
	const slots = machine?.slots;
	const busy = machine !== null && strained(machine);
	const unbuilt = snapshot?.unbuilt === true && outdated === null;
	const alert =
		outdated !== null
			? { label: "Outdated", title: "Server outdated", detail: outdated }
			: unbuilt
				? {
						label: "Build failed",
						title: "Web build failed",
						detail: UNBUILT_DETAIL,
					}
				: null;

	const visible =
		!offline && (alert !== null || machine !== null || merges.visible);

	useShortcut("shortcuts.system", () => setOpen((was) => !was), visible);

	const tickMerges =
		visible &&
		merges.visible &&
		(open || (alert === null && slots === undefined));
	const now = useNow(tickMerges, Duration.secs(15));

	if (!visible) {
		return null;
	}

	const over = slots !== undefined && slots.active > slots.effectiveLimit;
	const boosted = slots !== undefined && slots.boost > 0;
	const nudging = slots !== undefined && slots.nudge !== null;

	const triggerLabel =
		alert !== null
			? alert.label
			: slots !== undefined
				? `${slots.active}/${slots.effectiveLimit}`
				: busy
					? "Busy"
					: merges.visible
						? minutes(now - merges.since)
						: "System";

	const dotClass =
		alert !== null || busy || over
			? "bg-amber-500"
			: boosted || nudging
				? "bg-blue-500"
				: merges.visible
					? "bg-info"
					: "bg-muted-foreground/60";

	const pillClass = cn(
		STATUS_PILL,
		"h-6 cursor-pointer px-2.5 text-[11.5px] tabular-nums transition-colors",
		alert !== null
			? "border-amber-500/30 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-400"
			: "border-border bg-transparent text-foreground/90 hover:border-foreground/15 hover:bg-muted/70",
	);

	const triggerTitle =
		alert !== null
			? alert.detail
			: shortcut !== null
				? `System status (${shortcut})`
				: "System status";

	const ariaParts = [
		alert !== null ? alert.label : null,
		slots !== undefined
			? `${slots.active} of ${slots.effectiveLimit} slots${boosted ? ", temporary boost" : ""}${over ? ", over limit" : ""}`
			: null,
		busy ? "machine busy" : null,
		merges.visible ? `${merges.merges.length} merges` : null,
	].filter((part): part is string => part !== null);

	const ariaLabel =
		ariaParts.length > 0
			? `System status: ${ariaParts.join(", ")}`
			: "System status";

	const openMerge = (merge: QueuedMerge) => {
		if (snapshot === null) {
			return;
		}
		setOpen(false);
		navigation.show(newConversationUrl(snapshot.project, merge.conversation));
	};

	const body = (
		<SystemBody
			alert={alert}
			machine={machine}
			slots={slots}
			busy={busy}
			merges={merges}
			now={now}
			phone={!wide}
			onOpenMerge={openMerge}
		/>
	);

	return (
		<DialogPrimitive.Root open={open} onOpenChange={setOpen}>
			<DialogPrimitive.Trigger
				aria-label={ariaLabel}
				title={triggerTitle}
				data-slot="system-status-pill"
				className={pillClass}
			>
				<span aria-hidden className={cn("size-1.5 rounded-full", dotClass)} />
				{triggerLabel}
			</DialogPrimitive.Trigger>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[2px] data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
				{wide ? (
					<DialogPrimitive.Popup
						aria-label="System"
						data-slot="system-status-dialog"
						className="fixed top-1/2 left-1/2 z-50 flex max-h-[85dvh] w-full max-w-[440px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-xl outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
					>
						<div className="flex shrink-0 items-center justify-between border-b px-5 py-3.5">
							<DialogPrimitive.Title className="font-semibold text-[15px] tracking-[-0.01em]">
								System
							</DialogPrimitive.Title>
							<div className="flex items-center gap-2">
								{shortcut !== null && <Kbd>{shortcut}</Kbd>}
								<DialogPrimitive.Close
									render={
										<Button variant="ghost" size="icon-sm" aria-label="Close" />
									}
								>
									<XIcon />
								</DialogPrimitive.Close>
							</div>
						</div>
						<div className="overflow-y-auto">{body}</div>
					</DialogPrimitive.Popup>
				) : (
					<DialogPrimitive.Popup
						aria-label="System"
						data-slot="system-status-dialog"
						className="fixed inset-x-0 bottom-0 z-50 flex max-h-[88dvh] flex-col overflow-hidden rounded-t-2xl border-t bg-popover pb-[env(safe-area-inset-bottom)] text-popover-foreground shadow-lg outline-none data-open:animate-in data-open:slide-in-from-bottom data-closed:animate-out data-closed:slide-out-to-bottom"
					>
						<div
							aria-hidden
							className="mx-auto mt-2.5 mb-1 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/25"
						/>
						<div className="flex shrink-0 items-center justify-between border-b px-4 pt-1 pb-3">
							<DialogPrimitive.Title className="font-semibold text-[15px] tracking-[-0.01em]">
								System
							</DialogPrimitive.Title>
							<DialogPrimitive.Close
								render={
									<Button variant="ghost" size="icon-sm" aria-label="Close" />
								}
							>
								<XIcon />
							</DialogPrimitive.Close>
						</div>
						<div className="overflow-y-auto">{body}</div>
					</DialogPrimitive.Popup>
				)}
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}

/** Flat, divider-separated sections inside the System dialog and bottom sheet. */
function SystemBody({
	alert,
	machine,
	slots,
	busy,
	merges,
	now,
	phone,
	onOpenMerge,
}: {
	alert: { label: string; title: string; detail: string } | null;
	machine: MachineStatus | null;
	slots: SlotsSnapshot | undefined;
	busy: boolean;
	merges: MergeQueue;
	now: number;
	phone: boolean;
	onOpenMerge: (merge: QueuedMerge) => void;
}): JSX.Element {
	const pad = phone ? "px-4 py-3.5" : "px-5 py-4";
	return (
		<div className="flex flex-col divide-y divide-border">
			{alert !== null && (
				<div
					role="alert"
					className={cn(
						pad,
						"bg-amber-500/8 text-amber-700 text-xs leading-relaxed dark:text-amber-400",
					)}
				>
					<div className="font-semibold">{alert.title}</div>
					<p className="mt-1 whitespace-pre-line">{alert.detail}</p>
				</div>
			)}

			{slots !== undefined && (
				<SlotsSection slots={slots} phone={phone} className={pad} />
			)}

			{machine !== null && (
				<div className={cn("flex flex-col gap-2.5", pad)}>
					<div className="flex items-baseline justify-between gap-2">
						<span className="font-semibold text-[13px] text-foreground">
							This {machine.kind}
						</span>
						<span
							className={cn(
								"text-xs tabular-nums",
								busy
									? "text-amber-600 dark:text-amber-400"
									: "text-muted-foreground",
							)}
						>
							{busy ? "Busy" : "Calm"} · load {machine.load.toFixed(1)} /{" "}
							{machine.cores}
						</span>
					</div>
					<MachineStats reading={machine} hideHeading />
				</div>
			)}

			{merges.visible && (
				<MergesSection
					merges={merges}
					now={now}
					onOpen={onOpenMerge}
					className={pad}
				/>
			)}
		</div>
	);
}

/** Agent slots limit stepper and temporary boost controls inside the System dialog. */
function SlotsSection({
	slots,
	phone,
	className,
}: {
	slots: SlotsSnapshot;
	phone: boolean;
	className: string;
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
		<div className={cn("flex flex-col gap-3", className)}>
			<div className="flex items-baseline justify-between gap-2">
				<span className="font-semibold text-[13px] text-foreground">
					Agent slots
				</span>
				<span
					className={cn(
						"text-xs tabular-nums",
						over
							? "text-amber-600 dark:text-amber-400"
							: boosted
								? "text-blue-600 dark:text-blue-400"
								: "text-muted-foreground",
					)}
				>
					{slots.active} / {slots.effectiveLimit} active
					{boosted ? " · temp" : ""}
				</span>
			</div>

			<div className="flex items-center justify-between gap-3">
				<div className="min-w-0">
					<div className="font-medium text-sm">Base limit</div>
					<div className="text-muted-foreground text-xs">
						{boosted
							? "All projects · boost reverts on drain"
							: phone
								? "Applies to all projects"
								: "Saved across all projects"}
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
				<div className="flex items-center gap-2">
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
						variant="outline"
						disabled={busy}
						onClick={() =>
							void run("Could not boost slots", () => boostSlots())
						}
						className="border-blue-500/30 bg-blue-500/10 text-blue-700 hover:bg-blue-500/15 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300"
					>
						+{BOOST_STEP} slots
					</Button>
				</div>
			) : slots.nudge !== null ? (
				<div className="flex flex-col gap-2">
					<p className="text-muted-foreground text-xs tabular-nums">
						Headroom available · {slots.waiting} waiting ·{" "}
						{Math.round(slots.nudge.cpu * 100)}% CPU ·{" "}
						{Math.round(slots.nudge.memory * 100)}% mem
					</p>
					<Button
						size={phone ? "default" : "sm"}
						variant="outline"
						disabled={busy}
						onClick={() =>
							void run("Could not boost slots", () => boostSlots())
						}
						className="w-full border-blue-500/30 bg-blue-500/10 text-blue-700 hover:bg-blue-500/15 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300"
					>
						Boost to {slots.nudge.suggestedLimit} until queue drains
					</Button>
				</div>
			) : (
				<Button
					size={phone ? "default" : "sm"}
					variant="outline"
					disabled={busy}
					onClick={() => void run("Could not boost slots", () => boostSlots())}
					className="w-full bg-background"
				>
					Boost +{BOOST_STEP} to {nextBoostLimit} until queue drains
				</Button>
			)}

			<Refusal refusal={refusal} />
		</div>
	);
}

/** Active and queued merges shown cleanly inside the System dialog when present. */
function MergesSection({
	merges,
	now,
	onOpen,
	className,
}: {
	merges: MergeQueue;
	now: number;
	onOpen: (merge: QueuedMerge) => void;
	className: string;
}): JSX.Element {
	const count = merges.merges.length;
	return (
		<div className={cn("flex flex-col gap-2", className)}>
			<div className="flex items-baseline justify-between gap-2">
				<span className="font-semibold text-[13px] text-foreground">
					Merges
				</span>
				<span className="text-muted-foreground text-xs tabular-nums">
					{count} {count === 1 ? "task" : "tasks"} ·{" "}
					{minutes(now - merges.since)} wait
				</span>
			</div>
			{merges.batches.map((batch) => (
				<ol
					key={batch[0]?.task}
					aria-label="Testing together"
					className="-mx-2 flex flex-col gap-0.5"
				>
					{batch.map((merge) => (
						<MergeItem
							key={merge.task}
							merge={merge}
							now={now}
							batched
							onOpen={onOpen}
						/>
					))}
				</ol>
			))}
			{merges.separate.length > 0 && (
				<ol aria-label="Merges" className="-mx-2 flex flex-col gap-0.5">
					{merges.separate.map((merge) => (
						<MergeItem
							key={merge.task}
							merge={merge}
							now={now}
							batched={false}
							onOpen={onOpen}
						/>
					))}
				</ol>
			)}
		</div>
	);
}

function MergeItem({
	merge,
	now,
	batched,
	onOpen,
}: {
	merge: QueuedMerge;
	now: number;
	batched: boolean;
	onOpen: (merge: QueuedMerge) => void;
}): JSX.Element {
	return (
		<li>
			<button
				type="button"
				onClick={() => onOpen(merge)}
				className="flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-sm outline-none transition-colors hover:bg-muted focus-visible:bg-muted"
			>
				<span className="flex min-w-0 items-center gap-2">
					<span className="truncate text-foreground">{merge.task}</span>
					{batched && (
						<span className="shrink-0 rounded bg-info/12 px-1.5 py-0.5 font-medium text-[10.5px] text-info leading-none">
							batch
						</span>
					)}
				</span>
				<span className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs tabular-nums">
					<span>{minutes(now - merge.since)}</span>
					<ChevronRightIcon aria-hidden className="size-3.5 opacity-55" />
				</span>
			</button>
		</li>
	);
}

/** `elapsed` ms as `<1m`, `4m` or `1h 5m`. */
function minutes(elapsed: number): string {
	const mins = Math.floor(elapsed / Duration.mins(1).ms);
	if (mins < 1) {
		return "<1m";
	}
	return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
}
