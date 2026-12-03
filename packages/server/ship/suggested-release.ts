import { changelog } from "core/ship";
import type {
	Listing,
	Suggestion,
	Suggestions,
	Unshipped,
} from "./ship-commands";

/** One target selected for a suggested release bundle, in wave order. */
export type SuggestedReleaseTarget = {
	name: string;
	/** `"ready"` when this target crossed readiness thresholds; `"dependency"` when pulled in as an unshipped upstream. */
	reason: "ready" | "dependency";
	/** Included downstream targets that directly depend on this upstream (present when `reason === "dependency"`). */
	requiredBy?: string[];
	suggestion?: Suggestion;
	unshipped?: number;
};

/**
 * Wave-ordered suggested release bundle with a deterministic fingerprint
 * (`key`) and whether the user already dismissed that exact pending-entry set.
 */
export type SuggestedRelease = {
	waves: string[][];
	targets: SuggestedReleaseTarget[];
	key: string;
	dismissed: boolean;
};

/** Empty bundle returned when no target is ready to release. */
export const EMPTY_SUGGESTED_RELEASE: SuggestedRelease = {
	waves: [],
	targets: [],
	key: "",
	dismissed: false,
};

/**
 * Expands ready targets with any unshipped upstream dependencies in wave order
 * and computes the pending-entry fingerprint used for dismissal.
 */
export function assembleSuggestedRelease(
	listing: Listing,
	suggestions: Suggestions,
	unshipped: Unshipped,
	dismissedKey?: string | null,
): SuggestedRelease {
	const bundle = changelog.suggestedReleaseBundle(
		listing.targets.map(({ plan }) => ({
			name: plan.name,
			dependencies: plan.dependencies,
			unshipped: unshipped[plan.name],
			suggestion: suggestions[plan.name],
		})),
	);
	if (bundle.targets.length === 0) {
		return EMPTY_SUGGESTED_RELEASE;
	}
	const targets: SuggestedReleaseTarget[] = bundle.targets.map((entry) => ({
		name: entry.name,
		reason: entry.reason,
		...(entry.requiredBy !== undefined && {
			requiredBy: [...entry.requiredBy],
		}),
		...(entry.suggestion !== undefined && {
			suggestion: suggestions[entry.name],
		}),
		...(entry.unshipped !== undefined && { unshipped: entry.unshipped }),
	}));
	const waves = bundle.waves.map((wave) => [...wave]);
	const key = suggestedReleaseKey(targets);
	return {
		waves,
		targets,
		key,
		dismissed: key !== "" && dismissedKey === key,
	};
}

/**
 * Deterministic fingerprint of a suggested release bundle's pending entries.
 * Dismissing hides this exact set until a pending entry is added, removed, or
 * a target enters or leaves the bundle.
 */
function suggestedReleaseKey(
	targets: readonly SuggestedReleaseTarget[],
): string {
	if (targets.length === 0) {
		return "";
	}
	const canonical = [...targets]
		.sort((left, right) => left.name.localeCompare(right.name))
		.map((target) => {
			const files = (target.suggestion?.entries ?? [])
				.map((entry) => entry.file)
				.sort();
			return {
				name: target.name,
				reason: target.reason,
				bump: target.suggestion?.bump ?? null,
				files,
				...(files.length === 0 && { unshipped: target.unshipped ?? 0 }),
			};
		});
	return JSON.stringify(canonical);
}
