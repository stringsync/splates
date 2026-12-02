import type {
	ClearReason,
	CredPolicy,
	CredWindow,
} from "@splates/server/creds";
import { SystemWallClock } from "core/time";
import type { JSX } from "react";
import { cn } from "#web/lib/utils.ts";

const wallClock = new SystemWallClock();

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const TTL_PRESETS: readonly { label: string; ttlMs: number }[] = [
	{ label: "1h", ttlMs: HOUR_MS },
	{ label: "24h", ttlMs: DAY_MS },
	{ label: "7d", ttlMs: 7 * DAY_MS },
];

/** Whether a cred policy automatically clears its value after a TTL or task. */
export function isEphemeral(policy: CredPolicy): boolean {
	return policy.kind !== "keep";
}

/** Whether two policies select the same option in the segmented picker. */
export function policiesEqual(left: CredPolicy, right: CredPolicy): boolean {
	if (left.kind !== right.kind) {
		return false;
	}
	if (left.kind === "ttl" && right.kind === "ttl") {
		return left.ttlMs === right.ttlMs;
	}
	if (left.kind === "task" && right.kind === "task") {
		return left.task === right.task;
	}
	return true;
}

/** Formats a TTL duration in milliseconds concisely (`30m`, `1h`, `24h`, `7d`). */
export function formatTtlShort(ttlMs: number): string {
	if (ttlMs >= DAY_MS && ttlMs % DAY_MS === 0) {
		const days = ttlMs / DAY_MS;
		return days === 1 ? "24h" : `${days}d`;
	}
	if (ttlMs >= HOUR_MS && ttlMs % HOUR_MS === 0) {
		return `${ttlMs / HOUR_MS}h`;
	}
	if (ttlMs >= MINUTE_MS && ttlMs % MINUTE_MS === 0) {
		return `${ttlMs / MINUTE_MS}m`;
	}
	return `${Math.max(1, Math.round(ttlMs / 1000))}s`;
}

/** Formats a remaining countdown until `expiresAt` (`Clears in 23h`, `Expired`). */
export function formatCountdown(
	expiresAt: string,
	now = new Date(wallClock.now()),
): string {
	const target = Date.parse(expiresAt);
	if (Number.isNaN(target)) {
		return "Scheduled";
	}
	const remaining = target - now.getTime();
	if (remaining <= 0) {
		return "Expired";
	}
	if (remaining < MINUTE_MS) {
		return "Clears in <1m";
	}
	if (remaining < HOUR_MS) {
		return `Clears in ${Math.ceil(remaining / MINUTE_MS)}m`;
	}
	if (remaining < 2 * DAY_MS) {
		return `Clears in ${Math.max(1, Math.floor(remaining / HOUR_MS))}h`;
	}
	return `Clears in ${Math.floor(remaining / DAY_MS)}d`;
}

/** Short label for the always-visible amber expiry strip on an ephemeral Kept card. */
export function policyStripLabel(
	policy: CredPolicy,
	now = new Date(wallClock.now()),
): string {
	if (policy.kind === "ttl") {
		const ttl = `${formatTtlShort(policy.ttlMs)} TTL`;
		return policy.expiresAt !== null
			? `${formatCountdown(policy.expiresAt, now)} · ${ttl}`
			: ttl;
	}
	if (policy.kind === "task") {
		return `Until ${policy.task} ends`;
	}
	return "Keep";
}

function formatMonthDay(date: Date): string {
	return date.toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
	});
}

function formatHourMinute(date: Date): string {
	const hours = String(date.getHours()).padStart(2, "0");
	const minutes = String(date.getMinutes()).padStart(2, "0");
	return `${hours}:${minutes}`;
}

function sameCalendarDay(left: Date, right: Date): boolean {
	return (
		left.getFullYear() === right.getFullYear() &&
		left.getMonth() === right.getMonth() &&
		left.getDate() === right.getDate()
	);
}

/** Formats an ISO timestamp for `alive since <time>` on a Kept card. */
export function formatAliveSince(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) {
		return iso;
	}
	return `${formatMonthDay(date)}, ${formatHourMinute(date)}`;
}

/** Formats an elapsed duration in milliseconds (`45m`, `1h 0m`, `2d 3h`). */
export function formatDuration(ms: number): string {
	const clamped = Math.max(0, ms);
	if (clamped < MINUTE_MS) {
		return "<1m";
	}
	if (clamped < HOUR_MS) {
		return `${Math.round(clamped / MINUTE_MS)}m`;
	}
	if (clamped < DAY_MS) {
		const hours = Math.floor(clamped / HOUR_MS);
		const minutes = Math.floor((clamped % HOUR_MS) / MINUTE_MS);
		return `${hours}h ${minutes}m`;
	}
	const days = Math.floor(clamped / DAY_MS);
	const hours = Math.floor((clamped % DAY_MS) / HOUR_MS);
	return hours === 0 ? `${days}d` : `${days}d ${hours}h`;
}

/** Human-readable clear reason for compact Cleared subtitles or full History rows. */
export function formatClearReason(
	reason: ClearReason | null,
	compact = false,
): string {
	switch (reason) {
		case "task_merged":
			return compact ? "task merged" : "cleared on task merge";
		case "task_removed":
			return compact ? "task removed" : "cleared on task remove";
		case "ttl":
			return compact ? "expired" : "expired automatically";
		case "manual":
			return "cleared manually";
		case "startup_sweep":
			return "cleared on startup";
		case "removed":
			return "deleted";
		case "replaced":
			return "replaced";
		default:
			return "";
	}
}

/** Formats a window's start → end timestamps and duration, e.g. `Nov 20, 15:57 → 16:42 (45m)`. */
export function formatWindowRange(win: CredWindow): string {
	const start = new Date(win.savedAt);
	if (Number.isNaN(start.getTime())) {
		return win.savedAt;
	}
	const startText = `${formatMonthDay(start)}, ${formatHourMinute(start)}`;
	if (win.clearedAt === null) {
		return `${startText} → now (live)`;
	}
	const end = new Date(win.clearedAt);
	if (Number.isNaN(end.getTime())) {
		return `${startText} → ${win.clearedAt}`;
	}
	const endText = sameCalendarDay(start, end)
		? formatHourMinute(end)
		: `${formatMonthDay(end)}, ${formatHourMinute(end)}`;
	const duration = formatDuration(end.getTime() - start.getTime());
	return `${startText} → ${endText} (${duration})`;
}

/** Formats a Cleared row's compact last-alive summary, e.g. `Nov 20, 15:57 → 16:42 (45m · task merged)`. */
export function formatLastAlive(win: CredWindow): string {
	const start = new Date(win.savedAt);
	if (Number.isNaN(start.getTime())) {
		return win.savedAt;
	}
	const startText = `${formatMonthDay(start)}, ${formatHourMinute(start)}`;
	if (win.clearedAt === null) {
		return `${startText} → now`;
	}
	const end = new Date(win.clearedAt);
	if (Number.isNaN(end.getTime())) {
		return `${startText} → ${win.clearedAt}`;
	}
	const endText = sameCalendarDay(start, end)
		? formatHourMinute(end)
		: `${formatMonthDay(end)}, ${formatHourMinute(end)}`;
	const duration = formatDuration(end.getTime() - start.getTime());
	const reason = formatClearReason(win.clearReason, true);
	const detail = reason === "" ? duration : `${duration} · ${reason}`;
	return `${startText} → ${endText} (${detail})`;
}

/** Formats a History row's right-hand policy/task + clear reason summary. */
export function formatWindowDetail(win: CredWindow): string {
	const parts: string[] = [];
	if (win.policy.kind === "task") {
		parts.push(`for ${win.policy.task}`);
	} else if (win.policy.kind === "ttl") {
		parts.push(`${formatTtlShort(win.policy.ttlMs)} TTL`);
	} else if (win.task !== null) {
		parts.push(`for ${win.task}`);
	}
	if (win.clearedAt === null) {
		parts.push("active");
	} else {
		const reason = formatClearReason(win.clearReason, false);
		if (reason !== "") {
			parts.push(reason);
		}
	}
	if (parts.length === 0) {
		return "persistent";
	}
	return parts.join(" · ");
}

/**
 * Segmented expiry policy picker (`Keep`, `1h`, `24h`, `7d`, plus `Until task ends`
 * when linked to a task). Matches `ProviderPicker` and `AddCred`'s scope control.
 */
export function PolicyPicker({
	policy,
	task = null,
	onPick,
	className,
}: {
	policy: CredPolicy;
	/** Linked task slug; when present, offers `Until task ends`. */
	task?: string | null;
	onPick: (policy: CredPolicy) => void;
	className?: string;
}): JSX.Element {
	const linkedTask = task ?? (policy.kind === "task" ? policy.task : null);
	const options: { key: string; label: string; value: CredPolicy }[] = [
		{ key: "keep", label: "Keep", value: { kind: "keep" } },
		...TTL_PRESETS.map((preset) => ({
			key: `ttl:${preset.ttlMs}`,
			label: preset.label,
			value: { kind: "ttl" as const, ttlMs: preset.ttlMs, expiresAt: null },
		})),
	];
	if (
		policy.kind === "ttl" &&
		!TTL_PRESETS.some((preset) => preset.ttlMs === policy.ttlMs)
	) {
		options.push({
			key: `ttl:${policy.ttlMs}`,
			label: formatTtlShort(policy.ttlMs),
			value: { kind: "ttl", ttlMs: policy.ttlMs, expiresAt: null },
		});
	}
	if (linkedTask !== null) {
		options.push({
			key: `task:${linkedTask}`,
			label: "Until task ends",
			value: { kind: "task", task: linkedTask },
		});
	}
	return (
		<div className={cn("flex flex-wrap items-center gap-2", className)}>
			<span className="text-muted-foreground text-xs">Expiry</span>
			<fieldset className="flex flex-wrap rounded-md border p-0.5">
				<legend className="sr-only">Expiry</legend>
				{options.map((option) => (
					<button
						key={option.key}
						type="button"
						aria-pressed={policiesEqual(policy, option.value)}
						onClick={() => onPick(option.value)}
						className="rounded px-2 py-0.5 text-muted-foreground text-xs outline-none max-md:px-2.5 max-md:py-1.5 max-md:text-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent aria-pressed:text-foreground"
					>
						{option.label}
					</button>
				))}
			</fieldset>
		</div>
	);
}
