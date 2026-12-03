import type { Classification } from "./classify";

/** Score at or above which a Jev context signal is treated as confident. */
const HIGH = 0.65;

/** Score at or below which a Jev context signal is treated as low. */
const LOW = 0.35;

/** Minimum lead between `settled` and `unresolved` before clarity is treated as decisive. */
const CLARITY_MARGIN = 0.2;

/**
 * Derives a concise, plain-text one-line planning hint from a Jev
 * `Classification`, or `null` when no classification ran or scores are
 * inconclusive.
 */
export function planningHint(
	classification: Classification | null | undefined,
): string | null {
	if (classification === null || classification === undefined) {
		return null;
	}
	const { clarity, stakes, verification } = classification;
	if (
		clarity !== undefined &&
		clarity.unresolved >= HIGH &&
		clarity.unresolved - clarity.settled >= CLARITY_MARGIN
	) {
		return "Planning hint: this ask looks unresolved; align on the 1-2 open product choices with a brief question card before spending tokens on a full plan or mockups.";
	}
	if (verification !== undefined && verification.visual >= HIGH) {
		return "Planning hint: this ask looks visual; prepare before/after mockups before posting your Plan or Question card.";
	}
	if (
		clarity !== undefined &&
		stakes !== undefined &&
		verification !== undefined &&
		clarity.settled >= HIGH &&
		clarity.settled - clarity.unresolved >= CLARITY_MARGIN &&
		stakes.routine >= HIGH &&
		stakes.sensitive <= LOW &&
		verification.automated >= HIGH &&
		verification.visual <= LOW
	) {
		return "Planning hint: this ask looks settled, routine, and automatically checkable; you may skip a Plan card and build directly per the splates skill unless code inspection uncovers a visual choice, cleanup/one-way risk, or real tradeoff.";
	}
	return null;
}
