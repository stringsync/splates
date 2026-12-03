import {
	AlertTriangle,
	Highlighter,
	Mic,
	MousePointerClick,
	MoveUpRight,
	RotateCw,
	StickyNote,
	Timer,
	type Wifi,
	WifiOff,
} from "lucide-react";
import type { SignalItem } from "./panel-store";

export const SIGNAL_TONES = {
	error: { dot: "bg-destructive", icon: WifiOff },
	warn: { dot: "bg-amber-500", icon: AlertTriangle },
	info: { dot: "bg-primary", icon: Highlighter },
	ink: { dot: "bg-[#ff1f8f]", icon: MoveUpRight },
} as const;

export type SignalTone = keyof typeof SIGNAL_TONES;

export const SIGNAL_KINDS: Record<
	SignalItem["kind"],
	{ tone: SignalTone; icon: typeof Wifi }
> = {
	speech: { tone: "info", icon: Mic },
	mark: { tone: "info", icon: StickyNote },
	highlight: { tone: "ink", icon: Highlighter },
	"console-error": { tone: "error", icon: AlertTriangle },
	exception: { tone: "error", icon: AlertTriangle },
	"request-failed": { tone: "error", icon: WifiOff },
	"request-slow": { tone: "warn", icon: Timer },
	"log-error": { tone: "error", icon: AlertTriangle },
	"rage-click": { tone: "warn", icon: MousePointerClick },
	"dead-click": { tone: "warn", icon: MousePointerClick },
	retry: { tone: "warn", icon: RotateCw },
	"page-error": { tone: "error", icon: AlertTriangle },
};

/** The Tailwind color class for a signal kind's tone dot. */
export function signalToneDot(kind: SignalItem["kind"]): string {
	return SIGNAL_TONES[SIGNAL_KINDS[kind].tone].dot;
}
