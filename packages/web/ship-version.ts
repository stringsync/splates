import type { Bump, Suggestion } from "@splates/server/ship";
import type { Choice } from "./ship-pick-list";

const SEMVER = /^(v?)(\d+)\.(\d+)\.(\d+)/;

/** Computes the next semver string for `current` raised by `bump`, or undefined when `current` is not semver. */
export function nextVersion(
	current: string | undefined,
	bump: Bump | undefined,
): string | undefined {
	if (current === undefined || bump === undefined) {
		return undefined;
	}
	const match = SEMVER.exec(current.trim());
	if (match === null) {
		return undefined;
	}
	const prefix = match[1] ?? "";
	const major = Number(match[2]);
	const minor = Number(match[3]);
	const patch = Number(match[4]);
	switch (bump) {
		case "major":
			return `${prefix}${major + 1}.0.0`;
		case "minor":
			return `${prefix}${major}.${minor + 1}.0`;
		case "patch":
			return `${prefix}${major}.${minor}.${patch + 1}`;
	}
}

/** Whether `choice` overrides `suggestion`'s recommended bump. */
export function isBumpOverridden(
	choice: Choice | Bump | undefined,
	suggestion: Suggestion | undefined,
): boolean {
	return (
		suggestion !== undefined &&
		typeof choice === "string" &&
		choice !== suggestion.bump
	);
}
