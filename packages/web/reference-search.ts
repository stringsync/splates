import type { TriggerItem } from "@assistant-ui/react";
import { Duration } from "core/time";

/** Quiet pause after typing stops before `#` reference search runs. */
export const REFERENCE_DEBOUNCE = Duration.ms(120);

/** Maximum matches shown per match-type section during `#` search. */
export const SECTION_LIMIT = 5;

/** Maximum rows returned when browsing a single `#` category without a query. */
export const CATEGORY_LIMIT = 50;

export interface ReferenceCategory {
	readonly id: string;
	readonly label: string;
}

export interface ReferenceSection {
	readonly id: string;
	readonly label: string;
	readonly items: readonly TriggerItem[];
	readonly total: number;
}

export interface ReferenceSearchResult {
	readonly items: readonly TriggerItem[];
	readonly sections: readonly ReferenceSection[];
	readonly totals: ReadonlyMap<string, number>;
}

export interface GroupedSection<Item> {
	readonly id: string;
	readonly label: string;
	readonly total?: number | undefined;
	readonly items: readonly { item: Item; index: number }[];
}

interface IndexedEntry {
	readonly item: TriggerItem;
	readonly id: string;
	readonly label: string;
	readonly description: string;
}

export interface ReferenceSearchOptions {
	readonly allowed?: ReadonlySet<string> | undefined;
	readonly limit?: number | undefined;
}

/**
 * Pre-lowercased `#` reference index built once per data update so filtering
 * runs in a single O(N) pass per category without re-lowercasing or sorting
 * thousands of finished tasks on each keystroke.
 */
export class ReferenceSearch {
	private readonly buckets: readonly {
		readonly id: string;
		readonly label: string;
		readonly entries: readonly IndexedEntry[];
	}[];

	constructor(
		categories: readonly ReferenceCategory[],
		itemsByCategory: Readonly<Record<string, readonly TriggerItem[]>>,
	) {
		this.buckets = categories.map(({ id, label }) => ({
			id,
			label,
			entries: (itemsByCategory[id] ?? []).map((item) => ({
				item,
				id: item.id.toLowerCase(),
				label: item.label.toLowerCase(),
				description: (item.description ?? "").toLowerCase(),
			})),
		}));
	}

	/**
	 * Searches every category (or those in `allowed`) for `query`, keeping at
	 * most `limit` ranked hits per section and recording the full match count.
	 */
	search(query: string, opts?: ReferenceSearchOptions): ReferenceSearchResult {
		const lower = query.toLowerCase();
		const hashLower = lower.length > 0 ? `#${lower}` : "";
		const limit = opts?.limit ?? SECTION_LIMIT;
		const allowed = opts?.allowed;
		const items: TriggerItem[] = [];
		const sections: ReferenceSection[] = [];
		const totals = new Map<string, number>();

		for (const category of this.buckets) {
			if (allowed !== undefined && !allowed.has(category.id)) {
				continue;
			}
			if (category.entries.length === 0) {
				continue;
			}
			const exact: TriggerItem[] = [];
			const prefix: TriggerItem[] = [];
			const labelMatch: TriggerItem[] = [];
			const otherMatch: TriggerItem[] = [];
			let total = 0;

			if (lower.length === 0) {
				total = category.entries.length;
				for (let i = 0; i < category.entries.length && i < limit; i++) {
					const entry = category.entries[i];
					if (entry !== undefined) {
						exact.push(entry.item);
					}
				}
			} else {
				for (const entry of category.entries) {
					const rank = scoreEntry(entry, lower, hashLower);
					if (rank === null) {
						continue;
					}
					total++;
					const target =
						rank === 0
							? exact
							: rank === 1
								? prefix
								: rank === 2
									? labelMatch
									: otherMatch;
					if (target.length < limit) {
						target.push(entry.item);
					}
				}
			}

			if (total === 0) {
				continue;
			}
			const shown: TriggerItem[] = [];
			for (const bucket of [exact, prefix, labelMatch, otherMatch]) {
				for (const item of bucket) {
					if (shown.length >= limit) {
						break;
					}
					shown.push(item);
				}
				if (shown.length >= limit) {
					break;
				}
			}
			totals.set(category.id, total);
			sections.push({
				id: category.id,
				label: category.label,
				items: shown,
				total,
			});
			for (const item of shown) {
				items.push(item);
			}
		}

		return { items, sections, totals };
	}
}

/** Groups flat `items` by `sectionOf(item)` while preserving each item's flat index. */
export function groupBySection<Item>(
	items: readonly Item[],
	sectionOf: (item: Item) => {
		id: string;
		label: string;
		total?: number | undefined;
	},
): GroupedSection<Item>[] {
	const groups: {
		id: string;
		label: string;
		total?: number | undefined;
		items: { item: Item; index: number }[];
	}[] = [];
	const byId = new Map<string, (typeof groups)[number]>();

	items.forEach((item, index) => {
		const section = sectionOf(item);
		let group = byId.get(section.id);
		if (group === undefined) {
			group = {
				id: section.id,
				label: section.label,
				total: section.total,
				items: [],
			};
			byId.set(section.id, group);
			groups.push(group);
		}
		group.items.push({ item, index });
	});

	return groups;
}

/**
 * 0 = exact label/description/id match, 1 = prefix match, 2 = label contains,
 * 3 = description or id contains, null = no match.
 */
function scoreEntry(
	entry: IndexedEntry,
	lower: string,
	hashLower: string,
): 0 | 1 | 2 | 3 | null {
	if (
		entry.label === lower ||
		entry.description === lower ||
		entry.description === hashLower ||
		entry.id === lower
	) {
		return 0;
	}
	if (
		entry.label.startsWith(lower) ||
		entry.description.startsWith(lower) ||
		entry.description.startsWith(hashLower)
	) {
		return 1;
	}
	if (entry.label.includes(lower)) {
		return 2;
	}
	if (entry.description.includes(lower) || entry.id.includes(lower)) {
		return 3;
	}
	return null;
}
