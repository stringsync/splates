import type {
	Attribution,
	Flag,
	HealthState,
	Lockout,
	MemoryGuardrails,
	Mode,
} from "@splates/server/governor";

/** Formats bytes as MB or GB with compact precision. */
export function formatBytes(bytes: number): string {
	if (bytes <= 0) {
		return "0 MB";
	}
	const gb = bytes / 2 ** 30;
	if (gb >= 10) {
		return `${Math.round(gb)} GB`;
	}
	if (gb >= 1) {
		return `${gb.toFixed(1)} GB`;
	}
	return `${Math.max(1, Math.round(bytes / 2 ** 20))} MB`;
}

/** Formats a share in `[0, 1]` as a whole percentage (`85%`). */
export function formatPercent(share: number): string {
	return `${Math.round(share * 100)}%`;
}

/** Formats core count (`7.1`, `0.3`, or `0`). */
export function formatCores(cores: number): string {
	if (cores < 0.05) {
		return "0";
	}
	return cores.toFixed(1);
}

/** Formats a duration in seconds as `40s`, `4m`, `1h 12m`. */
export function formatSeconds(totalSeconds: number): string {
	const seconds = Math.max(0, Math.round(totalSeconds));
	if (seconds < 60) {
		return `${seconds}s`;
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		const rem = seconds % 60;
		return rem > 0 && minutes < 10 ? `${minutes}m ${rem}s` : `${minutes}m`;
	}
	const hours = Math.floor(minutes / 60);
	const remMin = minutes % 60;
	return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

/** Formats a timestamp as short month+day or HH:MM if today. */
export function formatDecisionTime(at: number, now = Date.now()): string {
	const date = new Date(at);
	const today = new Date(now);
	if (
		date.getFullYear() === today.getFullYear() &&
		date.getMonth() === today.getMonth() &&
		date.getDate() === today.getDate()
	) {
		return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	}
	return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Plain-language bottleneck verdict from 7-day attribution shares. */
export function bottleneckVerdict(shares: Record<Attribution, number>): string {
	const total = Object.values(shares).reduce((sum, each) => sum + each, 0);
	if (total <= 0) {
		return "No task wait recorded yet";
	}
	const compute = (shares.cpu ?? 0) + (shares.memory ?? 0);
	const ai = (shares.inference ?? 0) + (shares["rate-limit"] ?? 0);
	const human = shares.human ?? 0;
	if (compute >= 0.25) {
		return "This Mac is limiting throughput";
	}
	if (ai >= compute && ai >= human) {
		return "AI capacity, not this Mac";
	}
	if (human >= compute) {
		return "Waiting on approvals, not this Mac";
	}
	return "Balanced across checks and tasks";
}

/** Status text and tone for a capability switch given mode, lockouts, and trials. */
export function capabilityStatus(
	mode: Mode,
	enabled: boolean,
	options: CapabilityStatusOptions = {},
): {
	text: string;
	active: boolean;
	tone: "active" | "trial" | "locked" | "muted";
} {
	if (options.locked !== undefined) {
		return {
			text:
				options.locked.reason === "regressed"
					? "Did worse · see triage"
					: "Locked · see triage",
			active: false,
			tone: "locked",
		};
	}
	if (!enabled) {
		return { text: "Off · legacy", active: false, tone: "muted" };
	}
	if (mode === "active") {
		if (options.inTrial) {
			return { text: "On · trial", active: true, tone: "trial" };
		}
		return {
			text: options.extra ? `On · ${options.extra}` : "On",
			active: true,
			tone: "active",
		};
	}
	if (mode === "simulate") {
		return { text: "Simulated · legacy", active: false, tone: "muted" };
	}
	return { text: "Armed · legacy", active: false, tone: "muted" };
}

export interface CapabilityStatusOptions {
	locked?: Lockout;
	inTrial?: boolean;
	extra?: string | null;
}

/** Formats remaining time until `untilMs` as `45m left`, `3h 10m left`, or `<1m left`. */
export function formatTimeLeft(untilMs: number, now = Date.now()): string {
	const secs = Math.max(0, Math.round((untilMs - now) / 1000));
	if (secs < 60) {
		return "<1m left";
	}
	return `${formatSeconds(secs)} left`;
}

/** Compact summary of available-memory guardrails, e.g. `20/10/5%`. */
export function formatMemoryGuardrails(memory: MemoryGuardrails): string {
	return `${Math.round(memory.watchAvailable * 100)}/${Math.round(memory.constrainedAvailable * 100)}/${Math.round(memory.criticalAvailable * 100)}%`;
}

/** Plain summary of alternating trial-window progress for the Controls footer. */
export function formatTrialSummary(health: HealthState | null): {
	windowLabel: string;
	detail: string;
	running: boolean;
	paused: boolean;
} {
	if (health === null) {
		return {
			windowLabel: "idle",
			detail: "",
			running: false,
			paused: false,
		};
	}
	if (health.paused) {
		return {
			windowLabel: "paused",
			detail:
				health.pairs.matched > 0
					? `· ${health.pairs.matched} ${health.pairs.matched === 1 ? "pair" : "pairs"} collected`
					: "",
			running: false,
			paused: true,
		};
	}
	if (health.running && health.current !== null) {
		const arm =
			health.current.arm === "governor" ? "governor window" : "legacy holdout";
		const left = formatSeconds(health.current.msLeft / 1000);
		const pairText = `pair ${Math.min(health.pairs.matched + 1, 6)} of 6`;
		return {
			windowLabel: arm,
			detail: `, ${left} left · ${pairText}`,
			running: true,
			paused: false,
		};
	}
	return {
		windowLabel: "idle",
		detail: health.idle ? `· ${health.idle}` : "",
		running: false,
		paused: false,
	};
}

/** Human-readable description of a benchmark contamination rule. */
export function formatContaminationRule(rule: string): string {
	switch (rule) {
		case "other-cpu":
			return "Other work exceeded 10% CPU in >5% of samples";
		case "other-cpu-peak":
			return "Other work spiked above 25% CPU";
		case "performance-cores":
			return "Benchmark P-core share fell below 90%";
		case "memory-pressure":
			return "Memory pressure reached warn or critical";
		case "swap":
			return "Swapouts occurred during the run";
		case "thermal":
			return "Thermal warning recorded";
		case "battery":
			return "Mac was running on battery power";
		case "breaker":
			return "Circuit breaker tripped during the run";
		case "drain-timeout":
			return "Machine did not clear within 10 minutes";
		case "lease-timeout":
			return "Lease exceeded 20 minutes";
		case "heartbeat-lost":
			return "Benchmark caller disconnected";
		case "governor-stopped":
			return "Governor stopped clearing during the run";
		case "no-telemetry":
			return "No server telemetry available for this run";
		default:
			return rule;
	}
}

/** Classifies a queue or admission hold reason for inline badges in Queue and Conversations. */
export function parseHoldBadge(reason: string): {
	label: string;
	tone: "cpu" | "memory" | "benchmark";
	detail: string;
} | null {
	const lower = reason.toLowerCase();
	if (lower.includes("waiting for benchmark")) {
		const clean = reason.replace(/^waits on the governor:\s*/i, "");
		return { label: "Waiting for benchmark", tone: "benchmark", detail: clean };
	}
	if (lower.startsWith("waits on the governor")) {
		const clean = reason.replace(/^waits on the governor:\s*/i, "");
		if (lower.includes("memory")) {
			return { label: "Held · memory", tone: "memory", detail: clean };
		}
		return { label: "Held · CPU", tone: "cpu", detail: clean };
	}
	return null;
}

export const MODE_LABELS: Record<Mode, string> = {
	off: "Off",
	observe: "Observe",
	simulate: "Simulate",
	active: "Active",
};

export interface CapabilityMeta {
	id: Flag;
	label: string;
	description: string;
}

export const CAPABILITIES: readonly CapabilityMeta[] = [
	{
		id: "admission",
		label: "Admission",
		description:
			"Paces new agent starts to the CPU control law and memory state instead of per-project queue holds.",
	},
	{
		id: "cpuPriority",
		label: "CPU priority",
		description:
			"Moves Background and then the largest Normal trees to efficiency cores while sustained CPU is over target, rotating fairly.",
	},
	{
		id: "memoryControl",
		label: "Memory control",
		description:
			"Cuts off new starts and drains safely under memory pressure, reclaiming only ownerless leftovers when critical.",
	},
	{
		id: "exclusiveBenchmarks",
		label: "Benchmarks",
		description:
			"Grants exclusive leases to benchmark runs so they measure on a quiet Mac.",
	},
	{
		id: "skipBusyApprovals",
		label: "Skip busy asks",
		description:
			"Agents run heavy commands without asking, trusting the governor. Risk and cost asks are unchanged.",
	},
];

export interface CategoryMeta {
	id: Attribution;
	short: string;
	label: string;
	color: string;
	group: "ai" | "human" | "compute" | "other";
}

export const CATEGORY_META: Record<Attribution, CategoryMeta> = {
	inference: {
		id: "inference",
		short: "AI thinking",
		label: "AI thinking",
		color: "#2a78d6",
		group: "ai",
	},
	"rate-limit": {
		id: "rate-limit",
		short: "Rate limits",
		label: "Rate limits",
		color: "#6250d6",
		group: "ai",
	},
	human: {
		id: "human",
		short: "You",
		label: "Waiting on you",
		color: "#e87ba4",
		group: "human",
	},
	validation: {
		id: "validation",
		short: "Checks",
		label: "Tests and checks",
		color: "#1baf7a",
		group: "other",
	},
	merge: {
		id: "merge",
		short: "Merge queue",
		label: "Merge queue",
		color: "#008300",
		group: "other",
	},
	cpu: {
		id: "cpu",
		short: "CPU",
		label: "CPU contention",
		color: "#eb6834",
		group: "compute",
	},
	dependency: {
		id: "dependency",
		short: "Blocked",
		label: "Blocked by tasks",
		color: "#8b93a7",
		group: "other",
	},
	memory: {
		id: "memory",
		short: "Memory",
		label: "Memory pressure",
		color: "#e34948",
		group: "compute",
	},
	unattributed: {
		id: "unattributed",
		short: "Other",
		label: "Unattributed",
		color: "#a1a1aa",
		group: "other",
	},
};

/** Display order for the 8-category bottleneck bar, matching the design mockup. */
export const BAR_ORDER: readonly Attribution[] = [
	"inference",
	"rate-limit",
	"human",
	"validation",
	"merge",
	"cpu",
	"dependency",
	"memory",
	"unattributed",
];
