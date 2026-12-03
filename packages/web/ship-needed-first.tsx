import type {
	Currents,
	Listed,
	Offered,
	Shippables,
	Suggestions,
	Unshipped,
} from "@splates/server/ship";
import type { JSX } from "react";
import { type Picks, ShipPickList } from "./ship-pick-list";

/**
 * Lists the targets the picks need shipped first as the same checkbox cards
 * as the pick list: tick one to ship it first, and choose its bump. Pass
 * `added` as the ones ticked so far, each with its bump; each change comes
 * back through `onAdded` as the whole set.
 */
export function ShipNeededFirst({
	offered,
	targets,
	unshipped = {},
	current = {},
	shippable = {},
	suggestions = {},
	added,
	onAdded,
}: {
	offered: readonly Offered[];
	targets: readonly Listed[];
	unshipped?: Unshipped;
	current?: Currents;
	shippable?: Shippables;
	suggestions?: Suggestions;
	added: Picks;
	onAdded: (added: Picks) => void;
}): JSX.Element {
	const listed = new Map(targets.map((each) => [each.plan.name, each]));
	const shown = offered.flatMap((offer) => {
		const target = listed.get(offer.name);
		return target === undefined ? [] : [target];
	});
	return (
		<div className="flex flex-col gap-3">
			<ShipPickList
				targets={shown}
				unshipped={unshipped}
				current={current}
				shippable={shippable}
				suggestions={suggestions}
				picks={added}
				onPicks={onAdded}
			/>
			<ul className="flex flex-col gap-1 text-muted-foreground text-xs">
				{offered.map((offer) => (
					<li key={offer.name}>
						{offered.length > 1 && (
							<>
								<span className="font-medium text-foreground">
									{offer.name}
								</span>
								:{" "}
							</>
						)}
						{dependents(offer.for)}
						{offer.error !== undefined && (
							<span className="text-destructive"> ({offer.error})</span>
						)}
					</li>
				))}
			</ul>
		</div>
	);
}

/** "vexml and s2s-staging depend on it", for the targets that do. */
function dependents(names: readonly string[]): string {
	const listed =
		names.length <= 1
			? names.join("")
			: `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
	return `${listed} ${names.length === 1 ? "depends" : "depend"} on it`;
}
